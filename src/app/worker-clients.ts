/**
 * Typed RPC client wrappers around the isolated core Web Workers.
 * All worker traffic flows through `src/core/worker-protocol.ts`.
 */

import type {
  DoclingEvalRequest,
  DoclingEvalResponse,
  LayoutWorkerRequest,
  LayoutWorkerResponse,
  PdfWorkerRequest,
  PdfWorkerResponse,
  ProgressPayload,
  TtsWorkerRequest,
  TtsWorkerResponse,
} from '../core/worker-protocol.ts';

let nextReqId = 1;

function makeId(): number {
  return nextReqId++;
}

export function getAppBaseUrl(): string {
  return new URL(import.meta.env.BASE_URL || './', window.location.href).href;
}

class RpcWorker<TReq extends { id: number }, TRes extends { id: number; type: string }> {
  private worker: Worker;
  private pending = new Map<
    number,
    {
      resolve: (res: TRes) => void;
      reject: (err: Error) => void;
      onProgress?: (p: ProgressPayload) => void;
    }
  >();

  constructor(factory: () => Worker) {
    this.worker = factory();
    this.worker.onmessage = (event: MessageEvent<TRes>) => {
      const msg = event.data;
      if (msg.type === 'progress' && 'idRef' in msg && 'progress' in msg) {
        const entry = this.pending.get((msg as unknown as { idRef: number }).idRef);
        entry?.onProgress?.((msg as unknown as { progress: ProgressPayload }).progress);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.type === 'error' && 'message' in msg) {
        entry.reject(new Error(String((msg as unknown as { message: string }).message)));
      } else {
        entry.resolve(msg);
      }
    };
    this.worker.onerror = (err) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err.message || 'Worker crashed'));
      }
      this.pending.clear();
    };
  }

  call(
    request: TReq,
    transfer: Transferable[] = [],
    onProgress?: (p: ProgressPayload) => void,
  ): Promise<TRes> {
    return new Promise((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject, onProgress });
      this.worker.postMessage(request, transfer);
    });
  }

  terminate(): void {
    for (const [, entry] of this.pending) {
      entry.reject(new Error('Worker terminated'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

export function createPdfWorkerClient() {
  const rpc = new RpcWorker<PdfWorkerRequest, PdfWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/pdf.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    extractPage(pdfBytes: Uint8Array, pageNumber = 1, scale = 2.0) {
      const copy = pdfBytes.slice().buffer;
      return rpc.call(
        { id: makeId(), type: 'pdf:extract-page', pdfBytes: copy, pageNumber, scale },
        [copy],
      );
    },
    terminate: () => rpc.terminate(),
  };
}

export function createHeronWorkerClient() {
  const rpc = new RpcWorker<LayoutWorkerRequest, LayoutWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/heron.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    init(
      backend: 'webgpu' | 'wasm',
      onProgress?: (p: ProgressPayload) => void,
    ) {
      return rpc.call(
        { id: makeId(), type: 'layout:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
    },
    detect(
      rgba: Uint8ClampedArray,
      imageWidth: number,
      imageHeight: number,
      pageWidth: number,
      pageHeight: number,
    ) {
      const copy = rgba.slice().buffer;
      return rpc.call(
        {
          id: makeId(),
          type: 'layout:detect',
          rgba: copy,
          imageWidth,
          imageHeight,
          pageWidth,
          pageHeight,
        },
        [copy],
      );
    },
    terminate: () => rpc.terminate(),
  };
}

export function createSupertonicWorkerClient() {
  const rpc = new RpcWorker<TtsWorkerRequest, TtsWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/supertonic.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    init(
      backend: 'webgpu' | 'wasm',
      onProgress?: (p: ProgressPayload) => void,
    ) {
      return rpc.call(
        { id: makeId(), type: 'tts:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
    },
    synthesize(text: string, lang: string, voice = 'F1', numInferenceSteps = 5) {
      return rpc.call({
        id: makeId(),
        type: 'tts:synthesize',
        text,
        lang,
        voice,
        numInferenceSteps,
        speed: 1.0,
      });
    },
    terminate: () => rpc.terminate(),
  };
}

export function createDoclingEvalWorkerClient() {
  const rpc = new RpcWorker<DoclingEvalRequest, DoclingEvalResponse>(
    () =>
      new Worker(new URL('../core/workers/docling-eval.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    evaluate(
      pdfBytes: Uint8Array,
      filename: string,
      rgba: Uint8ClampedArray,
      imageWidth: number,
      imageHeight: number,
      scale: number,
      backend: 'webgpu' | 'wasm',
      onProgress?: (p: ProgressPayload) => void,
    ) {
      const pdfCopy = pdfBytes.slice().buffer;
      const rgbaCopy = rgba.slice().buffer;
      return rpc.call(
        {
          id: makeId(),
          type: 'docling:eval-digital',
          pdfBytes: pdfCopy,
          filename,
          rgba: rgbaCopy,
          imageWidth,
          imageHeight,
          scale,
          backend,
          appBaseUrl: getAppBaseUrl(),
        },
        [pdfCopy, rgbaCopy],
        onProgress,
      );
    },
    terminate: () => rpc.terminate(),
  };
}
