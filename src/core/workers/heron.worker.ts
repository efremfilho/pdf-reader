/**
 * Isolated Docling Heron layout detection worker (Stage 0 Proof 2).
 *
 * Critical runtime rules verified from `docling-project/docling.rs`:
 * - Uses `onnxruntime-web/webgpu` (native WebGPU EP, NOT JSEP) when running on
 *   WebGPU, because JSEP lacks `AveragePool(ceil_mode)` required by Heron.
 * - Uses fp32 (`docling-project/docling-layout-heron-onnx`, ~171 MB) on WebGPU
 *   and int8 (`pivozavrus/docling-rs-models/layout_heron_int8.onnx`, ~68.5 MB)
 *   ONLY on WASM — int8 QDQ diverges on WebGPU.
 * - Points `ort.env.wasm.wasmPaths` strictly to self-hosted `ort/` assets.
 */

import type * as OrtNamespace from 'onnxruntime-web';
import { HERON_MODELS, MODEL_BASE_URL } from '../config.ts';
import {
  HERON_INPUT_SIZE,
  decodeHeronDetections,
  decodeHeronPostprocessed,
  preprocessHeronRgba,
  preprocessHeronRgbaUint8,
} from '../heron-codec.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import { configureSelfHostedOrtWasm } from '../ort-wasm.ts';
import type { ExecutionBackend } from '../types.ts';
import type { LayoutWorkerRequest, LayoutWorkerResponse } from '../worker-protocol.ts';

type OrtModule = typeof OrtNamespace;

let ortMod: OrtModule | null = null;
let loadedOrtKind: ExecutionBackend | null = null;
let session: OrtNamespace.InferenceSession | null = null;
let activeBackend: ExecutionBackend | null = null;
let activePrecision: 'fp32' | 'int8' | null = null;

async function probeWebGpu(): Promise<{ available: boolean; info: string }> {
  const nav = self.navigator as Navigator & {
    gpu?: {
      requestAdapter(opts?: { powerPreference?: string }): Promise<{
        info?: { vendor?: string; architecture?: string; description?: string };
      } | null>;
    };
  };
  if (!nav.gpu) return { available: false, info: 'navigator.gpu unavailable' };
  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { available: false, info: 'No WebGPU adapter returned' };
    const info = adapter.info
      ? [adapter.info.vendor, adapter.info.architecture, adapter.info.description]
          .filter(Boolean)
          .join(' ')
      : 'WebGPU adapter available';
    return { available: true, info };
  } catch (err) {
    return { available: false, info: err instanceof Error ? err.message : String(err) };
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

function buildModelUrl(base: string, repoId: string, file: string): string {
  return `${base.replace(/\/+$/, '')}/${repoId}/resolve/main/${file}`;
}

function post(msg: LayoutWorkerResponse) {
  self.postMessage(msg);
}

self.onmessage = async (event: MessageEvent<LayoutWorkerRequest>) => {
  const req = event.data;

  if (req.type === 'layout:init') {
    try {
      const modelBase = (req.modelBaseUrl || MODEL_BASE_URL).replace(/\/+$/, '');
      const gpu = req.backend === 'webgpu' ? await probeWebGpu() : { available: false, info: '' };

      let actualBackend: ExecutionBackend = req.backend === 'webgpu' && gpu.available ? 'webgpu' : 'wasm';
      let spec = actualBackend === 'webgpu' ? HERON_MODELS.fp32 : HERON_MODELS.int8;
      let modelUrl = buildModelUrl(modelBase, spec.repoId, spec.file);

      // Avoid mixing ORT builds within a single worker instance.
      if (loadedOrtKind && loadedOrtKind !== actualBackend) {
        throw new Error(
          `Worker already loaded ORT ${loadedOrtKind}; spawn a fresh worker to switch to ${actualBackend}.`,
        );
      }

      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: {
          stage: 'download',
          detail: `Fetching Heron (${spec.precision}) for ${actualBackend}...`,
        },
      });

      const fetched = await fetchModelArrayBuffer(modelUrl, (loadedBytes, totalBytes) => {
        post({
          id: req.id,
          idRef: req.id,
          type: 'progress',
          progress: {
            stage: 'download',
            loadedBytes,
            totalBytes,
            percent: totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 100) : undefined,
          },
        });
      });

      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: { stage: 'session', detail: `Initializing ONNX session (${actualBackend})...` },
      });

      const ort = await loadOrt(actualBackend, req.appBaseUrl);
      const tInit = performance.now();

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
          // Never run int8 on WebGPU; if WebGPU session creation fails for fp32, fall back to WASM.
          actualBackend = 'wasm';
          session = await ort.InferenceSession.create(fetched.buffer, {
            executionProviders: ['wasm'],
            logSeverityLevel: 3,
          });
          gpu.info = `${gpu.info} (fallback to wasm: ${
            webgpuErr instanceof Error ? webgpuErr.message : String(webgpuErr)
          })`;
        } else {
          throw webgpuErr;
        }
      }

      const sessionInitMs = performance.now() - tInit;
      activeBackend = actualBackend;
      activePrecision = spec.precision;

      post({
        id: req.id,
        type: 'layout:ready',
        requestedBackend: req.backend,
        actualBackend,
        precision: activePrecision,
        modelUrl,
        downloadBytes: fetched.bytes,
        downloadMs: fetched.elapsedMs,
        sessionInitMs,
        fromCache: fetched.fromCache,
        gpuInfo: gpu.info || undefined,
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

  if (req.type === 'layout:detect') {
    try {
      if (!session || !ortMod || !activeBackend) {
        throw new Error('Heron layout session not initialized');
      }

      const tTotal0 = performance.now();
      const tPre0 = tTotal0;
      const rgba = new Uint8ClampedArray(req.rgba);
      const imageInputName =
        session.inputNames.find((n) => n !== 'orig_target_sizes') ?? 'pixel_values';
      const inputMeta = session.inputMetadata?.find((m) => m.name === imageInputName);
      const expectsUint8 =
        (inputMeta && 'type' in inputMeta && inputMeta.type === 'uint8') ||
        session.inputNames.includes('orig_target_sizes');

      const inputTensor = expectsUint8
        ? new ortMod.Tensor(
            'uint8',
            preprocessHeronRgbaUint8(rgba, req.imageWidth, req.imageHeight, HERON_INPUT_SIZE),
            [1, 3, HERON_INPUT_SIZE, HERON_INPUT_SIZE],
          )
        : new ortMod.Tensor(
            'float32',
            preprocessHeronRgba(rgba, req.imageWidth, req.imageHeight, HERON_INPUT_SIZE),
            [1, 3, HERON_INPUT_SIZE, HERON_INPUT_SIZE],
          );
      const preprocessMs = performance.now() - tPre0;

      const tInf0 = performance.now();
      const feeds: Record<string, OrtNamespace.Tensor> = {
        [imageInputName]: inputTensor,
      };
      if (session.inputNames.includes('orig_target_sizes')) {
        // Using a square [640, 640] makes [W, H] vs [H, W] conventions identical,
        // and we rescale accurately to (pageWidth, pageHeight) during decode.
        feeds['orig_target_sizes'] = new ortMod.Tensor(
          'int64',
          BigInt64Array.from([BigInt(HERON_INPUT_SIZE), BigInt(HERON_INPUT_SIZE)]),
          [1, 2],
        );
      }
      const outputs = await session.run(feeds);
      const inferenceMs = performance.now() - tInf0;

      const tDec0 = performance.now();
      let regions;
      if (outputs['labels'] && outputs['boxes'] && outputs['scores']) {
        const labelsData = outputs['labels'].data as ArrayLike<number | bigint>;
        const boxesTensor = outputs['boxes'];
        const scoresTensor = outputs['scores'];
        const boxesData =
          boxesTensor.data instanceof Float32Array
            ? boxesTensor.data
            : Float32Array.from(boxesTensor.data as ArrayLike<number>);
        const scoresData =
          scoresTensor.data instanceof Float32Array
            ? scoresTensor.data
            : Float32Array.from(scoresTensor.data as ArrayLike<number>);
        regions = decodeHeronPostprocessed(
          labelsData,
          boxesData,
          scoresData,
          HERON_INPUT_SIZE,
          req.pageWidth,
          req.pageHeight,
        );
      } else {
        const logitsTensor = outputs['logits'] ?? outputs[session.outputNames[0]!];
        const boxesTensor = outputs['pred_boxes'] ?? outputs[session.outputNames[1]!];
        if (!logitsTensor || !boxesTensor) {
          throw new Error(`Unexpected Heron outputs: ${Object.keys(outputs).join(', ')}`);
        }

        const numQueries = Number(logitsTensor.dims[1] ?? 300);
        const numClasses = Number(logitsTensor.dims[2] ?? 17);
        const logitsData =
          logitsTensor.data instanceof Float32Array
            ? logitsTensor.data
            : Float32Array.from(logitsTensor.data as ArrayLike<number>);
        const boxesData =
          boxesTensor.data instanceof Float32Array
            ? boxesTensor.data
            : Float32Array.from(boxesTensor.data as ArrayLike<number>);

        regions = decodeHeronDetections(
          logitsData,
          boxesData,
          numQueries,
          numClasses,
          req.pageWidth,
          req.pageHeight,
        );
      }
      const decodeMs = performance.now() - tDec0;

      post({
        id: req.id,
        type: 'layout:regions',
        regions,
        preprocessMs,
        inferenceMs,
        decodeMs,
        totalMs: performance.now() - tTotal0,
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
