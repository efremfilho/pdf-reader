/**
 * Isolated Supertonic 3 TTS worker.
 * Uses `open-world-group/Supertonic-3-ONNX` via `@huggingface/transformers` v4:
 * - WebGPU: `dtype: 'fp16'` (~200 MB) when `shader-f16` is supported, else `fp32`
 * - WASM: `dtype: { text_encoder: 'fp32', latent_denoiser: 'q8', voice_decoder: 'fp32' }`
 *   (~207 MB, ~40% less RAM and ~2.6x faster than fp32 on WASM)
 * - Splits long sentences safely into <= 260-char chunks (110 for ko/ja) and
 *   stitches PCM cleanly with a short inter-chunk breath pause.
 * - Self-hosted ONNX Runtime WASM files via `ort-tf/` (zero runtime CDN scripts/WASM).
 */

import { env, pipeline, type TextToAudioPipeline } from '@huggingface/transformers';
import { MODEL_BASE_URL, SUPERTONIC_MODEL } from '../config.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import type { ExecutionBackend } from '../types.ts';
import { analyzePcmHealth } from '../wav.ts';
import type { TtsWorkerRequest, TtsWorkerResponse } from '../worker-protocol.ts';

let ttsPipeline: TextToAudioPipeline | null = null;
let loadedBackend: ExecutionBackend | null = null;
let activeModelBase = MODEL_BASE_URL;
const voiceEmbeddingCache = new Map<string, Float32Array>();

function post(msg: TtsWorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

async function probeWebGpuCapabilities(): Promise<{ available: boolean; hasFp16: boolean }> {
  const nav = self.navigator as Navigator & {
    gpu?: {
      requestAdapter(opts?: { powerPreference?: string }): Promise<{
        features?: { has(feature: string): boolean };
      } | null>;
    };
  };
  if (!nav.gpu) return { available: false, hasFp16: false };
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) return { available: false, hasFp16: false };
    const hasFp16 = Boolean(adapter.features?.has('shader-f16'));
    return { available: true, hasFp16 };
  } catch {
    return { available: false, hasFp16: false };
  }
}

function cleanTextForSupertonic(text: string): string {
  return text
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019´`]/g, "'")
    .replace(/[–—‑]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits long utterances safely below Supertonic 3's 300-char (120 ko/ja)
 * duration-stability limit at clause boundaries (punctuation, then whitespace).
 */
function chunkTextForSupertonic(text: string, lang: string): string[] {
  const maxChars = lang === 'ko' || lang === 'ja' ? 110 : 260;
  const clean = cleanTextForSupertonic(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars);
    let splitAt = -1;
    for (const sep of ['; ', ': ', ', ', ' - ', ' ']) {
      const idx = slice.lastIndexOf(sep);
      if (idx >= Math.floor(maxChars * 0.45)) {
        splitAt = idx + sep.length;
        break;
      }
    }
    if (splitAt <= 0) splitAt = maxChars;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function wrapSupertonicChunk(chunk: string, lang: string): string {
  let text = chunk.trim();
  if (!text) return `<${lang}>.</${lang}>`;
  if (!/[.!?;:,'")\]}…]$/.test(text)) {
    text += '.';
  }
  return `<${lang}>${text}</${lang}>`;
}

function voiceEmbeddingUrl(modelBase: string, voice: string): string {
  const safeVoice = (SUPERTONIC_MODEL.voices as readonly string[]).includes(voice) ? voice : 'F1';
  return `${modelBase.replace(/\/+$/, '')}/${SUPERTONIC_MODEL.repoId}/resolve/main/voices/${safeVoice}.bin`;
}

/**
 * Fetches a Supertonic speaker embedding once via Cache Storage and caches the
 * decoded Float32Array in worker RAM so subsequent sentences make ZERO network
 * requests and work completely offline.
 */
async function loadVoiceEmbedding(modelBase: string, voice: string): Promise<Float32Array> {
  const safeVoice = (SUPERTONIC_MODEL.voices as readonly string[]).includes(voice) ? voice : 'F1';
  const cacheKey = `${modelBase}|${safeVoice}`;
  const cached = voiceEmbeddingCache.get(cacheKey);
  if (cached) return cached;

  const url = voiceEmbeddingUrl(modelBase, safeVoice);
  const fetched = await fetchModelArrayBuffer(url);
  const embedding = new Float32Array(fetched.buffer);
  voiceEmbeddingCache.set(cacheKey, embedding);
  return embedding;
}

function concatPcmChunks(chunks: Float32Array[], sampleRate: number): Float32Array {
  if (chunks.length === 1) return chunks[0]!;
  const gapSamples = Math.round(sampleRate * 0.08); // 80 ms inter-clause pause
  const totalLen =
    chunks.reduce((sum, c) => sum + c.length, 0) + gapSamples * Math.max(0, chunks.length - 1);
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i]!, offset);
    offset += chunks[i]!.length;
    if (i < chunks.length - 1) offset += gapSamples;
  }
  return out;
}

async function handleSupertonicRequest(
  req: TtsWorkerRequest,
  enqueuedEpoch: number,
): Promise<void> {

  if (req.type === 'tts:init') {
    const t0 = performance.now();
    try {
      activeModelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');

      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.useBrowserCache = typeof caches !== 'undefined';
      env.remoteHost = `${activeModelBase}/`;
      if (env.backends.onnx.wasm) {
        await configureSelfHostedOrtWasm(
          env.backends.onnx.wasm,
          'ort-tf/',
          'ort-wasm-simd-threaded.asyncify.wasm',
          req.appBaseUrl,
        );
      }

      const gpuCaps =
        req.backend === 'webgpu'
          ? await probeWebGpuCapabilities()
          : { available: false, hasFp16: false };
      const actualBackend: ExecutionBackend =
        req.backend === 'webgpu' && gpuCaps.available ? 'webgpu' : 'wasm';

      const dtypeOption =
        actualBackend === 'webgpu'
          ? gpuCaps.hasFp16
            ? ('fp16' as const)
            : ('fp32' as const)
          : ({
              text_encoder: 'fp32',
              latent_denoiser: 'q8',
              voice_decoder: 'fp32',
            } as const);

      const dtypeDescription =
        actualBackend === 'webgpu'
          ? gpuCaps.hasFp16
            ? 'fp16'
            : 'fp32 (no shader-f16)'
          : 'text_encoder:fp32, latent_denoiser:q8, voice_decoder:fp32';

      if (ttsPipeline && loadedBackend === actualBackend) {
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

      const fileTotals = new Map<string, number>();
      const fileLoaded = new Map<string, number>();

      const created = await (pipeline as unknown as (
        task: 'text-to-speech',
        model: string,
        options: Record<string, unknown>,
      ) => Promise<TextToAudioPipeline>)('text-to-speech', SUPERTONIC_MODEL.repoId, {
        device: actualBackend,
        dtype: dtypeOption,
        progress_callback: (info: {
          status?: string;
          file?: string;
          loaded?: number;
          total?: number;
          progress?: number;
        }) => {
          if (info.file) {
            if (typeof info.total === 'number' && info.total > 0) {
              fileTotals.set(info.file, info.total);
            }
            if (typeof info.loaded === 'number' && info.loaded > 0) {
              const prev = fileLoaded.get(info.file) ?? 0;
              fileLoaded.set(info.file, Math.max(prev, info.loaded));
            }
          }
          const loadedBytes = Array.from(fileLoaded.values()).reduce((a, b) => a + b, 0);
          const totalBytes = Array.from(fileTotals.values()).reduce((a, b) => a + b, 0);
          post({
            id: req.id,
            idRef: req.id,
            type: 'progress',
            progress: {
              stage: info.status || 'download',
              loadedBytes,
              totalBytes,
              percent:
                totalBytes > 0
                  ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
                  : info.progress,
              detail: info.file,
            },
          });
        },
      });

      ttsPipeline = created;
      loadedBackend = actualBackend;

      const downloadBytes =
        Array.from(fileTotals.values()).reduce((a, b) => a + b, 0) ||
        Array.from(fileLoaded.values()).reduce((a, b) => a + b, 0);

      post({
        id: req.id,
        type: 'tts:ready',
        requestedBackend: req.backend,
        actualBackend,
        dtypeDescription,
        downloadBytes,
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
      if (!ttsPipeline) {
        throw new Error('Supertonic 3 pipeline not initialized');
      }

      const chunks = chunkTextForSupertonic(req.text, req.lang);
      const voiceEmbedding = await loadVoiceEmbedding(activeModelBase, req.voice);
      const t0 = performance.now();

      let sampleRate: number = SUPERTONIC_MODEL.sampleRate;
      const pcmParts: Float32Array[] = [];

      for (const chunk of chunks.length > 0 ? chunks : ['.']) {
        if (enqueuedEpoch !== supertonicCancelEpoch) {
          post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
          return;
        }
        const wrapped = wrapSupertonicChunk(chunk, req.lang);
        const rawOutput = await (ttsPipeline as unknown as (
          text: string,
          options: Record<string, unknown>,
        ) => Promise<{ audio: Float32Array; sampling_rate: number }>)(wrapped, {
          speaker_embeddings: voiceEmbedding,
          num_inference_steps: req.numInferenceSteps ?? 4,
          speed: 1.0, // Always synthesize at 1x; playback speed is controlled live by HTMLAudioElement.playbackRate
        });

        const part =
          rawOutput.audio instanceof Float32Array
            ? rawOutput.audio
            : Float32Array.from(rawOutput.audio);
        if (rawOutput.sampling_rate) sampleRate = rawOutput.sampling_rate;
        pcmParts.push(part);
      }

      if (enqueuedEpoch !== supertonicCancelEpoch) {
        post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
        return;
      }

      let pcm = concatPcmChunks(pcmParts, sampleRate);
      const health = analyzePcmHealth(pcm, chunks.length > 0);
      if (!health.isHealthy && loadedBackend === 'webgpu') {
        // GPU fp16/shader precision anomaly: transparently rebuild Supertonic on WASM mixed-q8.
        ttsPipeline = await (pipeline as unknown as (
          task: 'text-to-speech',
          model: string,
          options: Record<string, unknown>,
        ) => Promise<TextToAudioPipeline>)('text-to-speech', SUPERTONIC_MODEL.repoId, {
          device: 'wasm',
          dtype: {
            text_encoder: 'fp32',
            latent_denoiser: 'q8',
            voice_decoder: 'fp32',
          },
        });
        loadedBackend = 'wasm';
        const retryParts: Float32Array[] = [];
        for (const chunk of chunks.length > 0 ? chunks : ['.']) {
          if (enqueuedEpoch !== supertonicCancelEpoch) {
            post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
            return;
          }
          const wrapped = wrapSupertonicChunk(chunk, req.lang);
          const retryOut = await (ttsPipeline as unknown as (
            text: string,
            options: Record<string, unknown>,
          ) => Promise<{ audio: Float32Array; sampling_rate: number }>)(wrapped, {
            speaker_embeddings: voiceEmbedding,
            num_inference_steps: req.numInferenceSteps ?? 4,
            speed: 1.0,
          });
          retryParts.push(
            retryOut.audio instanceof Float32Array ? retryOut.audio : Float32Array.from(retryOut.audio),
          );
          if (retryOut.sampling_rate) sampleRate = retryOut.sampling_rate;
        }
        pcm = concatPcmChunks(retryParts, sampleRate);
      }

      const synthMs = performance.now() - t0;
      const audioDurationSec = pcm.length / sampleRate;
      const rtf = audioDurationSec > 0 ? synthMs / 1000 / audioDurationSec : 0;
      const outBuffer = pcm.slice().buffer;

      post(
        {
          id: req.id,
          type: 'tts:audio',
          pcm: outBuffer,
          sampleRate,
          audioDurationSec,
          synthMs,
          rtf,
        },
        [outBuffer],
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

let supertonicChain = Promise.resolve();
let supertonicCancelEpoch = 0;
self.onmessage = (event: MessageEvent<TtsWorkerRequest>) => {
  const req = event.data;
  if (req.type === 'tts:cancel-pending') {
    supertonicCancelEpoch++;
    return;
  }
  const enqueuedEpoch = supertonicCancelEpoch;
  supertonicChain = supertonicChain.then(() => {
    if (req.type === 'tts:synthesize' && enqueuedEpoch !== supertonicCancelEpoch) {
      post({ id: req.id, type: 'error', message: 'Synthesis cancelled' });
      return;
    }
    return handleSupertonicRequest(req, enqueuedEpoch);
  });
};
