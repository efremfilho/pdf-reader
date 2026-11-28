/**
 * Stage 0 evaluation worker for `docling.rs-wasm`.
 * Tests BOTH:
 * 1. `convert(bytes, filename, "md")` (pure text-layer extraction)
 * 2. `DigitalConverter` + Heron ONNX layout session (`add_page` -> `finish("md" | "json")`)
 * so we can verify in a real browser whether `docling.rs-wasm` delivers reading
 * order, sections, and tables cleanly for PDFs with a text layer.
 */

import * as doclingMod from 'docling.rs-wasm/web';
import doclingWasmUrl from 'docling.rs-wasm/web/docling_wasm_bg.wasm?url';
import type * as OrtNamespace from 'onnxruntime-web';
import { HERON_MODELS, MODEL_BASE_URL, resolveAppAssetUrl } from '../config.ts';
import { fetchModelArrayBuffer } from '../model-cache.ts';
import type { DoclingEvalRequest, DoclingEvalResponse } from '../worker-protocol.ts';

let wasmReady = false;

function post(msg: DoclingEvalResponse) {
  self.postMessage(msg);
}

self.onmessage = async (event: MessageEvent<DoclingEvalRequest>) => {
  const req = event.data;
  if (req.type !== 'docling:eval-digital') return;

  try {
    if (!wasmReady) {
      post({
        id: req.id,
        idRef: req.id,
        type: 'progress',
        progress: { stage: 'wasm', detail: 'Initializing docling.rs-wasm...' },
      });
      await doclingMod.default({ module_or_path: doclingWasmUrl });
      wasmReady = true;
    }

    const pdfBytes = new Uint8Array(req.pdfBytes);

    // 1) Pure text-layer conversion
    const tText0 = performance.now();
    const textLayerMarkdown = doclingMod.convert(pdfBytes, req.filename, 'md');
    const textLayerMs = performance.now() - tText0;

    // 2) Structured DigitalConverter with Heron layout session (int8 on WASM / fp32 on WebGPU)
    const spec = req.backend === 'webgpu' ? HERON_MODELS.fp32 : HERON_MODELS.int8;
    const modelUrl = `${MODEL_BASE_URL}/${spec.repoId}/resolve/main/${spec.file}`;

    const fetched = await fetchModelArrayBuffer(modelUrl);
    const ort = (
      req.backend === 'webgpu'
        ? await import('onnxruntime-web/webgpu')
        : await import('onnxruntime-web/wasm')
    ) as unknown as typeof OrtNamespace;
    ort.env.wasm.wasmPaths = resolveAppAssetUrl('ort/', req.appBaseUrl);
    ort.env.wasm.numThreads = self.crossOriginIsolated
      ? Math.min(self.navigator.hardwareConcurrency || 4, 8)
      : 1;
    ort.env.logLevel = 'error';

    let session: OrtNamespace.InferenceSession;
    try {
      session = await ort.InferenceSession.create(fetched.buffer, {
        executionProviders: [req.backend],
        logSeverityLevel: 3,
      });
    } catch {
      session = await ort.InferenceSession.create(fetched.buffer, {
        executionProviders: ['wasm'],
        logSeverityLevel: 3,
      });
    }

    const layoutInterop = {
      run: async (data: Float32Array) => {
        const inputName = session.inputNames[0] ?? 'pixel_values';
        const results = await session.run({
          [inputName]: new ort.Tensor('float32', data, [1, 3, 640, 640]),
        });
        const logits = results['logits'] ?? results[session.outputNames[0]!]!;
        const boxes = results['pred_boxes'] ?? results[session.outputNames[1]!]!;
        return {
          logits: { data: logits.data, dims: Array.from(logits.dims) },
          boxes: { data: boxes.data, dims: Array.from(boxes.dims) },
        };
      },
    };

    const rgba = new Uint8Array(req.rgba);
    const tDig0 = performance.now();

    const convMd = new doclingMod.DigitalConverter(pdfBytes);
    const pageCount = convMd.page_count();
    await convMd.add_page(0, rgba, req.imageWidth, req.imageHeight, req.scale, layoutInterop, null);
    const digitalMarkdown = convMd.finish(req.filename, 'md', 'placeholder');
    convMd.free();

    const convJson = new doclingMod.DigitalConverter(pdfBytes);
    await convJson.add_page(0, rgba, req.imageWidth, req.imageHeight, req.scale, layoutInterop, null);
    const digitalJson = convJson.finish(req.filename, 'json', 'placeholder');
    convJson.free();

    const digitalMs = performance.now() - tDig0;
    await session.release();

    post({
      id: req.id,
      type: 'docling:result',
      textLayerMarkdown,
      textLayerMs,
      digitalMarkdown,
      digitalJson,
      digitalMs,
      pageCount,
      exports: Object.keys(doclingMod),
    });
  } catch (err) {
    post({
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
