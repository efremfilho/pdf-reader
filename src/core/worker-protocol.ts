/**
 * Single typed message protocol shared between the UI thread and all Web Workers.
 * Designed so the same workers can be hosted directly by the web page today or
 * inside a Chrome Extension Offscreen Document / Side Panel later.
 */

import type { ExecutionBackend, LayoutRegion, PdfTextItem } from './types.ts';

export interface ProgressPayload {
  stage: string;
  loadedBytes?: number;
  totalBytes?: number;
  percent?: number;
  detail?: string;
}

/* ---------- PDF Worker Protocol ---------- */

export type PdfWorkerRequest =
  | {
      id: number;
      type: 'pdf:extract-page';
      pdfBytes: ArrayBuffer;
      pageNumber: number;
      scale: number;
    };

export type PdfWorkerResponse =
  | {
      id: number;
      type: 'pdf:page-extracted';
      pageCount: number;
      pageIndex: number;
      width: number;
      height: number;
      textItems: PdfTextItem[];
      imageWidth: number;
      imageHeight: number;
      rgba: ArrayBuffer;
      elapsedMs: number;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/* ---------- Layout (Heron) Worker Protocol ---------- */

export type LayoutWorkerRequest =
  | {
      id: number;
      type: 'layout:init';
      backend: ExecutionBackend;
      appBaseUrl: string;
      modelBaseUrl?: string;
    }
  | {
      id: number;
      type: 'layout:detect';
      rgba: ArrayBuffer;
      imageWidth: number;
      imageHeight: number;
      pageWidth: number;
      pageHeight: number;
    };

export type LayoutWorkerResponse =
  | {
      id: number;
      type: 'progress';
      idRef: number;
      progress: ProgressPayload;
    }
  | {
      id: number;
      type: 'layout:ready';
      requestedBackend: ExecutionBackend;
      actualBackend: ExecutionBackend;
      precision: 'fp32' | 'int8';
      modelUrl: string;
      downloadBytes: number;
      downloadMs: number;
      sessionInitMs: number;
      fromCache: boolean;
      gpuInfo?: string;
    }
  | {
      id: number;
      type: 'layout:regions';
      regions: LayoutRegion[];
      preprocessMs: number;
      inferenceMs: number;
      decodeMs: number;
      totalMs: number;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/* ---------- TTS (Supertonic 3) Worker Protocol ---------- */

export type TtsWorkerRequest =
  | {
      id: number;
      type: 'tts:init';
      backend: ExecutionBackend;
      appBaseUrl: string;
      modelBaseUrl?: string;
    }
  | {
      id: number;
      type: 'tts:synthesize';
      text: string;
      lang: string;
      voice: string;
      numInferenceSteps?: number;
      speed?: number;
    };

export type TtsWorkerResponse =
  | {
      id: number;
      type: 'progress';
      idRef: number;
      progress: ProgressPayload;
    }
  | {
      id: number;
      type: 'tts:ready';
      requestedBackend: ExecutionBackend;
      actualBackend: ExecutionBackend;
      dtypeDescription: string;
      downloadBytes: number;
      loadMs: number;
    }
  | {
      id: number;
      type: 'tts:audio';
      pcm: ArrayBuffer;
      sampleRate: number;
      audioDurationSec: number;
      synthMs: number;
      rtf: number;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/* ---------- Docling.rs WASM Evaluation Worker Protocol (Stage 0) ---------- */

export type DoclingEvalRequest = {
  id: number;
  type: 'docling:eval-digital';
  pdfBytes: ArrayBuffer;
  filename: string;
  rgba: ArrayBuffer;
  imageWidth: number;
  imageHeight: number;
  scale: number;
  backend: ExecutionBackend;
  appBaseUrl: string;
};

export type DoclingEvalResponse =
  | {
      id: number;
      type: 'progress';
      idRef: number;
      progress: ProgressPayload;
    }
  | {
      id: number;
      type: 'docling:result';
      textLayerMarkdown: string;
      textLayerMs: number;
      digitalMarkdown: string;
      digitalJson: string;
      digitalMs: number;
      pageCount: number;
      exports: string[];
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };
