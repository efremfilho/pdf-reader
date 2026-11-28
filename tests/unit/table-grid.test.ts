import { describe, expect, it } from 'vitest';
import { reconstructTableGrid } from '../../src/core/layout/table-grid.ts';
import type { PdfTextItem } from '../../src/core/types.ts';

function item(text: string, x0: number, y0: number, w = 40, h = 9): PdfTextItem {
  return {
    text,
    bbox: { x0, y0, x1: x0 + w, y1: y0 + h },
    fontName: 'Helvetica',
    fontSize: 9,
    isVertical: false,
    hasEOL: false,
  };
}

describe('reconstructTableGrid', () => {
  it('reconstructs a regular 3x3 table from text coordinates', () => {
    const items: PdfTextItem[] = [
      item('Stage', 310, 210, 30),
      item('Backend', 390, 210, 40),
      item('Latency', 465, 210, 40),
      item('Layout', 310, 230, 32),
      item('WebGPU', 390, 230, 42),
      item('140 ms', 465, 230, 35),
      item('TTS', 310, 250, 22),
      item('WebGPU', 390, 250, 42),
      item('320 ms', 465, 250, 35),
    ];
    expect(reconstructTableGrid(items)).toEqual([
      ['Stage', 'Backend', 'Latency'],
      ['Layout', 'WebGPU', '140 ms'],
      ['TTS', 'WebGPU', '320 ms'],
    ]);
  });

  it('returns undefined for single-column prose that is not a table', () => {
    const items: PdfTextItem[] = [
      item('This is a regular paragraph line one.', 50, 100, 220),
      item('And this is regular paragraph line two.', 50, 114, 225),
      item('Finally regular paragraph line three.', 50, 128, 210),
    ];
    expect(reconstructTableGrid(items)).toBeUndefined();
  });
});
