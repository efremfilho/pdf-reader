/**
 * DOM-free types for the 3-tier `VisualSummarizer` architecture:
 * 1. Chrome Prompt API (`LanguageModel` with image input, main thread, zero download)
 * 2. Local VLM via Transformers.js (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`, opt-in)
 * 3. Caption-only fallback (no model)
 */

import type { ProgressPayload } from '../worker-protocol.ts';

export type VisualSummarizerId = 'chrome-prompt-api' | 'vlm-qwen35' | 'caption-only';

export interface VisualSummarizeInput {
  blockId: string;
  kind: 'table' | 'figure';
  lang: 'pt' | 'en';
  imagePng?: Uint8Array;
  caption?: string;
  /** Reconstructed table rows from PDF text layer to prevent number hallucination. */
  tableRows?: string[][];
  /** Raw extracted text inside the table bounding box when grid reconstruction was irregular. */
  rawTableText?: string;
  /** Embedded PDF vector labels extracted inside a figure/chart bounding box. */
  figureText?: string;
}

export interface VisualSummarizeResult {
  summary: string;
  source: VisualSummarizerId;
  /** True only when produced by an AI model (must be marked "AI Summary" / "Resumo por IA"). */
  isAiGenerated: boolean;
  elapsedMs: number;
}

export interface VisualSummarizer {
  readonly id: VisualSummarizerId;
  isAvailable(lang: 'pt' | 'en'): Promise<boolean>;
  load?(onProgress?: (progress: ProgressPayload) => void): Promise<void>;
  summarize(input: VisualSummarizeInput, signal?: AbortSignal): Promise<VisualSummarizeResult>;
  dispose(): void;
}
