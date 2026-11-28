import { describe, expect, it } from 'vitest';
import {
  HERON_INPUT_SIZE,
  decodeHeronDetections,
  decodeHeronPostprocessed,
  heronLabelThreshold,
  preprocessHeronRgba,
  preprocessHeronRgbaUint8,
  resolveOverlappingRegions,
} from '../../src/core/heron-codec.ts';
import type { LayoutRegion } from '../../src/core/types.ts';

describe('heron-codec', () => {
  it('preprocesses RGBA pixels into NCHW [0, 1] without ImageNet normalization', () => {
    // 2x2 solid color (R=255, G=128, B=0, A=255)
    const rgba = new Uint8ClampedArray([
      255, 128, 0, 255,
      255, 128, 0, 255,
      255, 128, 0, 255,
      255, 128, 0, 255,
    ]);
    const tensor = preprocessHeronRgba(rgba, 2, 2, 4);
    const plane = 16;
    expect(tensor.length).toBe(3 * plane);
    expect(tensor[0]).toBeCloseTo(1.0, 5);
    expect(tensor[plane]).toBeCloseTo(128 / 255, 5);
    expect(tensor[2 * plane]).toBeCloseTo(0.0, 5);

    const uint8Tensor = preprocessHeronRgbaUint8(rgba, 2, 2, 4);
    expect(uint8Tensor[0]).toBe(255);
    expect(uint8Tensor[plane]).toBe(128);
    expect(uint8Tensor[2 * plane]).toBe(0);
  });

  it('produces [1, 3, 640, 640] length by default', () => {
    const rgba = new Uint8ClampedArray(10 * 10 * 4).fill(255);
    const tensor = preprocessHeronRgba(rgba, 10, 10);
    expect(tensor.length).toBe(3 * HERON_INPUT_SIZE * HERON_INPUT_SIZE);
  });

  it('decodes RT-DETRv2 logits/pred_boxes and applies per-label thresholds', () => {
    const numQueries = 3;
    const numClasses = 17;
    const logits = new Float32Array(numQueries * numClasses).fill(-10);
    const boxes = new Float32Array(numQueries * 4);

    // Query 0: title (class 10), logit=0.0 -> sigmoid=0.50 >= 0.45 (kept)
    logits[0 * numClasses + 10] = 0.0;
    boxes.set([0.5, 0.1, 0.8, 0.1], 0);

    // Query 1: text (class 9), logit=-0.1 -> sigmoid≈0.475 < 0.50 (filtered out by per-label threshold)
    logits[1 * numClasses + 9] = -0.1;
    boxes.set([0.5, 0.5, 0.4, 0.2], 4);

    // Query 2: table (class 8), logit=2.0 -> sigmoid≈0.88 >= 0.50 (kept)
    logits[2 * numClasses + 8] = 2.0;
    boxes.set([0.5, 0.7, 0.6, 0.2], 8);

    const regions = decodeHeronDetections(logits, boxes, numQueries, numClasses, 600, 800);
    expect(regions).toHaveLength(2);
    expect(regions[0]!.label).toBe('table');
    expect(regions[0]!.bbox.x0).toBeCloseTo(120, 2);
    expect(regions[0]!.bbox.x1).toBeCloseTo(480, 2);
    expect(regions[1]!.label).toBe('title');
    expect(heronLabelThreshold('title')).toBe(0.45);
    expect(heronLabelThreshold('text')).toBe(0.5);
  });

  it('suppresses heavily overlapping lower-score boxes while keeping distinct regions', () => {
    const regions: LayoutRegion[] = [
      { label: 'text', score: 0.92, bbox: { x0: 50, y0: 100, x1: 300, y1: 200 } },
      { label: 'text', score: 0.65, bbox: { x0: 52, y0: 102, x1: 298, y1: 198 } },
      { label: 'section_header', score: 0.85, bbox: { x0: 50, y0: 60, x1: 240, y1: 85 } },
    ];
    const resolved = resolveOverlappingRegions(regions);
    expect(resolved).toHaveLength(2);
    expect(resolved.map((r) => r.label)).toEqual(['text', 'section_header']);
  });

  it('decodes post-processed ONNX outputs (labels, boxes, scores) scaled from 640x640', () => {
    const labels = BigInt64Array.from([10n, 8n, 9n]); // title, table, text
    const boxes = new Float32Array([
      64, 32, 576, 96,
      320, 320, 608, 480,
      64, 128, 300, 200,
    ]);
    const scores = new Float32Array([0.48, 0.85, 0.48]); // title>=0.45 kept, table>=0.5 kept, text<0.5 filtered
    const regions = decodeHeronPostprocessed(labels, boxes, scores, 640, 600, 800);
    expect(regions).toHaveLength(2);
    expect(regions[0]!.label).toBe('table');
    expect(regions[0]!.bbox.x0).toBeCloseTo(300, 2);
    expect(regions[1]!.label).toBe('title');
    expect(regions[1]!.bbox.y0).toBeCloseTo(40, 2);
  });
});
