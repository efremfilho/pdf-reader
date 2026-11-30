/**
 * Isolated Kokoro-82M v1.0 Timestamped TTS Web Worker (English only).
 *
 * - Runs `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (Apache-2.0) directly
 *   on self-hosted `onnxruntime-web` (`ort/`), zero runtime CDN scripts/WASM.
 * - Uses MIT pure-JS `phonemize/en-g2p` (zero GPL / zero eSpeak NG).
 * - Selects verified clean quantizations (`model_fp16.onnx` on WebGPU with
 *   `shader-f16`, `model_q8f16.onnx` on WASM — avoiding the `q8` audio static
 *   artifact reproduced in Chromium 141).
 * - Returns both 24 kHz mono PCM and exact native `wordTimings` computed from
 *   the model's `durations` output tensor.
 */

import type * as OrtNamespace from 'onnxruntime-web';
import { KOKORO_MODEL, MODEL_BASE_URL } from '../config.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import { resolveKokoroVoiceSpec } from '../tts/kokoro-engine.ts';
import { tokenizePtBrForKokoro } from '../tts/kokoro-pt-br-g2p.ts';
import { durationsToWordTimings } from '../tts/kokoro-vocab.ts';
import type { WordTiming } from '../tts/types.ts';
import type { ExecutionBackend } from '../types.ts';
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

async function probeWebGpuCapabilities(): Promise<{ available: boolean; hasFp16: boolean }> {
  const nav = self.navigator as Navigator & {
    gpu?: {
      requestAdapter(opts?: { powerPreference?: string }): Promise<{
        features?: { has(feature: string): boolean };
        info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
      } | null>;
    };
  };
  if (!nav.gpu) return { available: false, hasFp16: false };
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) return { available: false, hasFp16: false };
    const desc = [adapter.info?.vendor, adapter.info?.architecture, adapter.info?.description]
      .filter(Boolean)
      .join(' ');
    const isSoftware =
      Boolean(adapter.info?.isFallbackAdapter) ||
      /swiftshader|llvmpipe|lavapipe|software|basic render/i.test(desc);
    if (isSoftware) return { available: false, hasFp16: false };
    return { available: true, hasFp16: Boolean(adapter.features?.has('shader-f16')) };
  } catch {
    return { available: false, hasFp16: false };
  }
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

self.onmessage = async (event: MessageEvent<TtsWorkerRequest>) => {
  const req = event.data;

  if (req.type === 'tts:init') {
    const t0 = performance.now();
    try {
      activeModelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');
      const gpuCaps =
        req.backend === 'webgpu'
          ? await probeWebGpuCapabilities()
          : { available: false, hasFp16: false };

      let actualBackend: ExecutionBackend =
        req.backend === 'webgpu' && gpuCaps.available ? 'webgpu' : 'wasm';
      const useFp16WebGpu = actualBackend === 'webgpu' && gpuCaps.hasFp16;
      const modelRelPath = useFp16WebGpu ? KOKORO_MODEL.files.webgpu : KOKORO_MODEL.files.wasm;
      const dtypeDescription = useFp16WebGpu ? 'fp16' : 'q8f16';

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

      try {
        session = await ort.InferenceSession.create(fetched.buffer, {
          executionProviders: [actualBackend],
          logSeverityLevel: 3,
        });
      } catch (webgpuErr) {
        if (actualBackend === 'webgpu') {
          actualBackend = 'wasm';
          session = await ort.InferenceSession.create(fetched.buffer, {
            executionProviders: ['wasm'],
            logSeverityLevel: 3,
          });
        } else {
          throw webgpuErr;
        }
      }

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
      const gapSamples = Math.round(sampleRate * 0.08); // 80 ms inter-chunk breath pause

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

      const pcmParts: Float32Array[] = [];
      const allWordTimings: WordTiming[] = [];
      let timeOffsetSec = 0;

      const waveName =
        session.outputNames.find((n) => n.includes('wave') || n.includes('audio')) ??
        session.outputNames[0]!;
      const durName =
        session.outputNames.find((n) => n.includes('dur')) ?? session.outputNames[1];

      for (let ci = 0; ci < chunks.length; ci++) {
        const chunk = chunks[ci]!;
        const padded = [0, ...chunk.tokenIds, 0];
        const inputIds = new ortMod.Tensor(
          'int64',
          BigInt64Array.from(padded.map((x) => BigInt(x))),
          [1, padded.length],
        );

        const styleIdx = Math.max(0, Math.min(chunk.tokenIds.length, voiceFrames - 1));
        const styleSlice = voiceData.subarray(styleIdx * 256, (styleIdx + 1) * 256);
        const style = new ortMod.Tensor('float32', new Float32Array(styleSlice), [1, 256]);
        // Always synthesize at 1x speed; playback rate is controlled live by HTMLAudioElement.
        const speed = new ortMod.Tensor('float32', new Float32Array([1.0]), [1]);

        const outputs = await session.run({ input_ids: inputIds, style, speed });
        const waveTensor = outputs[waveName];
        if (!waveTensor) {
          throw new Error(`Kokoro output "${waveName}" missing`);
        }

        const part =
          waveTensor.data instanceof Float32Array
            ? new Float32Array(waveTensor.data)
            : Float32Array.from(waveTensor.data as ArrayLike<number>);
        pcmParts.push(part);

        if (durName && outputs[durName]) {
          const durData = outputs[durName]!.data as ArrayLike<number>;
          const chunkTimings = durationsToWordTimings(
            chunk.wordSpans,
            durData,
            part.length,
            sampleRate,
            timeOffsetSec,
          );
          for (const wt of chunkTimings) allWordTimings.push(wt);
        }

        timeOffsetSec += part.length / sampleRate;
        if (ci < chunks.length - 1) {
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
};
