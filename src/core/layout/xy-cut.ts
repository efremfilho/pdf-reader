/**
 * Recursive XY-cut reading order algorithm.
 * Handles 1-, 2-, and 3-column layouts as well as full-width elements
 * (titles, abstracts, spanning tables/figures) that break column flow.
 *
 * Key invariant: never slice horizontally across aligned multi-column blocks
 * unless separated by a full-width / gutter-crossing element.
 */

import type { BBox } from '../types.ts';

const Y_VALLEY_TOLERANCE = 1.5;
const X_VALLEY_TOLERANCE = 2.0;

/**
 * Splits items into groups along Y wherever a horizontal valley (no box
 * crossing) separates upper items from lower items.
 */
function splitHorizontalBands<T extends { bbox: BBox }>(items: T[]): T[][] {
  const byTop = [...items].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const bands: T[][] = [];
  let current: T[] = [];
  let maxBottom = -Infinity;

  for (const item of byTop) {
    if (current.length === 0) {
      current.push(item);
      maxBottom = item.bbox.y1;
      continue;
    }
    if (item.bbox.y0 >= maxBottom - Y_VALLEY_TOLERANCE) {
      bands.push(current);
      current = [item];
      maxBottom = item.bbox.y1;
    } else {
      current.push(item);
      if (item.bbox.y1 > maxBottom) maxBottom = item.bbox.y1;
    }
  }
  if (current.length > 0) bands.push(current);
  return bands;
}

/**
 * Splits items into left-to-right column groups wherever a vertical valley
 * separates columns with no box crossing the gutter.
 */
function splitVerticalColumns<T extends { bbox: BBox }>(items: T[]): T[][] {
  const byLeft = [...items].sort((a, b) => a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0);
  const cols: T[][] = [];
  let current: T[] = [];
  let maxRight = -Infinity;

  for (const item of byLeft) {
    if (current.length === 0) {
      current.push(item);
      maxRight = item.bbox.x1;
      continue;
    }
    if (item.bbox.x0 >= maxRight - X_VALLEY_TOLERANCE) {
      cols.push(current);
      current = [item];
      maxRight = item.bbox.x1;
    } else {
      current.push(item);
      if (item.bbox.x1 > maxRight) maxRight = item.bbox.x1;
    }
  }
  if (current.length > 0) cols.push(current);
  return cols;
}

/**
 * Merges adjacent horizontal bands that belong to the same continuous
 * multi-column region so aligned rows across columns (e.g. col1-p1/col2-p1
 * above col1-p2/col2-p2) are NOT sliced horizontally across columns.
 */
function mergeContinuousColumnBands<T extends { bbox: BBox }>(bands: T[][], groupWidth: number): T[][] {
  if (bands.length <= 1) return bands;

  const isWideBand = (band: T[]): boolean =>
    band.some((it) => it.bbox.x1 - it.bbox.x0 >= groupWidth * 0.62);

  const merged: T[][] = [];
  for (const band of bands) {
    if (merged.length === 0) {
      merged.push([...band]);
      continue;
    }
    const prev = merged[merged.length - 1]!;
    if (!isWideBand(prev) && !isWideBand(band)) {
      const combined = [...prev, ...band];
      // Merge consecutive non-wide bands whenever their union still cleanly
      // splits into 2+ columns (preserving column-first reading order).
      if (splitVerticalColumns(combined).length > 1) {
        merged[merged.length - 1] = combined;
        continue;
      }
    }
    merged.push([...band]);
  }
  return merged;
}

/**
 * Fallback splitter when a wide/spanning box slightly overlaps column boxes in Y:
 * isolate full-width spanning elements by vertical midpoint, then recursively
 * XY-cut the bands above and below them.
 */
function splitAroundWideElements<T extends { bbox: BBox }>(items: T[], groupWidth: number): T[] | null {
  const wideThreshold = groupWidth * 0.62;
  const wideItems = items
    .filter((it) => it.bbox.x1 - it.bbox.x0 >= wideThreshold)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0);

  if (wideItems.length === 0 || wideItems.length === items.length) {
    return null;
  }

  const narrowItems = items.filter((it) => it.bbox.x1 - it.bbox.x0 < wideThreshold);
  const ordered: T[] = [];
  let lowerBoundY = -Infinity;

  for (const wide of wideItems) {
    const wideMidY = (wide.bbox.y0 + wide.bbox.y1) / 2;
    const above = narrowItems.filter((it) => {
      const cy = (it.bbox.y0 + it.bbox.y1) / 2;
      return cy >= lowerBoundY && cy < wideMidY;
    });
    if (above.length > 0) {
      ordered.push(...xyCutRecursive(above));
    }
    ordered.push(wide);
    lowerBoundY = wideMidY;
  }

  const remaining = narrowItems.filter((it) => (it.bbox.y0 + it.bbox.y1) / 2 >= lowerBoundY);
  if (remaining.length > 0) {
    ordered.push(...xyCutRecursive(remaining));
  }

  return ordered;
}

/**
 * Last-resort vertical split for tightly packed multi-column pages where
 * boxes touch closely without a zero-overlap gutter.
 */
function splitByCenterGap<T extends { bbox: BBox }>(items: T[]): T[][] | null {
  if (items.length < 2) return null;
  const minX = Math.min(...items.map((i) => i.bbox.x0));
  const maxX = Math.max(...items.map((i) => i.bbox.x1));
  const span = maxX - minX;
  if (span < 120) return null;

  const byCenter = [...items].sort(
    (a, b) => (a.bbox.x0 + a.bbox.x1) / 2 - (b.bbox.x0 + b.bbox.x1) / 2,
  );

  let bestCut: number | null = null;
  let bestGap = 0;

  for (let i = 0; i < byCenter.length - 1; i++) {
    const leftC = (byCenter[i]!.bbox.x0 + byCenter[i]!.bbox.x1) / 2;
    const rightC = (byCenter[i + 1]!.bbox.x0 + byCenter[i + 1]!.bbox.x1) / 2;
    const gap = rightC - leftC;
    if (gap < span * 0.12) continue;
    const cutX = (leftC + rightC) / 2;
    const crossings = items.filter((it) => {
      const w = it.bbox.x1 - it.bbox.x0;
      return it.bbox.x0 < cutX - w * 0.15 && it.bbox.x1 > cutX + w * 0.15;
    });
    if (crossings.length === 0 && gap > bestGap) {
      bestGap = gap;
      bestCut = cutX;
    }
  }

  if (bestCut === null) return null;
  const left = items.filter((it) => (it.bbox.x0 + it.bbox.x1) / 2 < bestCut!);
  const right = items.filter((it) => (it.bbox.x0 + it.bbox.x1) / 2 >= bestCut!);
  if (left.length === 0 || right.length === 0) return null;
  return [left, right];
}

function xyCutRecursive<T extends { bbox: BBox }>(items: T[]): T[] {
  if (items.length <= 1) return [...items];

  // 1. Try vertical column cut FIRST when no full-width element bridges the gutter.
  const cols = splitVerticalColumns(items);
  if (cols.length > 1) {
    return cols.flatMap((col) => xyCutRecursive(col));
  }

  // 2. Otherwise split horizontally around full-width elements, keeping adjacent
  // multi-column rows glued together so columns are read top-to-bottom.
  const minX = Math.min(...items.map((i) => i.bbox.x0));
  const maxX = Math.max(...items.map((i) => i.bbox.x1));
  const groupWidth = maxX - minX;

  const rawBands = splitHorizontalBands(items);
  const bands = mergeContinuousColumnBands(rawBands, groupWidth);
  if (bands.length > 1) {
    return bands.flatMap((band) => xyCutRecursive(band));
  }

  // 3. Handle a full-width element slightly overlapping column boxes vertically.
  const aroundWide = splitAroundWideElements(items, groupWidth);
  if (aroundWide) return aroundWide;

  // 4. Lenient center-gap vertical split for tightly touching columns.
  const softCols = splitByCenterGap(items);
  if (softCols) {
    return softCols.flatMap((col) => xyCutRecursive(col));
  }

  // 5. Indivisible cluster -> sort top-to-bottom, then left-to-right.
  return [...items].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
}

/**
 * Orders document regions in natural reading order via recursive XY-cut.
 */
export function orderRegionsXyCut<T extends { bbox: BBox }>(items: T[]): T[] {
  return xyCutRecursive(items);
}
