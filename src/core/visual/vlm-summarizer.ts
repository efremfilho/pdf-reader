/**
 * Level 2 `VisualSummarizer`: opt-in local VLM (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`)
 * via Transformers.js v4 running inside an isolated Web Worker.
 * Never downloads weights unless explicitly enabled by the user.
 */

import type { ExecutionBackend } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import { buildVisualSummaryPrompt, cleanSpokenSummary } from './prompts.ts';
import type {
  VisualSummarizeInput,
  VisualSummarizeResult,
  VisualSummarizer,
} from './types.ts';

export interface VlmWorkerAdapter {
  init(
    backend: ExecutionBackend,
    onProgress?: (p: ProgressPayload) => void,
  ): Promise<{ actualBackend: ExecutionBackend; dtypeDescription: string; downloadBytes: number; loadMs: number }>;
  summarize(
    prompt: string,
    imagePng?: Uint8Array,
  ): Promise<{ summary: string; elapsedMs: number }>;
  terminate(): void;
}

export class VlmVisualSummarizer implements VisualSummarizer {
  readonly id = 'vlm-qwen35' as const;
  private readonly adapterFactory: () => VlmWorkerAdapter;
  private backend: ExecutionBackend;
  private adapter: VlmWorkerAdapter | null = null;
  private enabled = false;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;

  constructor(adapterFactory: () => VlmWorkerAdapter, backend: ExecutionBackend) {
    this.adapterFactory = adapterFactory;
    this.backend = backend;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.dispose();
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setBackend(backend: ExecutionBackend): void {
    if (backend !== this.backend) {
      this.backend = backend;
      this.dispose();
    }
  }

  async isAvailable(_lang: 'pt' | 'en'): Promise<boolean> {
    return this.enabled;
  }

  async load(onProgress?: (progress: ProgressPayload) => void): Promise<void> {
    if (!this.enabled) {
      throw new Error('Local VLM summarizer is not enabled by the user.');
    }
    if (this.loaded) return;
    if (!this.loadPromise) {
      if (!this.adapter) {
        this.adapter = this.adapterFactory();
      }
      this.loadPromise = this.adapter
        .init(this.backend, onProgress)
        .then(() => {
          this.loaded = true;
        })
        .catch((err) => {
          this.loadPromise = null;
          throw err;
        });
    }
    return this.loadPromise;
  }

  async summarize(
    input: VisualSummarizeInput,
    signal?: AbortSignal,
  ): Promise<VisualSummarizeResult> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!this.loaded) {
      await this.load();
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!this.adapter) throw new Error('VLM worker adapter unavailable');

    const prompt = buildVisualSummaryPrompt(input);
    const res = await this.adapter.summarize(prompt, input.imagePng);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const cleaned = cleanSpokenSummary(res.summary);
    return {
      summary: cleaned,
      source: 'vlm-qwen35',
      isAiGenerated: cleaned.length > 0,
      elapsedMs: res.elapsedMs,
    };
  }

  dispose(): void {
    this.loaded = false;
    this.loadPromise = null;
    this.adapter?.terminate();
    this.adapter = null;
  }
}
