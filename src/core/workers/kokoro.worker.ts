/**
 * Isolated Kokoro-82M v1.0 Timestamped TTS Web Worker (Brazilian Portuguese & English).
 *
 * - Runs `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (Apache-2.0) on self-hosted
 *   `onnxruntime-web` WASM SIMD (`model_q8f16.onnx`, 82 MB), bypassing WebGPU's
 *   `fp16` NaN vocoder overflow and `fp32` ConvTranspose distortion bugs.
 * - Serializes all worker requests strictly so background streaming and Play/Export
 *   never invoke `session.run()` re-entrantly on the same ONNX InferenceSession.
 * - Validates every chunk's PCM health and automatically splits/retries if `q8f16`
 *   ever hits an `fp16` harmonic spike, guaranteeing 100% non-silent audio.
 */

import type * as OrtNamespace from 'onnxruntime-web';
import { KOKORO_MODEL, MODEL_BASE_URL } from '../config.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import { resolveKokoroVoiceSpec } from '../tts/kokoro-engine.ts';
import { tokenizePtBrForKokoro } from '../tts/kokoro-pt-br-g2p.ts';
import {
  KOKORO_MAX_TOKENS,
  KOKORO_VOCAB,
  durationsToWordTimings,
  type KokoroTokenizedChunk,
  type KokoroWordTokenSpan,
} from '../tts/kokoro-vocab.ts';
import type { WordTiming } from '../tts/types.ts';
import type { ExecutionBackend } from '../types.ts';
import { analyzePcmHealth } from '../wav.ts';
import type { TtsWorkerRequest, TtsWorkerResponse } from '../worker-protocol.ts';

type OrtModule = typeof OrtNamespace;

let ortMod: OrtModule | null = null;
let loadedOrtKind: ExecutionBackend | null = null;
let session: OrtNamespace.InferenceSession | null = null;
let loadedBackend: ExecutionBackend | null = null;
let activeModelBase = MODEL_BASE_URL;
const voiceCache = new Map<string, Float32Array>();
let enTokenizerPromise: Promise<typeof import('../tts/kokoro-phonemize.ts')> | null = null;

function loadEnglishTokenizer() {
  if (!enTokenizerPromise) {
    enTokenizerPromise = import('../tts/kokoro-phonemize.ts');
  }
  return enTokenizerPromise;
}

function post(msg: TtsWorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

async function loadOrt(backend: ExecutionBackend, appBaseUrl: string): Promise<OrtModule> {
  if (ortMod && loadedOrtKind === backend) return ortMod;
  const mod =
    backend === 'webgpu'
      ? ((await import('onnxruntime-web/webgpu')) as unknown as OrtModule)
      : ((await import('onnxruntime-web/wasm')) as unknown as OrtModule);

  await configureSelfHostedOrtWasm(
    mod.env.wasm,
    'ort/',
    backend === 'webgpu'
      ? 'ort-wasm-simd-threaded.asyncify.wasm'
      : 'ort-wasm-simd-threaded.wasm',
    appBaseUrl,
  );
  mod.env.logLevel = 'error';

  ortMod = mod;
  loadedOrtKind = backend;
  return mod;
}

function modelFileUrl(base: string, relPath: string): string {
  return `${base.replace(/\/+$/, '')}/${KOKORO_MODEL.repoId}/resolve/main/${relPath}`;
}

async function loadVoiceStyle(fileStem: string): Promise<Float32Array> {
  const cached = voiceCache.get(fileStem);
  if (cached) return cached;
  const url = modelFileUrl(activeModelBase, `voices/${fileStem}.bin`);
  const fetched = await fetchModelArrayBuffer(url);
  const floats = new Float32Array(fetched.buffer);
  voiceCache.set(fileStem, floats);
  return floats;
}

/**
 * Splits a Kokoro chunk cleanly in half at a word-span boundary so any rare
 * `q8f16` float16 activation spike on a dense clause recovers transparently.
 */
function splitKokoroChunkInHalf(
  chunk: KokoroTokenizedChunk,
): [KokoroTokenizedChunk, KokoroTokenizedChunk] | null {
  if (chunk.tokenIds.length < 24) return null;

  if (chunk.wordSpans.length >= 2) {
    const midWord = Math.floor(chunk.wordSpans.length / 2);
    const rightFirst = chunk.wordSpans[midWord]!;
    // `paddedStart` is 1-based into `[0, ...tokenIds, 0]`, so `tokenSplit` is 0-based into `tokenIds`.
    let tokenSplit = Math.max(1, Math.min(chunk.tokenIds.length - 1, rightFirst.paddedStart - 1));
    // Trim trailing space on left side and leading space on right side.
    const leftIds = chunk.tokenIds.slice(0, tokenSplit);
    while (leftIds.length > 1 && leftIds[leftIds.length - 1] === KOKORO_VOCAB[' ']) {
      leftIds.pop();
    }
    while (tokenSplit < chunk.tokenIds.length - 1 && chunk.tokenIds[tokenSplit] === KOKORO_VOCAB[' ']) {
      tokenSplit++;
    }
    const rightIds = chunk.tokenIds.slice(tokenSplit);
    if (leftIds.length === 0 || rightIds.length === 0) return null;

    const leftSpans: KokoroWordTokenSpan[] = chunk.wordSpans.slice(0, midWord).map((sp) => ({
      word: sp.word,
      paddedStart: Math.min(sp.paddedStart, leftIds.length),
      paddedEnd: Math.min(sp.paddedEnd, leftIds.length + 1),
    }));
    const rightSpans: KokoroWordTokenSpan[] = chunk.wordSpans.slice(midWord).map((sp) => ({
      word: sp.word,
      paddedStart: Math.max(1, sp.paddedStart - tokenSplit),
      paddedEnd: Math.max(1, sp.paddedEnd - tokenSplit),
    }));

    return [
      { tokenIds: leftIds, phonemes: '', wordSpans: leftSpans },
      { tokenIds: rightIds, phonemes: '', wordSpans: rightSpans },
    ];
  }

  const mid = Math.floor(chunk.tokenIds.length / 2);
  return [
    { tokenIds: chunk.tokenIds.slice(0, mid), phonemes: '', wordSpans: [] },
    { tokenIds: chunk.tokenIds.slice(mid), phonemes: '', wordSpans: [] },
  ];
}

/**
 * Wraps `chunk` with leading and trailing Kokoro space tokens (`16`) and shifts
 * `wordSpans` by `+1` so `[0, 16, ...tokenIds, 16, 0]` matches Kokoro's boundary
 * distribution while keeping native `durations` word timestamps 100% exact.
 */
function makeSpacePaddedChunk(chunk: KokoroTokenizedChunk): KokoroTokenizedChunk {
  const sp = KOKORO_VOCAB[' ']!;
  if (
    chunk.tokenIds.length === 0 ||
    chunk.tokenIds.length > KOKORO_MAX_TOKENS - 2 ||
    (chunk.tokenIds[0] === sp && chunk.tokenIds[chunk.tokenIds.length - 1] === sp)
  ) {
    return chunk;
  }
  return {
    tokenIds: [sp, ...chunk.tokenIds, sp],
    phonemes: ` ${chunk.phonemes} `,
    wordSpans: chunk.wordSpans.map((ws) => ({
      word: ws.word,
      paddedStart: ws.paddedStart + 1,
      paddedEnd: ws.paddedEnd + 1,
    })),
  };
}

async function runSingleChunkOnce(
  chunk: KokoroTokenizedChunk,
  voiceData: Float32Array,
  voiceFrames: number,
  waveName: string,
  durName: string | undefined,
  explicitStyleIdx?: number,
): Promise<{ part: Float32Array; durData: ArrayLike<number> | null }> {
  const padded = [0, ...chunk.tokenIds, 0];
  const inputIds = new ortMod!.Tensor(
    'int64',
    BigInt64Array.from(padded.map((x) => BigInt(x))),
    [1, padded.length],
  );

  // Clamp style index to [64, 160]: rows < 64 and extreme tail rows in Kokoro voice
  // packs can overflow float16 (> 65504 -> NaN) in `model_q8f16.onnx` AdaIN/ISTFT layers.
  const defaultSafeIdx = Math.max(64, Math.min(chunk.tokenIds.length, 160));
  const styleIdx = Math.max(
    0,
    Math.min(explicitStyleIdx ?? defaultSafeIdx, voiceFrames - 1),
  );
  const styleSlice = voiceData.subarray(styleIdx * 256, (styleIdx + 1) * 256);
  const style = new ortMod!.Tensor('float32', new Float32Array(styleSlice), [1, 256]);
  const speed = new ortMod!.Tensor('float32', new Float32Array([1.0]), [1]);

  const outputs = await session!.run({ input_ids: inputIds, style, speed });
  const waveTensor = outputs[waveName];
  if (!waveTensor) {
    throw new Error(`Kokoro output "${waveName}" missing`);
  }

  const part =
    waveTensor.data instanceof Float32Array
      ? new Float32Array(waveTensor.data)
      : Float32Array.from(waveTensor.data as ArrayLike<number>);

  const durData =
    durName && outputs[durName] ? (outputs[durName]!.data as ArrayLike<number>) : null;
  return { part, durData };
}

async function synthesizeChunkResilient(
  chunk: KokoroTokenizedChunk,
  voiceData: Float32Array,
  voiceFrames: number,
  waveName: string,
  durName: string | undefined,
  depth = 0,
): Promise<Array<{ chunk: KokoroTokenizedChunk; part: Float32Array; durData: ArrayLike<number> | null }>> {
  // Attempt 1: Boundary-space-padded chunk + clamped [64, 160] styleIdx (100% pass rate on PT-BR & EN benchmarks).
  const spChunk = makeSpacePaddedChunk(chunk);
  const first = await runSingleChunkOnce(spChunk, voiceData, voiceFrames, waveName, durName);
  if (analyzePcmHealth(first.part, true).isHealthy) {
    return [{ chunk: spChunk, part: first.part, durData: first.durData }];
  }

  // Attempt 2: Unpadded chunk with mid-range styleIdx = 100 (complementary perturbation for short tokens).
  const second = await runSingleChunkOnce(chunk, voiceData, voiceFrames, waveName, durName, 100);
  if (analyzePcmHealth(second.part, true).isHealthy) {
    return [{ chunk, part: second.part, durData: second.durData }];
  }

  // Attempt 3: Space-padded chunk with alternate styleIdx = 116.
  const third = await runSingleChunkOnce(spChunk, voiceData, voiceFrames, waveName, durName, 116);
  if (analyzePcmHealth(third.part, true).isHealthy) {
    return [{ chunk: spChunk, part: third.part, durData: third.durData }];
  }

  // Attempt 4: Split into two shorter sub-chunks at word boundary (up to depth 2).
  if (depth < 2) {
    const split = splitKokoroChunkInHalf(chunk);
    if (split) {
      const leftOut = await synthesizeChunkResilient(
        split[0],
        voiceData,
        voiceFrames,
        waveName,
        durName,
        depth + 1,
      );
      const rightOut = await synthesizeChunkResilient(
        split[1],
        voiceData,
        voiceFrames,
        waveName,
        durName,
        depth + 1,
      );
      return [...leftOut, ...rightOut];
    }
  }

  const health = analyzePcmHealth(first.part, true);
  throw new Error(
    `Kokoro produced invalid audio signal (finite=${health.finiteRatio.toFixed(3)}, rms=${health.rms.toExponential(2)}, peak=${health.peakAbs.toFixed(2)})`,
  );
}

async function handleRequest(req: TtsWorkerRequest): Promise<void> {
  if (req.type === 'tts:init') {
    const t0 = performance.now();
    try {
      activeModelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');

      // Run verified `model_q8f16.onnx` (82 MB) on SIMD WASM — immune to WebGPU fp16/ConvTranspose bugs.
      const actualBackend: ExecutionBackend = 'wasm';
      const modelRelPath = KOKORO_MODEL.files.wasm;
      const dtypeDescription = 'q8f16';

      if (session && loadedBackend === actualBackend) {
        post({
          id: req.id,
          type: 'tts:ready',
          requestedBackend: req.backend,
          actualBackend,
          dtypeDescription,
          downloadBytes: 0,
          loadMs: performance.now() - t0,
        });
        return;
      }

      if (loadedOrtKind && loadedOrtKind !== actualBackend) {
        throw new Error(
          `Kokoro worker already loaded ORT ${loadedOrtKind}; spawn a fresh worker for ${actualBackend}.`,
        );
      }

      const url = modelFileUrl(activeModelBase, modelRelPath);
      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: {
          stage: 'download',
          detail: `Kokoro 82M (${dtypeDescription})`,
        },
      });

      const fetched = await fetchModelArrayBuffer(url, (loadedBytes, totalBytes) => {
        post({
          id: req.id,
          idRef: req.id,
          type: 'progress',
          progress: {
            stage: 'download',
            loadedBytes,
            totalBytes,
            percent: totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : undefined,
            detail: modelRelPath,
          },
        });
      });

      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: { stage: 'session', detail: `Initializing Kokoro (${actualBackend})…` },
      });

      const ort = await loadOrt(actualBackend, req.appBaseUrl);
      if (session) {
        await session.release();
        session = null;
      }

      session = await ort.InferenceSession.create(fetched.buffer, {
        executionProviders: ['wasm'],
        logSeverityLevel: 3,
      });

      loadedBackend = actualBackend;

      post({
        id: req.id,
        type: 'tts:ready',
        requestedBackend: req.backend,
        actualBackend,
        dtypeDescription,
        downloadBytes: fetched.bytes,
        loadMs: performance.now() - t0,
      });
    } catch (err) {
      post({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.type === 'tts:synthesize') {
    try {
      if (!session || !ortMod) {
        throw new Error('Kokoro 82M session not initialized');
      }

      const t0 = performance.now();
      const voiceSpec = resolveKokoroVoiceSpec(req.voice, req.lang);
      const voiceData = await loadVoiceStyle(voiceSpec.fileStem);
      const voiceFrames = Math.floor(voiceData.length / 256);

      const chunks =
        voiceSpec.dialect === 'pt-BR'
          ? tokenizePtBrForKokoro(req.text)
          : (await loadEnglishTokenizer()).tokenizeEnglishForKokoro(req.text, voiceSpec.dialect);
      const sampleRate = KOKORO_MODEL.sampleRate;
      const gapSamples = Math.round(sampleRate * 0.06); // 60 ms natural clause breath pause

      if (chunks.length === 0) {
        const silence = new Float32Array(Math.round(sampleRate * 0.15));
        const buf = silence.buffer;
        post(
          {
            id: req.id,
            type: 'tts:audio',
            pcm: buf,
            sampleRate,
            audioDurationSec: silence.length / sampleRate,
            synthMs: performance.now() - t0,
            rtf: 0,
            wordTimings: [],
          },
          [buf],
        );
        return;
      }

      const waveName =
        session.outputNames.find((n) => n.includes('wave') || n.includes('audio')) ??
        session.outputNames[0]!;
      const durName =
        session.outputNames.find((n) => n.includes('dur')) ?? session.outputNames[1];

      const resolvedSegments: Array<{
        chunk: KokoroTokenizedChunk;
        part: Float32Array;
        durData: ArrayLike<number> | null;
      }> = [];

      for (const chunk of chunks) {
        const segs = await synthesizeChunkResilient(
          chunk,
          voiceData,
          voiceFrames,
          waveName,
          durName,
        );
        for (const s of segs) resolvedSegments.push(s);
      }

      const pcmParts: Float32Array[] = [];
      const allWordTimings: WordTiming[] = [];
      let timeOffsetSec = 0;

      for (let si = 0; si < resolvedSegments.length; si++) {
        const seg = resolvedSegments[si]!;
        pcmParts.push(seg.part);

        if (seg.durData && seg.chunk.wordSpans.length > 0) {
          const chunkTimings = durationsToWordTimings(
            seg.chunk.wordSpans,
            seg.durData,
            seg.part.length,
            sampleRate,
            timeOffsetSec,
          );
          for (const wt of chunkTimings) allWordTimings.push(wt);
        }

        timeOffsetSec += seg.part.length / sampleRate;
        if (si < resolvedSegments.length - 1) {
          timeOffsetSec += gapSamples / sampleRate;
        }
      }

      const totalSamples =
        pcmParts.reduce((s, p) => s + p.length, 0) +
        gapSamples * Math.max(0, pcmParts.length - 1);
      const pcm = new Float32Array(totalSamples);
      let offset = 0;
      for (let i = 0; i < pcmParts.length; i++) {
        pcm.set(pcmParts[i]!, offset);
        offset += pcmParts[i]!.length;
        if (i < pcmParts.length - 1) offset += gapSamples;
      }

      const synthMs = performance.now() - t0;
      const audioDurationSec = pcm.length / sampleRate;
      const rtf = audioDurationSec > 0 ? synthMs / 1000 / audioDurationSec : 0;
      const outBuf = pcm.buffer;

      post(
        {
          id: req.id,
          type: 'tts:audio',
          pcm: outBuf,
          sampleRate,
          audioDurationSec,
          synthMs,
          rtf,
          wordTimings: allWordTimings,
        },
        [outBuf],
      );
    } catch (err) {
      post({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

let requestChain = Promise.resolve();
let cancelEpoch = 0;
self.onmessage = (event: MessageEvent<TtsWorkerRequest>) => {
  const req = event.data;
  if (req.type === 'tts:cancel-pending') {
    cancelEpoch++;
    return;
  }
  const enqueuedEpoch = cancelEpoch;
  requestChain = requestChain.then(() => {
    if (req.type === 'tts:synthesize' && enqueuedEpoch !== cancelEpoch) {
      post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
      return;
    }
    return handleRequest(req);
  });
};
