/**
 * Typed RPC client wrappers around the isolated core Web Workers.
 * All worker traffic flows through `src/core/worker-protocol.ts`.
 */

import type { PdfExtractionAdapter } from '../core/document-pipeline.ts';
import type { AudioEncoderAdapter } from '../core/export/audio-exporter.ts';
import type { KokoroWorkerAdapter } from '../core/tts/kokoro-engine.ts';
import type { RapidoWorkerAdapter } from '../core/tts/rapido-engine.ts';
import type { SupertonicWorkerAdapter } from '../core/tts/supertonic-engine.ts';
import type { BBox, PageExtract } from '../core/types.ts';
import type { VlmWorkerAdapter } from '../core/visual/vlm-summarizer.ts';
import type {
  AudioExportWorkerRequest,
  AudioExportWorkerResponse,
  LayoutWorkerRequest,
  LayoutWorkerResponse,
  PdfWorkerRequest,
  PdfWorkerResponse,
  ProgressPayload,
  TtsWorkerRequest,
  TtsWorkerResponse,
  VlmWorkerRequest,
  VlmWorkerResponse,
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
  private fatalError: Error | null = null;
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
      const fatal = new Error(err.message || 'Worker failed to start');
      this.fatalError = fatal;
      for (const [, entry] of this.pending) {
        entry.reject(fatal);
      }
      this.pending.clear();
    };
    this.worker.onmessageerror = () => {
      const msgErr = new Error('Worker message deserialization failed');
      for (const [, entry] of this.pending) {
        entry.reject(msgErr);
      }
      this.pending.clear();
    };
  }

  call(
    request: TReq,
    transfer: Transferable[] = [],
    onProgress?: (p: ProgressPayload) => void,
  ): Promise<TRes> {
    if (this.fatalError) {
      return Promise.reject(this.fatalError);
    }
    return new Promise((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject, onProgress });
      try {
        this.worker.postMessage(request, transfer);
      } catch (err) {
        this.pending.delete(request.id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  fireAndForget(request: TReq): void {
    if (this.fatalError) return;
    try {
      this.worker.postMessage(request);
    } catch {
      // ignore if worker is already terminating
    }
  }

  terminate(): void {
    const err = new Error('Worker terminated');
    this.fatalError = err;
    for (const [, entry] of this.pending) {
      entry.reject(err);
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

export function createPdfWorkerClient(): PdfExtractionAdapter & { terminate(): void } {
  const rpc = new RpcWorker<PdfWorkerRequest, PdfWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/pdf.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );

  return {
    async open(bytes: Uint8Array): Promise<number> {
      const copy = bytes.slice().buffer;
      const res = await rpc.call({ id: makeId(), type: 'pdf:open', pdfBytes: copy }, [copy]);
      if (res.type !== 'pdf:opened') throw new Error('Unexpected response to pdf:open');
      return res.pageCount;
    },

    async extractPage(pageNumber = 1, scale = 2.0, includePng = true): Promise<PageExtract> {
      const res = await rpc.call({
        id: makeId(),
        type: 'pdf:extract-page',
        pageNumber,
        scale,
        includePng,
      });
      if (res.type !== 'pdf:page-extracted') {
        throw new Error('Unexpected response to pdf:extract-page');
      }
      return {
        pageIndex: res.pageIndex,
        width: res.width,
        height: res.height,
        textItems: res.textItems,
        renderScale: scale,
        imageWidth: res.imageWidth,
        imageHeight: res.imageHeight,
        rgba: new Uint8ClampedArray(res.rgba),
        pagePng: res.pagePng ? new Uint8Array(res.pagePng) : undefined,
      };
    },

    async cropRegions(
      pageNumber: number,
      scale: number,
      boxes: Array<{ key: string; bbox: BBox }>,
    ): Promise<Map<string, Uint8Array>> {
      const res = await rpc.call({
        id: makeId(),
        type: 'pdf:crop-regions',
        pageNumber,
        scale,
        boxes,
      });
      if (res.type !== 'pdf:crops-ready') {
        throw new Error('Unexpected response to pdf:crop-regions');
      }
      const map = new Map<string, Uint8Array>();
      for (const c of res.crops) {
        map.set(c.key, new Uint8Array(c.png));
      }
      return map;
    },

    async close(): Promise<void> {
      try {
        await rpc.call({ id: makeId(), type: 'pdf:close' });
      } catch {
        // ignore if worker already terminated
      }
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

export function createSupertonicWorkerClient(): SupertonicWorkerAdapter {
  const rpc = new RpcWorker<TtsWorkerRequest, TtsWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/supertonic.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    async init(backend: 'webgpu' | 'wasm', onProgress?: (p: ProgressPayload) => void) {
      const res = await rpc.call(
        { id: makeId(), type: 'tts:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
      if (res.type !== 'tts:ready') {
        throw new Error('Unexpected response to tts:init');
      }
      return {
        actualBackend: res.actualBackend,
        dtypeDescription: res.dtypeDescription,
        downloadBytes: res.downloadBytes,
        loadMs: res.loadMs,
      };
    },
    async synthesize(text: string, lang: string, voice = 'F1', numInferenceSteps = 5) {
      const res = await rpc.call({
        id: makeId(),
        type: 'tts:synthesize',
        text,
        lang,
        voice,
        numInferenceSteps,
        speed: 1.0,
      });
      if (res.type !== 'tts:audio') {
        throw new Error('Unexpected response to tts:synthesize');
      }
      return {
        pcm: new Float32Array(res.pcm),
        sampleRate: res.sampleRate,
        audioDurationSec: res.audioDurationSec,
        synthMs: res.synthMs,
        rtf: res.rtf,
        wordTimings: res.wordTimings,
      };
    },
    cancelPending: () => rpc.fireAndForget({ id: makeId(), type: 'tts:cancel-pending' }),
    terminate: () => rpc.terminate(),
  };
}

export function createKokoroWorkerClient(): KokoroWorkerAdapter {
  const rpc = new RpcWorker<TtsWorkerRequest, TtsWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/kokoro.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    async init(backend: 'webgpu' | 'wasm', onProgress?: (p: ProgressPayload) => void) {
      const res = await rpc.call(
        { id: makeId(), type: 'tts:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
      if (res.type !== 'tts:ready') {
        throw new Error('Unexpected response to Kokoro tts:init');
      }
      return {
        actualBackend: res.actualBackend,
        dtypeDescription: res.dtypeDescription,
        downloadBytes: res.downloadBytes,
        loadMs: res.loadMs,
      };
    },
    async synthesize(text: string, lang: string, voice = 'af_heart') {
      const res = await rpc.call({
        id: makeId(),
        type: 'tts:synthesize',
        text,
        lang,
        voice,
        speed: 1.0,
      });
      if (res.type !== 'tts:audio') {
        throw new Error('Unexpected response to Kokoro tts:synthesize');
      }
      return {
        pcm: new Float32Array(res.pcm),
        sampleRate: res.sampleRate,
        audioDurationSec: res.audioDurationSec,
        synthMs: res.synthMs,
        rtf: res.rtf,
        wordTimings: res.wordTimings,
      };
    },
    cancelPending: () => rpc.fireAndForget({ id: makeId(), type: 'tts:cancel-pending' }),
    terminate: () => rpc.terminate(),
  };
}

export function createRapidoWorkerClient(): RapidoWorkerAdapter {
  const rpc = new RpcWorker<TtsWorkerRequest, TtsWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/rapido.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );
  return {
    async init(backend: 'webgpu' | 'wasm', onProgress?: (p: ProgressPayload) => void) {
      const res = await rpc.call(
        { id: makeId(), type: 'tts:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
      if (res.type !== 'tts:ready') {
        throw new Error('Unexpected response to Rápido tts:init');
      }
      return {
        actualBackend: res.actualBackend,
        dtypeDescription: res.dtypeDescription,
        downloadBytes: res.downloadBytes,
        loadMs: res.loadMs,
      };
    },
    async synthesize(text: string, lang: string, voice = '0', numInferenceSteps = 4) {
      const res = await rpc.call({
        id: makeId(),
        type: 'tts:synthesize',
        text,
        lang,
        voice,
        numInferenceSteps,
        speed: 1.0,
      });
      if (res.type !== 'tts:audio') {
        throw new Error('Unexpected response to Rápido tts:synthesize');
      }
      return {
        pcm: new Float32Array(res.pcm),
        sampleRate: res.sampleRate,
        audioDurationSec: res.audioDurationSec,
        synthMs: res.synthMs,
        rtf: res.rtf,
        wordTimings: res.wordTimings,
      };
    },
    cancelPending: () => rpc.fireAndForget({ id: makeId(), type: 'tts:cancel-pending' }),
    terminate: () => rpc.terminate(),
  };
}

export function createAudioExportWorkerClient(): AudioEncoderAdapter {
  const rpc = new RpcWorker<AudioExportWorkerRequest, AudioExportWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/audio-export.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );

  return {
    async start(sampleRate: number, preferMp3 = true) {
      const res = await rpc.call({
        id: makeId(),
        type: 'export:start',
        sampleRate,
        appBaseUrl: getAppBaseUrl(),
        preferMp3,
      });
      if (res.type !== 'export:started') {
        throw new Error('Unexpected response to export:start');
      }
      return { format: res.format, fallbackReason: res.fallbackReason };
    },

    async pushChunk(pcmInt16: Int16Array, pauseAfterMs: number) {
      // Ensure we transfer a tightly sized buffer matching the Int16Array view.
      const copy = new Int16Array(pcmInt16).buffer;
      const res = await rpc.call(
        { id: makeId(), type: 'export:push-chunk', pcmInt16: copy, pauseAfterMs },
        [copy],
      );
      if (res.type !== 'export:chunk-ack') {
        throw new Error('Unexpected response to export:push-chunk');
      }
      return { totalDurationSec: res.totalDurationSec };
    },

    async finish() {
      const res = await rpc.call({ id: makeId(), type: 'export:finish' });
      if (res.type !== 'export:done') {
        throw new Error('Unexpected response to export:finish');
      }
      return {
        format: res.format,
        mimeType: res.mimeType,
        audioBuffer: res.audioBuffer,
        durationSec: res.durationSec,
        fallbackReason: res.fallbackReason,
      };
    },

    async cancel() {
      try {
        await rpc.call({ id: makeId(), type: 'export:cancel' });
      } catch {
        // ignore if already terminated
      }
    },

    terminate: () => rpc.terminate(),
  };
}

export function createVlmWorkerClient(): VlmWorkerAdapter {
  const rpc = new RpcWorker<VlmWorkerRequest, VlmWorkerResponse>(
    () =>
      new Worker(new URL('../core/workers/vlm.worker.ts', import.meta.url), {
        type: 'module',
      }),
  );

  return {
    async init(backend: 'webgpu' | 'wasm', onProgress?: (p: ProgressPayload) => void) {
      const res = await rpc.call(
        { id: makeId(), type: 'vlm:init', backend, appBaseUrl: getAppBaseUrl() },
        [],
        onProgress,
      );
      if (res.type !== 'vlm:ready') {
        throw new Error('Unexpected response to vlm:init');
      }
      return {
        actualBackend: res.actualBackend,
        dtypeDescription: res.dtypeDescription,
        downloadBytes: res.downloadBytes,
        loadMs: res.loadMs,
      };
    },

    async summarize(prompt: string, imagePng?: Uint8Array) {
      const transfer: Transferable[] = [];
      let imgBuf: ArrayBuffer | undefined;
      if (imagePng && imagePng.byteLength > 0) {
        imgBuf = imagePng.slice().buffer;
        transfer.push(imgBuf);
      }
      const res = await rpc.call(
        { id: makeId(), type: 'vlm:summarize', prompt, imagePng: imgBuf },
        transfer,
      );
      if (res.type !== 'vlm:summary') {
        throw new Error('Unexpected response to vlm:summarize');
      }
      return { summary: res.summary, elapsedMs: res.elapsedMs };
    },

    terminate: () => rpc.terminate(),
  };
}
