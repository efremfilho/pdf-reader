/**
 * Heron ONNX layout analyzer implementing the shared `LayoutAnalyzer` interface.
 * Keeps `src/core` completely decoupled from worker instantiation details.
 */

import type { LayoutAnalyzer, LayoutRegion, PageExtract } from '../types.ts';

export type HeronPageDetector = (
  rgba: Uint8ClampedArray,
  imageWidth: number,
  imageHeight: number,
  pageWidth: number,
  pageHeight: number,
) => Promise<LayoutRegion[]>;

export class HeronLayout implements LayoutAnalyzer {
  readonly id = 'heron' as const;
  private readonly detect: HeronPageDetector;

  constructor(detect: HeronPageDetector) {
    this.detect = detect;
  }

  async analyzePage(page: PageExtract): Promise<LayoutRegion[]> {
    if (!page.rgba) {
      throw new Error(`HeronLayout requires rendered RGBA pixels for page ${page.pageIndex + 1}`);
    }
    return this.detect(page.rgba, page.imageWidth, page.imageHeight, page.width, page.height);
  }
}
