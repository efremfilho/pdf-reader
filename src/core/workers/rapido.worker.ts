/**
 * Isolated Rápido PT-BR 48 kHz TTS Web Worker (`edwixx/rapido-tts` via
 * `OpenVoiceOS-Model-Exports/rapido-pt_br-edwixx-graphemes`, Apache-2.0).
 *
 * - Runs 4 ONNX graphs (`text_encoder`, `aligner`, `model` int8 flow DiT,
 *   and `decoder` AudioVAE 48 kHz) via self-hosted `onnxruntime-web`.
 * - Uses WebGPU for the heavy 48 kHz convolutional AudioVAE `decoder` when
 *   supported, validated with `analyzePcmHealth` and automatically falling
 *   back to WASM SIMD if GPU execution fails or produces invalid samples.
 * - Produces exact native word timestamps straight from `text_encoder` durations
 *   (`1 frame = 1920 / 48000 = 40 ms`).
 * - Strictly serializes worker calls while supporting instant `tts:cancel-pending`
 *   so voice switching and seeking drop stale queued lookahead work in 0 ms.
 */

import type * as OrtNamespace from 'onnxruntime-web';
import { MODEL_BASE_URL, RAPIDO_MODEL } from '../config.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import {
  RAPIDO_DEFAULT_VOCAB,
  buildRapidoFrameLayout,
  buildRapidoWordLayout,
  chunkNormalizedRapidoText,
  normalizePtBrForRapido,
} from '../tts/rapido-frontend.ts';
import type { WordTiming } from '../tts/types.ts';
import type { ExecutionBackend } from '../types.ts';
import { analyzePcmHealth } from '../wav.ts';
import type { TtsWorkerRequest, TtsWorkerResponse } from '../worker-protocol.ts';

type OrtModule = typeof OrtNamespace;

interface RapidoConfig {
  phoneme_id_map?: Record<string, number>;
  hop_length?: number;
  audio?: { sample_rate?: number };
  engine_params?: {
    latent_mean: number[];
    latent_std: number[];
    steps?: number;
    guidance?: number;
    seed?: number;
  };
}

let ortMod: OrtModule | null = null;
let loadedOrtKind: ExecutionBackend | null = null;

let textEncoderSess: OrtNamespace.InferenceSession | null = null;
let alignerSess: OrtNamespace.InferenceSession | null = null;
let flowModelSess: OrtNamespace.InferenceSession | null = null;
let decoderSess: OrtNamespace.InferenceSession | null = null;

let decoderOnWebGpu = false;
let decoderBufferCopy: ArrayBuffer | null = null;
let loadedBackend: ExecutionBackend | null = null;

let vocabMap: Record<string, number> = { ...RAPIDO_DEFAULT_VOCAB };
let latentMean = new Float32Array(64);
let latentStd = new Float32Array(64).fill(1);
let hopLength: number = RAPIDO_MODEL.hopLength;
let sampleRate: number = RAPIDO_MODEL.sampleRate;
let defaultGuidance = 4.0;
let defaultSeed = 0;

let cancelEpoch = 0;

function post(msg: TtsWorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

function modelFileUrl(base: string, file: string) {
  const { repoId, revision, files, fileSizes } = RAPIDO_MODEL;
  const key = (Object.keys(fileSizes) as Array<keyof typeof fileSizes>).find(k => files[k] === file);
  // Preserve offline playback for browsers which cached the previous int8 release.
  const previous = file === files.flowModel ? 'model.onnx' : file;
  return {
    url: `${base}/${repoId}/resolve/${revision}/${file}`,
    legacyCacheUrl: `${base}/Phoonnx/phoonnx-rapido/resolve/main/edwixx__rapido-tts-int8/${previous}`,
    expectedBytes: key ? fileSizes[key] : undefined,
  };
}

async function probeWebGpu(): Promise<boolean> {
  const nav = self.navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown | null> };
  };
  if (!nav.gpu) return false;
  try {
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

/**
 * Loads a single ONNX Runtime Web build for this worker (`webgpu` OR `wasm`).
 * Never mix both builds inside the same worker — `onnxruntime-common` shares a
 * single global backend registry per worker and booting `wasm` first disables
 * `webgpu` execution provider registration.
 */
async function loadOrt(kind: ExecutionBackend, appBaseUrl: string): Promise<OrtModule> {
  if (ortMod && loadedOrtKind === kind) return ortMod;
  if (ortMod && loadedOrtKind && loadedOrtKind !== kind) {
    throw new Error(
      `Rápido worker already loaded ORT ${loadedOrtKind}; spawn a fresh worker to switch to ${kind}.`,
    );
  }
  const mod =
    kind === 'webgpu'
      ? ((await import('onnxruntime-web/webgpu')) as unknown as OrtModule)
      : ((await import('onnxruntime-web/wasm')) as unknown as OrtModule);
  await configureSelfHostedOrtWasm(
    mod.env.wasm,
    'ort/',
    kind === 'webgpu'
      ? 'ort-wasm-simd-threaded.asyncify.wasm'
      : 'ort-wasm-simd-threaded.wasm',
    appBaseUrl,
  );
  mod.env.logLevel = 'error';
  ortMod = mod;
  loadedOrtKind = kind;
  return mod;
}

function makeGaussianNoise(len: number, seed = 0): Float32Array {
  let state = (seed >>> 0) || 123456789;
  const nextU = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) + 1) / 4294967297;
  };
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 2) {
    const u1 = Math.max(1e-7, nextU());
    const u2 = nextU();
    const r = Math.sqrt(-2.0 * Math.log(u1));
    const theta = 2.0 * Math.PI * u2;
    out[i] = r * Math.cos(theta);
    if (i + 1 < len) out[i + 1] = r * Math.sin(theta);
  }
  return out;
}

async function fallbackDecoderToWasm(): Promise<void> {
  if (!decoderOnWebGpu || !decoderBufferCopy || !ortMod) return;
  if (decoderSess) {
    await decoderSess.release().catch(() => {});
  }
  decoderSess = await ortMod.InferenceSession.create(decoderBufferCopy, {
    executionProviders: ['wasm'],
    logSeverityLevel: 3,
  });
  decoderOnWebGpu = false;
  loadedBackend = 'wasm';
  decoderBufferCopy = null;
}

async function synthesizeChunk(
  normalizedChunk: string,
  speakerId: number,
  steps: number,
  timeOffsetSec: number,
): Promise<{ pcm: Float32Array; wordTimings: WordTiming[] }> {
  const ort = ortMod!;

  const layout = buildRapidoWordLayout(normalizedChunk, vocabMap);
  const L = layout.tokenIds.length;
  if (L === 0) {
    return { pcm: new Float32Array(0), wordTimings: [] };
  }

  const idsTensor = new ort.Tensor(
    'int64',
    BigInt64Array.from(layout.tokenIds.map((x) => BigInt(x))),
    [1, L],
  );
  const encOut = await textEncoderSess!.run({ ids: idsTensor });
  const features = encOut[textEncoderSess!.outputNames[0]!]!;
  const durations = encOut[textEncoderSess!.outputNames[1]!]!;
  const durData = durations.data as ArrayLike<number>;

  const { frameWord, framePos, totalFrames, wordTimings } = buildRapidoFrameLayout(
    durData,
    layout,
    hopLength,
    sampleRate,
    timeOffsetSec,
  );

  const alignOut = await alignerSess!.run({
    features,
    durations,
    word: new ort.Tensor('int64', layout.word, [1, L]),
    word_start: new ort.Tensor('int64', layout.wordStart, [1, L]),
    frame_word: new ort.Tensor('int64', frameWord, [1, totalFrames]),
    frame_pos: new ort.Tensor('float32', framePos, [1, totalFrames]),
    speaker: new ort.Tensor('int64', BigInt64Array.from([BigInt(speakerId)]), [1]),
  });
  const condition = alignOut[alignerSess!.outputNames[0]!]!;

  const dim = latentMean.length;
  const x = makeGaussianNoise(totalFrames * dim, defaultSeed);
  const guidance = new ort.Tensor('float32', new Float32Array([defaultGuidance]), [1]);
  const flowOutName = flowModelSess!.outputNames[0]!;
  const h = 1.0 / steps;
  const xMid = new Float32Array(x.length);

  for (let s = 0; s < steps; s++) {
    const a = s * h;
    const mid = a + h / 2;

    const v1Out = await flowModelSess!.run({
      x: new ort.Tensor('float32', x, [1, totalFrames, dim]),
      condition,
      t: new ort.Tensor('float32', new Float32Array([a]), [1]),
      guidance,
    });
    const v1 = v1Out[flowOutName]!.data as Float32Array;
    for (let i = 0; i < x.length; i++) {
      xMid[i] = x[i]! + (h / 2) * v1[i]!;
    }

    const v2Out = await flowModelSess!.run({
      x: new ort.Tensor('float32', xMid, [1, totalFrames, dim]),
      condition,
      t: new ort.Tensor('float32', new Float32Array([mid]), [1]),
      guidance,
    });
    const v2 = v2Out[flowOutName]!.data as Float32Array;
    for (let i = 0; i < x.length; i++) {
      x[i] = x[i]! + h * v2[i]!;
    }
  }

  // Transpose [T, 64] -> [1, 64, T] and denormalize latent space
  const latents = new Float32Array(dim * totalFrames);
  for (let t = 0; t < totalFrames; t++) {
    const rowOff = t * dim;
    for (let d = 0; d < dim; d++) {
      latents[d * totalFrames + t] = x[rowOff + d]! * latentStd[d]! + latentMean[d]!;
    }
  }

  const runDecode = async (): Promise<Float32Array> => {
    const decOut = await decoderSess!.run({
      latents: new ort.Tensor('float32', latents, [1, dim, totalFrames]),
    });
    const wave = decOut[decoderSess!.outputNames[0]!]!;
    return wave.data instanceof Float32Array
      ? new Float32Array(wave.data)
      : Float32Array.from(wave.data as ArrayLike<number>);
  };

  let pcm: Float32Array;
  try {
    pcm = await runDecode();
    const health = analyzePcmHealth(pcm, true);
    if (!health.isHealthy && decoderOnWebGpu) {
      await fallbackDecoderToWasm();
      pcm = await runDecode();
    }
  } catch (err) {
    if (decoderOnWebGpu) {
      await fallbackDecoderToWasm();
      pcm = await runDecode();
    } else {
      throw err;
    }
  }

  // Once WebGPU produces a verified healthy clip, release our backup decoder ArrayBuffer to save RAM.
  if (decoderOnWebGpu && decoderBufferCopy) {
    decoderBufferCopy = null;
  }

  const finalHealth = analyzePcmHealth(pcm, true);
  if (!finalHealth.isHealthy) {
    throw new Error(
      `Rápido PT-BR produced invalid audio (finite=${finalHealth.finiteRatio.toFixed(3)}, rms=${finalHealth.rms.toExponential(2)})`,
    );
  }

  return { pcm, wordTimings };
}

async function handleRequest(req: TtsWorkerRequest, enqueuedEpoch: number): Promise<void> {
  if (req.type === 'tts:cancel-pending') {
    return;
  }

  if (req.type === 'tts:init') {
    const t0 = performance.now();
    try {
      const base = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');

      if (textEncoderSess && alignerSess && flowModelSess && decoderSess && loadedBackend) {
        post({
          id: req.id,
          type: 'tts:ready',
          requestedBackend: req.backend,
          actualBackend: loadedBackend,
          dtypeDescription: decoderOnWebGpu ? 'int8+webgpu' : 'int8-wasm',
          downloadBytes: 0,
          loadMs: performance.now() - t0,
        });
        return;
      }

      const totalExpected = RAPIDO_MODEL.approxBytes;
      const fileLoaded = { aligner: 0, textEncoder: 0, flowModel: 0, decoder: 0 };
      const emitDownloadProgress = (detail: string) => {
        const loadedBytes =
          fileLoaded.aligner + fileLoaded.textEncoder + fileLoaded.flowModel + fileLoaded.decoder;
        post({
          id: req.id,
          idRef: req.id,
          type: 'progress',
          progress: {
            stage: 'download',
            loadedBytes: Math.min(loadedBytes, totalExpected),
            totalBytes: totalExpected,
            percent: Math.min(100, Math.round((loadedBytes / totalExpected) * 100)),
            detail,
          },
        });
      };

      emitDownloadProgress('Rápido PT-BR (48 kHz)');

      const configFetched = await fetchModelArrayBuffer(modelFileUrl(base, RAPIDO_MODEL.files.config));
      const cfg = JSON.parse(new TextDecoder().decode(configFetched.buffer)) as RapidoConfig;
      if (cfg.phoneme_id_map) vocabMap = cfg.phoneme_id_map;
      if (cfg.hop_length) hopLength = cfg.hop_length;
      if (cfg.audio?.sample_rate) sampleRate = cfg.audio.sample_rate;
      if (cfg.engine_params?.latent_mean) {
        latentMean = Float32Array.from(cfg.engine_params.latent_mean);
      }
      if (cfg.engine_params?.latent_std) {
        latentStd = Float32Array.from(cfg.engine_params.latent_std);
      }
      if (cfg.engine_params?.guidance !== undefined) defaultGuidance = cfg.engine_params.guidance;
      if (cfg.engine_params?.seed !== undefined) defaultSeed = cfg.engine_params.seed;

      const alignerFetched = await fetchModelArrayBuffer(
        modelFileUrl(base, RAPIDO_MODEL.files.aligner),
        (loaded) => {
          fileLoaded.aligner = loaded;
          emitDownloadProgress('aligner.onnx');
        },
      );
      fileLoaded.aligner = alignerFetched.bytes;

      const textEncFetched = await fetchModelArrayBuffer(
        modelFileUrl(base, RAPIDO_MODEL.files.textEncoder),
        (loaded) => {
          fileLoaded.textEncoder = loaded;
          emitDownloadProgress('text_encoder.onnx');
        },
      );
      fileLoaded.textEncoder = textEncFetched.bytes;

      const flowFetched = await fetchModelArrayBuffer(
        modelFileUrl(base, RAPIDO_MODEL.files.flowModel),
        (loaded) => {
          fileLoaded.flowModel = loaded;
          emitDownloadProgress('model.onnx');
        },
      );
      fileLoaded.flowModel = flowFetched.bytes;

      const decFetched = await fetchModelArrayBuffer(
        modelFileUrl(base, RAPIDO_MODEL.files.decoder),
        (loaded) => {
          fileLoaded.decoder = loaded;
          emitDownloadProgress('decoder.onnx');
        },
      );
      fileLoaded.decoder = decFetched.bytes;
      emitDownloadProgress('decoder.onnx');

      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: { stage: 'session', detail: 'Inicializando Rápido PT-BR…' },
      });

      // Probe WebGPU BEFORE loading ONNX Runtime so this worker loads exactly ONE
      // ORT build (`onnxruntime-web/webgpu` when GPU is available, else `onnxruntime-web/wasm`).
      const tryWebGpu = req.backend === 'webgpu' && (await probeWebGpu());
      const ort = await loadOrt(tryWebGpu ? 'webgpu' : 'wasm', req.appBaseUrl);
      const wasmOpts: OrtNamespace.InferenceSession.SessionOptions = {
        executionProviders: ['wasm'],
        logSeverityLevel: 3,
      };

      // The lightweight encoder/aligner and int8 flow DiT run fastest and cleanest on WASM SIMD.
      textEncoderSess = await ort.InferenceSession.create(textEncFetched.buffer, wasmOpts);
      alignerSess = await ort.InferenceSession.create(alignerFetched.buffer, wasmOpts);
      flowModelSess = await ort.InferenceSession.create(flowFetched.buffer, wasmOpts);

      // Run the 48 kHz FP32 AudioVAE convolutional decoder on WebGPU when available,
      // retaining the original buffer until the first clip passes `analyzePcmHealth`.
      let actualBackend: ExecutionBackend = 'wasm';
      if (tryWebGpu) {
        try {
          decoderBufferCopy = decFetched.buffer;
          decoderSess = await ort.InferenceSession.create(decFetched.buffer, {
            executionProviders: ['webgpu'],
            logSeverityLevel: 3,
          });
          decoderOnWebGpu = true;
          actualBackend = 'webgpu';
        } catch {
          decoderOnWebGpu = false;
          decoderBufferCopy = null;
          decoderSess = await ort.InferenceSession.create(decFetched.buffer, wasmOpts);
          actualBackend = 'wasm';
        }
      } else {
        decoderOnWebGpu = false;
        decoderBufferCopy = null;
        decoderSess = await ort.InferenceSession.create(decFetched.buffer, wasmOpts);
        actualBackend = 'wasm';
      }

      loadedBackend = actualBackend;
      const totalBytes =
        configFetched.bytes +
        alignerFetched.bytes +
        textEncFetched.bytes +
        flowFetched.bytes +
        decFetched.bytes;

      post({
        id: req.id,
        type: 'tts:ready',
        requestedBackend: req.backend,
        actualBackend,
        dtypeDescription: decoderOnWebGpu ? 'int8+webgpu' : 'int8-wasm',
        downloadBytes: totalBytes,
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
    if (enqueuedEpoch !== cancelEpoch) {
      post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
      return;
    }

    try {
      if (!textEncoderSess || !alignerSess || !flowModelSess || !decoderSess || !ortMod) {
        throw new Error('Rápido PT-BR session not initialized');
      }

      const t0 = performance.now();
      const speakerId = req.voice === '2' ? 2 : 1;
      const steps = Math.max(4, Math.min(8, req.numInferenceSteps ?? 4));
      const normalized = normalizePtBrForRapido(req.text);
      const chunks = chunkNormalizedRapidoText(normalized, 175);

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

      const gapSamples = Math.round(sampleRate * 0.06);
      const pcmParts: Float32Array[] = [];
      const allTimings: WordTiming[] = [];
      let timeOffsetSec = 0;

      for (let i = 0; i < chunks.length; i++) {
        if (enqueuedEpoch !== cancelEpoch) {
          post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
          return;
        }
        const out = await synthesizeChunk(chunks[i]!, speakerId, steps, timeOffsetSec);
        pcmParts.push(out.pcm);
        for (const wt of out.wordTimings) allTimings.push(wt);
        timeOffsetSec += out.pcm.length / sampleRate;
        if (i < chunks.length - 1) {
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
          wordTimings: allTimings,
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
self.onmessage = (event: MessageEvent<TtsWorkerRequest>) => {
  const req = event.data;
  if (req.type === 'tts:cancel-pending') {
    cancelEpoch++;
    return;
  }
  const enqueuedEpoch = cancelEpoch;
  requestChain = requestChain.then(() => handleRequest(req, enqueuedEpoch));
};
