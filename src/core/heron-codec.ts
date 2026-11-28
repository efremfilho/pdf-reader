/**
 * Pure TypeScript preprocessing and postprocessing for Docling Heron
 * (`docling-project/docling-layout-heron-onnx`, RT-DETRv2, 17 classes).
 *
 * Mirrors `docling-ibm-models` / `docling-project/docling.rs`:
 * - Input: `[1, 3, 640, 640]` float32 NCHW, stretched bilinearly with NO
 *   letterboxing and NO ImageNet mean/std normalization (RGB / 255.0 only).
 * - Output: `logits` `[1, Q, 17]` and `pred_boxes` `[1, Q, 4]` (cx, cy, w, h in [0, 1]).
 * - Decoding: sigmoid over all (query, class) pairs, top-Q kept, per-label
 *   confidence thresholds, and overlap/containment resolution.
 */

import { HERON_LABELS, type BBox, type LayoutLabel, type LayoutRegion } from './types.ts';

export const HERON_INPUT_SIZE = 640;
export const HERON_BASE_THRESHOLD = 0.3;

/**
 * Per-label confidence thresholds ported from Docling's `LayoutPostprocessor`.
 */
export function heronLabelThreshold(label: LayoutLabel): number {
  switch (label) {
    case 'section_header':
    case 'title':
    case 'code':
    case 'checkbox_selected':
    case 'checkbox_unselected':
    case 'form':
    case 'key_value_region':
    case 'document_index':
      return 0.45;
    default:
      return 0.5;
  }
}

/**
 * Bilinearly resizes an RGBA image buffer to `640×640` and packs it into
 * NCHW float32 RGB normalized to `[0, 1]` (`[1, 3, 640, 640]`).
 */
export function preprocessHeronRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  srcWidth: number,
  srcHeight: number,
  targetSize = HERON_INPUT_SIZE,
): Float32Array {
  const plane = targetSize * targetSize;
  const out = new Float32Array(3 * plane);
  const scaleX = srcWidth / targetSize;
  const scaleY = srcHeight / targetSize;

  for (let dy = 0; dy < targetSize; dy++) {
    const sy = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(srcHeight - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    const wy0 = 1 - fy;

    const row0 = y0 * srcWidth;
    const row1 = y1 * srcWidth;
    const dstRow = dy * targetSize;

    for (let dx = 0; dx < targetSize; dx++) {
      const sx = (dx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(srcWidth - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const wx0 = 1 - fx;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const r =
        (rgba[i00]! * w00 + rgba[i10]! * w10 + rgba[i01]! * w01 + rgba[i11]! * w11) / 255;
      const g =
        (rgba[i00 + 1]! * w00 +
          rgba[i10 + 1]! * w10 +
          rgba[i01 + 1]! * w01 +
          rgba[i11 + 1]! * w11) /
        255;
      const b =
        (rgba[i00 + 2]! * w00 +
          rgba[i10 + 2]! * w10 +
          rgba[i01 + 2]! * w01 +
          rgba[i11 + 2]! * w11) /
        255;

      const dstIdx = dstRow + dx;
      out[dstIdx] = r;
      out[plane + dstIdx] = g;
      out[2 * plane + dstIdx] = b;
    }
  }

  return out;
}

/**
 * Bilinearly resizes an RGBA image buffer to `640×640` and packs it into
 * NCHW uint8 RGB `[0, 255]` (`[1, 3, 640, 640]`) for official
 * `docling-project/docling-layout-heron-onnx` graphs that embed `/ 255` inside ONNX.
 */
export function preprocessHeronRgbaUint8(
  rgba: Uint8ClampedArray | Uint8Array,
  srcWidth: number,
  srcHeight: number,
  targetSize = HERON_INPUT_SIZE,
): Uint8Array {
  const plane = targetSize * targetSize;
  const out = new Uint8Array(3 * plane);
  const scaleX = srcWidth / targetSize;
  const scaleY = srcHeight / targetSize;

  for (let dy = 0; dy < targetSize; dy++) {
    const sy = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(srcHeight - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    const wy0 = 1 - fy;

    const row0 = y0 * srcWidth;
    const row1 = y1 * srcWidth;
    const dstRow = dy * targetSize;

    for (let dx = 0; dx < targetSize; dx++) {
      const sx = (dx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(srcWidth - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const wx0 = 1 - fx;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const r = Math.round(rgba[i00]! * w00 + rgba[i10]! * w10 + rgba[i01]! * w01 + rgba[i11]! * w11);
      const g = Math.round(
        rgba[i00 + 1]! * w00 + rgba[i10 + 1]! * w10 + rgba[i01 + 1]! * w01 + rgba[i11 + 1]! * w11,
      );
      const b = Math.round(
        rgba[i00 + 2]! * w00 + rgba[i10 + 2]! * w10 + rgba[i01 + 2]! * w01 + rgba[i11 + 2]! * w11,
      );

      const dstIdx = dstRow + dx;
      out[dstIdx] = r;
      out[plane + dstIdx] = g;
      out[2 * plane + dstIdx] = b;
    }
  }

  return out;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function bboxArea(b: BBox): number {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

export function bboxIntersectionArea(a: BBox, b: BBox): number {
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

export function bboxIoU(a: BBox, b: BBox): number {
  const inter = bboxIntersectionArea(a, b);
  if (inter <= 0) return 0;
  const union = bboxArea(a) + bboxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Decodes RT-DETRv2 logits and normalized `[cx, cy, w, h]` boxes into filtered,
 * overlap-resolved `LayoutRegion`s in top-left PDF point coordinates.
 */
export function decodeHeronDetections(
  logits: Float32Array,
  predBoxes: Float32Array,
  numQueries: number,
  numClasses: number,
  pageWidth: number,
  pageHeight: number,
  applyLabelThresholds = true,
): LayoutRegion[] {
  const total = numQueries * numClasses;
  const candidates: Array<{ score: number; idx: number }> = [];

  for (let idx = 0; idx < total; idx++) {
    const score = sigmoid(logits[idx]!);
    if (score > HERON_BASE_THRESHOLD) {
      candidates.push({ score, idx });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length > numQueries) {
    candidates.length = numQueries;
  }

  const raw: LayoutRegion[] = [];
  for (const { score, idx } of candidates) {
    const classId = idx % numClasses;
    const queryIdx = Math.floor(idx / numClasses);
    const label: LayoutLabel = HERON_LABELS[classId] ?? 'text';
    if (applyLabelThresholds && score < heronLabelThreshold(label)) {
      continue;
    }

    const cx = predBoxes[queryIdx * 4]!;
    const cy = predBoxes[queryIdx * 4 + 1]!;
    const w = predBoxes[queryIdx * 4 + 2]!;
    const h = predBoxes[queryIdx * 4 + 3]!;

    const x0 = Math.max(0, Math.min(pageWidth, (cx - w / 2) * pageWidth));
    const y0 = Math.max(0, Math.min(pageHeight, (cy - h / 2) * pageHeight));
    const x1 = Math.max(0, Math.min(pageWidth, (cx + w / 2) * pageWidth));
    const y1 = Math.max(0, Math.min(pageHeight, (cy + h / 2) * pageHeight));

    if (x1 - x0 < 1 || y1 - y0 < 1) continue;
    raw.push({ label, score, bbox: { x0, y0, x1, y1 } });
  }

  return resolveOverlappingRegions(raw);
}

/**
 * Decodes RT-DETRv2 ONNX exports that embed post-processing inside the graph
 * (`docling-project/docling-layout-heron-onnx`), returning `labels`, `boxes`,
 * and `scores` for a given `orig_target_sizes` reference square (e.g. 640×640).
 */
export function decodeHeronPostprocessed(
  labels: ArrayLike<number | bigint>,
  boxes: Float32Array,
  scores: Float32Array,
  targetSize: number,
  pageWidth: number,
  pageHeight: number,
  applyLabelThresholds = true,
): LayoutRegion[] {
  const count = Math.min(labels.length, scores.length, Math.floor(boxes.length / 4));
  const raw: LayoutRegion[] = [];
  const scaleX = pageWidth / targetSize;
  const scaleY = pageHeight / targetSize;

  for (let i = 0; i < count; i++) {
    const score = scores[i]!;
    if (score <= HERON_BASE_THRESHOLD) continue;
    const classId = Number(labels[i]!);
    const label: LayoutLabel = HERON_LABELS[classId] ?? 'text';
    if (applyLabelThresholds && score < heronLabelThreshold(label)) continue;

    const x0 = Math.max(0, Math.min(pageWidth, boxes[i * 4]! * scaleX));
    const y0 = Math.max(0, Math.min(pageHeight, boxes[i * 4 + 1]! * scaleY));
    const x1 = Math.max(0, Math.min(pageWidth, boxes[i * 4 + 2]! * scaleX));
    const y1 = Math.max(0, Math.min(pageHeight, boxes[i * 4 + 3]! * scaleY));

    if (x1 - x0 < 1 || y1 - y0 < 1) continue;
    raw.push({ label, score, bbox: { x0, y0, x1, y1 } });
  }

  return resolveOverlappingRegions(raw);
}

/**
 * Resolves heavily overlapping detections (Docling-style NMS + containment).
 * Keeps higher-confidence boxes when two regions have IoU >= 0.6 or when a
 * lower-confidence region is >= 85% contained inside a higher-confidence one
 * (while preserving captions/text outside tables/pictures only when distinct).
 */
export function resolveOverlappingRegions(regions: LayoutRegion[]): LayoutRegion[] {
  const sorted = [...regions].sort((a, b) => b.score - a.score);
  const kept: LayoutRegion[] = [];

  for (const candidate of sorted) {
    const candArea = bboxArea(candidate.bbox);
    let suppressed = false;

    for (const existing of kept) {
      const iou = bboxIoU(candidate.bbox, existing.bbox);
      if (iou >= 0.6) {
        suppressed = true;
        break;
      }

      const inter = bboxIntersectionArea(candidate.bbox, existing.bbox);
      const containedRatio = candArea > 0 ? inter / candArea : 0;
      const sameCategory = candidate.label === existing.label;
      const bothStructuralText =
        (candidate.label === 'text' ||
          candidate.label === 'list_item' ||
          candidate.label === 'section_header' ||
          candidate.label === 'title' ||
          candidate.label === 'footnote') &&
        (existing.label === 'text' ||
          existing.label === 'list_item' ||
          existing.label === 'section_header' ||
          existing.label === 'title' ||
          existing.label === 'footnote' ||
          existing.label === 'table' ||
          existing.label === 'picture');

      if (containedRatio >= 0.85 && (sameCategory || bothStructuralText)) {
        suppressed = true;
        break;
      }
    }

    if (!suppressed) {
      kept.push(candidate);
    }
  }

  return kept;
}
