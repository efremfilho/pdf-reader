/**
 * Single typed message protocol shared between the UI thread and all Web Workers.
 * Designed so the same workers can be hosted directly by the web page today or
 * inside a Chrome Extension Offscreen Document / Side Panel later.
 */

import type { BBox, ExecutionBackend, LayoutRegion, PdfTextItem } from './types.ts';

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
      type: 'pdf:open';
      pdfBytes: ArrayBuffer;
    }
  | {
      id: number;
      type: 'pdf:extract-page';
      pageNumber: number;
      scale: number;
      includePng?: boolean;
      includeRgba?: boolean;
      ocrAssetUrl?: string;
    }
  | {
      id: number;
      type: 'pdf:crop-regions';
      pageNumber: number;
      scale: number;
      boxes: Array<{ key: string; bbox: BBox }>;
    }
  | {
      id: number;
      type: 'pdf:close';
    };

export type PdfWorkerResponse =
  | { id: number; idRef: number; type: 'progress'; progress: ProgressPayload }
  | {
      id: number;
      type: 'pdf:opened';
      pageCount: number;
    }
  | {
      id: number;
      type: 'pdf:page-extracted';
      pageCount: number;
      pageIndex: number;
      width: number;
      height: number;
      textItems: PdfTextItem[];
      ocrStatus?: 'recognized' | 'failed';
      imageWidth: number;
      imageHeight: number;
      rgba?: ArrayBuffer;
      pagePng?: ArrayBuffer;
      elapsedMs: number;
    }
  | {
      id: number;
      type: 'pdf:crops-ready';
      crops: Array<{ key: string; png: ArrayBuffer }>;
    }
  | {
      id: number;
      type: 'pdf:closed';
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

/* ---------- TTS (Rápido) Worker Protocol ---------- */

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
    }
  | {
      id: number;
      type: 'tts:cancel-pending';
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
      wordTimings?: Array<{ word: string; startSec: number; endSec: number }>;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/* ---------- Streaming Audio Export Worker Protocol ---------- */

export type AudioExportWorkerRequest =
  | {
      id: number;
      type: 'export:start';
      sampleRate: number;
      appBaseUrl: string;
      preferMp3?: boolean;
      bitrate?: number;
    }
  | {
      id: number;
      type: 'export:push-chunk';
      /** Mono Int16 PCM buffer (transferred). */
      pcmInt16: ArrayBuffer;
      /** Silence pause appended after this chunk in milliseconds. */
      pauseAfterMs: number;
    }
  | {
      id: number;
      type: 'export:finish';
    }
  | {
      id: number;
      type: 'export:cancel';
    };

export type AudioExportWorkerResponse =
  | {
      id: number;
      type: 'export:started';
      format: 'mp3' | 'wav';
      fallbackReason?: string;
    }
  | {
      id: number;
      type: 'export:chunk-ack';
      totalDurationSec: number;
    }
  | {
      id: number;
      type: 'export:done';
      format: 'mp3' | 'wav';
      mimeType: 'audio/mpeg' | 'audio/wav';
      audioBuffer: ArrayBuffer;
      durationSec: number;
      fallbackReason?: string;
    }
  | {
      id: number;
      type: 'export:cancelled';
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

/* ---------- Visual Summarizer VLM Worker Protocol ---------- */

export type VlmWorkerRequest =
  | {
      id: number;
      type: 'vlm:init';
      backend: ExecutionBackend;
      appBaseUrl: string;
      modelBaseUrl?: string;
    }
  | {
      id: number;
      type: 'vlm:summarize';
      prompt: string;
      /** Cropped PNG image bytes of the table/figure (transferred). */
      imagePng?: ArrayBuffer;
    };

export type VlmWorkerResponse =
  | {
      id: number;
      type: 'progress';
      idRef: number;
      progress: ProgressPayload;
    }
  | {
      id: number;
      type: 'vlm:ready';
      requestedBackend: ExecutionBackend;
      actualBackend: ExecutionBackend;
      dtypeDescription: string;
      downloadBytes: number;
      loadMs: number;
    }
  | {
      id: number;
      type: 'vlm:summary';
      summary: string;
      elapsedMs: number;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };
