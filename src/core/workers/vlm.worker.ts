/**
 * Isolated opt-in VLM Web Worker (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`, Apache-2.0).
 * Runs entirely locally via `@huggingface/transformers` v4 using self-hosted `ort-tf/`
 * WASM assets and `VITE_MODEL_BASE_URL`.
 */

import {
  AutoModelForImageTextToText,
  AutoProcessor,
  RawImage,
  env,
} from '@huggingface/transformers';
import { MODEL_BASE_URL, VLM_MODEL } from '../config.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import type { ExecutionBackend } from '../types.ts';
import type { VlmWorkerRequest, VlmWorkerResponse } from '../worker-protocol.ts';

type LoadedProcessor = Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
type LoadedModel = Awaited<ReturnType<typeof AutoModelForImageTextToText.from_pretrained>>;

let processor: LoadedProcessor | null = null;
let model: LoadedModel | null = null;
let loadedBackend: ExecutionBackend | null = null;

function post(msg: VlmWorkerResponse) {
  self.postMessage(msg);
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

self.onmessage = async (event: MessageEvent<VlmWorkerRequest>) => {
  const req = event.data;

  if (req.type === 'vlm:init') {
    const t0 = performance.now();
    try {
      const modelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.useBrowserCache = typeof caches !== 'undefined';
      env.remoteHost = `${modelBase}/`;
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

      // Official Qwen3.5-0.8B-ONNX-OPT dtype guidance + ORT WASM kernel compatibility:
      // - `vision_encoder_q4`/`q4f16`/`quantized` contain `/model/pos_embed/emb_00_Quant`
      //   (`GatherBlockQuantized`) which fails on ORT; `vision_encoder: 'fp16'` has none.
      // - `embed_tokens_q4`/`q4f16` also contain `GatherBlockQuantized(1)` which only has a
      //   WebGPU kernel in ORT Web; on WASM CPU we must use `embed_tokens: 'fp16'`.
      const dtypeConfig =
        actualBackend === 'webgpu'
          ? gpuCaps.hasFp16
            ? ({
                embed_tokens: 'q4f16',
                vision_encoder: 'fp16',
                decoder_model_merged: 'q4f16',
              } as const)
            : ({
                embed_tokens: 'q4',
                vision_encoder: 'fp16',
                decoder_model_merged: 'q4',
              } as const)
          : ({
              embed_tokens: 'fp16',
              vision_encoder: 'fp16',
              decoder_model_merged: 'q4',
            } as const);

      const dtypeDescription =
        actualBackend === 'webgpu'
          ? gpuCaps.hasFp16
            ? 'embed:q4f16, vision:fp16, decoder:q4f16'
            : 'embed:q4, vision:fp16, decoder:q4'
          : 'embed:fp16, vision:fp16, decoder:q4';

      if (processor && model && loadedBackend === actualBackend) {
        post({
          id: req.id,
          type: 'vlm:ready',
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
      const progress_callback = (info: {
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
            fileLoaded.set(info.file, Math.max(fileLoaded.get(info.file) ?? 0, info.loaded));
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
      };

      processor = await AutoProcessor.from_pretrained(VLM_MODEL.repoId, { progress_callback });
      let finalBackend: ExecutionBackend = actualBackend;
      let finalDtypeDescription = dtypeDescription;
      try {
        model = await AutoModelForImageTextToText.from_pretrained(VLM_MODEL.repoId, {
          device: actualBackend,
          dtype: dtypeConfig as unknown as 'q4',
          progress_callback,
        });
      } catch (gpuErr) {
        if (actualBackend === 'webgpu') {
          // Graceful GPU -> WASM fallback if WebGPU shader compilation fails on iGPU.
          finalBackend = 'wasm';
          finalDtypeDescription = 'embed:fp16, vision:fp16, decoder:q4';
          model = await AutoModelForImageTextToText.from_pretrained(VLM_MODEL.repoId, {
            device: 'wasm',
            dtype: {
              embed_tokens: 'fp16',
              vision_encoder: 'fp16',
              decoder_model_merged: 'q4',
            } as unknown as 'q4',
            progress_callback,
          });
        } else {
          throw gpuErr;
        }
      }
      loadedBackend = finalBackend;

      const downloadBytes =
        Array.from(fileTotals.values()).reduce((a, b) => a + b, 0) ||
        Array.from(fileLoaded.values()).reduce((a, b) => a + b, 0);

      post({
        id: req.id,
        type: 'vlm:ready',
        requestedBackend: req.backend,
        actualBackend: finalBackend,
        dtypeDescription: finalDtypeDescription,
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

  if (req.type === 'vlm:summarize') {
    const t0 = performance.now();
    try {
      if (!processor || !model) {
        throw new Error('VLM model not initialized');
      }

      let rawImage: RawImage | null = null;
      if (req.imagePng && req.imagePng.byteLength > 0) {
        const blob = new Blob([req.imagePng], { type: 'image/png' });
        const img = await RawImage.fromBlob(blob);
        // Bound max edge to 384px and min edge to >= 64px (Qwen3.5 patch_size=16 * merge_size=2 = 32)
        // to keep vision encoding fast, memory-light, and safe on tiny cropped figures.
        const maxSide = Math.max(img.width, img.height);
        const minSide = Math.min(img.width, img.height);
        if (maxSide > 384) {
          const scale = 384 / maxSide;
          rawImage = await img.resize(
            Math.max(64, Math.round(img.width * scale)),
            Math.max(64, Math.round(img.height * scale)),
          );
        } else if (minSide < 64 && minSide > 0) {
          const scale = Math.min(384 / Math.max(1, maxSide), 64 / minSide);
          rawImage = await img.resize(
            Math.max(64, Math.round(img.width * scale)),
            Math.max(64, Math.round(img.height * scale)),
          );
        } else {
          rawImage = img;
        }
      }

      const content = rawImage
        ? [
            { type: 'image' },
            { type: 'text', text: req.prompt },
          ]
        : [{ type: 'text', text: req.prompt }];

      const conversation = [{ role: 'user', content }];
      const procAny = processor as unknown as {
        apply_chat_template(
          conv: unknown,
          opts: Record<string, unknown>,
        ): string;
        (text: string, image?: RawImage): Promise<{ input_ids: { dims: number[] } } & Record<string, unknown>>;
        batch_decode(ids: unknown, opts: Record<string, unknown>): string[];
      };

      // Explicitly disable thinking mode on Qwen3.5 so all generated tokens go straight
      // into the concise 1–2 sentence spoken summary instead of <think>...</think> blocks.
      const chatText = procAny.apply_chat_template(conversation, {
        add_generation_prompt: true,
        enable_thinking: false,
      });
      const inputs = rawImage ? await procAny(chatText, rawImage) : await procAny(chatText);

      const runGenerate = async () => {
        const modelAny = model as unknown as {
          generate(opts: Record<string, unknown>): Promise<{
            slice(a: null, b: [number, null]): unknown;
          }>;
        };
        const outputIds = await modelAny.generate({
          ...inputs,
          max_new_tokens: 90,
          do_sample: false,
        });
        const promptLen = inputs.input_ids.dims[inputs.input_ids.dims.length - 1] ?? 0;
        const decoded = procAny.batch_decode(outputIds.slice(null, [promptLen, null]), {
          skip_special_tokens: true,
        });
        return decoded[0] ?? '';
      };

      let summaryText = '';
      try {
        summaryText = await runGenerate();
      } catch (genErr) {
        if (loadedBackend === 'webgpu') {
          // If WebGPU execution fails at generation time, transparently rebuild on WASM.
          model = await AutoModelForImageTextToText.from_pretrained(VLM_MODEL.repoId, {
            device: 'wasm',
            dtype: {
              embed_tokens: 'fp16',
              vision_encoder: 'fp16',
              decoder_model_merged: 'q4',
            } as unknown as 'q4',
          });
          loadedBackend = 'wasm';
          summaryText = await runGenerate();
        } else {
          throw genErr;
        }
      }

      post({
        id: req.id,
        type: 'vlm:summary',
        summary: summaryText,
        elapsedMs: performance.now() - t0,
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
