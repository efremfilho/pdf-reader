/**
 * Level 3 fallback `VisualSummarizer`: no model, zero download.
 * Signals that no AI summary is generated so the reader reads the caption only.
 */

import type {
  VisualSummarizeInput,
  VisualSummarizeResult,
  VisualSummarizer,
} from './types.ts';

export class CaptionOnlyVisualSummarizer implements VisualSummarizer {
  readonly id = 'caption-only' as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async summarize(_input: VisualSummarizeInput): Promise<VisualSummarizeResult> {
    return {
      summary: '',
      source: 'caption-only',
      isAiGenerated: false,
      elapsedMs: 0,
    };
  }

  dispose(): void {
    // nothing to release
  }
}
