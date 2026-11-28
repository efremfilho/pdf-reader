/**
 * Isolated Supertonic 3 TTS worker (Stage 0 Proof 3).
 * Uses `open-world-group/Supertonic-3-ONNX` via `@huggingface/transformers` v4:
 * - WebGPU: `dtype: 'fp16'` (~200 MB total)
 * - WASM: `dtype: { text_encoder: 'fp32', latent_denoiser: 'q8', voice_decoder: 'fp32' }`
 *   (~207 MB total, ~40% less RAM and ~2.6x faster than fp32 on WASM per model card)
 * - Self-hosted ONNX Runtime WASM files via `ort-tf/` (zero runtime CDN scripts/WASM).
 * - Respects `VITE_MODEL_BASE_URL`.
 */

import { env, pipeline, type TextToAudioPipeline } from '@huggingface/transformers';
import { MODEL_BASE_URL, SUPERTONIC_MODEL, resolveAppAssetUrl } from '../config.ts';
import type { ExecutionBackend } from '../types.ts';
import type { TtsWorkerRequest, TtsWorkerResponse } from '../worker-protocol.ts';

let ttsPipeline: TextToAudioPipeline | null = null;
let loadedBackend: ExecutionBackend | null = null;
let activeModelBase = MODEL_BASE_URL;

function post(msg: TtsWorkerResponse) {
  self.postMessage(msg);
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
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { available: false, hasFp16: false };
    const hasFp16 = Boolean(adapter.features?.has('shader-f16'));
    return { available: true, hasFp16 };
  } catch {
    return { available: false, hasFp16: false };
  }
}

function normalizeSupertonicInput(text: string, lang: string): string {
  let clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return `<${lang}>.</${lang}>`;
  if (!/[.!?;:,'")\]}…]$/.test(clean)) {
    clean += '.';
  }
  return `<${lang}>${clean}</${lang}>`;
}

function voiceEmbeddingUrl(modelBase: string, voice: string): string {
  const safeVoice = (SUPERTONIC_MODEL.voices as readonly string[]).includes(voice) ? voice : 'F1';
  return `${modelBase.replace(/\/+$/, '')}/${SUPERTONIC_MODEL.repoId}/resolve/main/voices/${safeVoice}.bin`;
}

self.onmessage = async (event: MessageEvent<TtsWorkerRequest>) => {
  const req = event.data;

  if (req.type === 'tts:init') {
    const t0 = performance.now();
    try {
      activeModelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');

      // Configure Transformers.js v4 to load all runtime WASM strictly from self-hosted assets.
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.remoteHost = `${activeModelBase}/`;
      if (env.backends.onnx.wasm) {
        env.backends.onnx.wasm.wasmPaths = resolveAppAssetUrl('ort-tf/', req.appBaseUrl);
        env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
          ? Math.min(self.navigator.hardwareConcurrency || 4, 8)
          : 1;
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

      // Create the Transformers.js v4 text-to-speech pipeline.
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

      const downloadBytes = Array.from(fileTotals.values()).reduce((a, b) => a + b, 0) ||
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

      const wrapped = normalizeSupertonicInput(req.text, req.lang);
      const voiceUrl = voiceEmbeddingUrl(activeModelBase, req.voice);

      const t0 = performance.now();
      const rawOutput = await (ttsPipeline as unknown as (
        text: string,
        options: Record<string, unknown>,
      ) => Promise<{ audio: Float32Array; sampling_rate: number }>)(wrapped, {
        speaker_embeddings: voiceUrl,
        num_inference_steps: req.numInferenceSteps ?? 5,
        speed: req.speed ?? 1.0,
      });
      const synthMs = performance.now() - t0;

      const pcm =
        rawOutput.audio instanceof Float32Array
          ? rawOutput.audio
          : Float32Array.from(rawOutput.audio);
      const sampleRate = rawOutput.sampling_rate || SUPERTONIC_MODEL.sampleRate;
      const audioDurationSec = pcm.length / sampleRate;
      const rtf = audioDurationSec > 0 ? synthMs / 1000 / audioDurationSec : 0;

      // Copy into a dedicated ArrayBuffer before transferring.
      const outBuffer = pcm.slice().buffer;

      post({
        id: req.id,
        type: 'tts:audio',
        pcm: outBuffer,
        sampleRate,
        audioDurationSec,
        synthMs,
        rtf,
      });
    } catch (err) {
      post({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
