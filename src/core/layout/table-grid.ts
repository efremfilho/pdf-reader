/**
 * Pure geometric table grid reconstruction from PDF text item coordinates.
 * If the extracted grid is irregular, returns `undefined` so the pipeline keeps
 * the cropped table image and caption instead of garbled cells.
 */

import type { PdfTextItem } from '../types.ts';

interface CellFragment {
  text: string;
  x0: number;
  x1: number;
  yCenter: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * Reconstructs a 2D table grid (`rows[r][c]`) from PDF text items inside a
 * table region. Returns `undefined` when the layout is not a clean regular grid.
 */
export function reconstructTableGrid(items: PdfTextItem[]): string[][] | undefined {
  const usable = items.filter((it) => !it.isVertical && it.text.trim().length > 0);
  if (usable.length < 4) return undefined;

  const medFont = median(usable.map((it) => it.fontSize));
  const rowTolerance = Math.max(4, medFont * 0.55);

  // 1. Cluster text items into horizontal rows by vertical midpoint.
  const sortedByY = [...usable].sort((a, b) => {
    const ay = (a.bbox.y0 + a.bbox.y1) / 2;
    const by = (b.bbox.y0 + b.bbox.y1) / 2;
    return ay - by || a.bbox.x0 - b.bbox.x0;
  });

  const rawRows: Array<{ yCenter: number; items: PdfTextItem[] }> = [];
  for (const item of sortedByY) {
    const cy = (item.bbox.y0 + item.bbox.y1) / 2;
    const last = rawRows[rawRows.length - 1];
    if (last && Math.abs(cy - last.yCenter) <= rowTolerance) {
      last.items.push(item);
      last.yCenter =
        last.items.reduce((sum, it) => sum + (it.bbox.y0 + it.bbox.y1) / 2, 0) / last.items.length;
    } else {
      rawRows.push({ yCenter: cy, items: [item] });
    }
  }

  if (rawRows.length < 2) return undefined;

  // 2. Merge adjacent word fragments on the same row into cell fragments.
  const cellMergeGap = Math.max(6, medFont * 0.85);
  const rowsOfCells: CellFragment[][] = rawRows.map((row) => {
    const sorted = [...row.items].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const cells: CellFragment[] = [];
    for (const item of sorted) {
      const prev = cells[cells.length - 1];
      if (prev && item.bbox.x0 - prev.x1 <= cellMergeGap) {
        prev.text = `${prev.text} ${item.text.trim()}`.replace(/\s+/g, ' ').trim();
        prev.x1 = Math.max(prev.x1, item.bbox.x1);
      } else {
        cells.push({
          text: item.text.trim(),
          x0: item.bbox.x0,
          x1: item.bbox.x1,
          yCenter: row.yCenter,
        });
      }
    }
    return cells;
  });

  // Require most rows to actually have multiple cells.
  const multiCellRows = rowsOfCells.filter((r) => r.length >= 2).length;
  if (multiCellRows < 2 || multiCellRows / rowsOfCells.length < 0.7) {
    return undefined;
  }

  // 3. Build horizontal column intervals by merging overlapping cell X-spans.
  const allCells = rowsOfCells.flat();
  const spans = allCells
    .map((c) => ({ x0: c.x0, x1: c.x1 }))
    .sort((a, b) => a.x0 - b.x0);

  const columns: Array<{ x0: number; x1: number }> = [];
  for (const span of spans) {
    const last = columns[columns.length - 1];
    if (!last) {
      columns.push({ ...span });
      continue;
    }
    const overlap = Math.min(last.x1, span.x1) - Math.max(last.x0, span.x0);
    const minW = Math.max(1, Math.min(last.x1 - last.x0, span.x1 - span.x0));
    if (overlap > minW * 0.15 || span.x0 - last.x1 < 3) {
      last.x1 = Math.max(last.x1, span.x1);
    } else {
      columns.push({ ...span });
    }
  }

  const colCount = columns.length;
  if (colCount < 2 || colCount > 12) return undefined;

  // 4. Populate the 2D grid by assigning each cell fragment to its matching column.
  const grid: string[][] = rowsOfCells.map((row) => {
    const out = Array.from({ length: colCount }, () => '');
    for (const cell of row) {
      let bestCol = 0;
      let bestScore = -Infinity;
      const cx = (cell.x0 + cell.x1) / 2;

      for (let c = 0; c < colCount; c++) {
        const col = columns[c]!;
        const overlap = Math.max(0, Math.min(cell.x1, col.x1) - Math.max(cell.x0, col.x0));
        if (overlap > 0 && overlap > bestScore) {
          bestScore = overlap;
          bestCol = c;
        } else if (bestScore <= 0) {
          const dist = -Math.abs(cx - (col.x0 + col.x1) / 2);
          if (dist > bestScore) {
            bestScore = dist;
            bestCol = c;
          }
        }
      }
      out[bestCol] = out[bestCol] ? `${out[bestCol]} ${cell.text}` : cell.text;
    }
    return out;
  });

  // 5. Regularity check: reject sparse/chaotic grids.
  const totalSlots = grid.length * colCount;
  const filledSlots = grid.flat().filter((cell) => cell.trim().length > 0).length;
  if (filledSlots / totalSlots < 0.5) {
    return undefined;
  }

  // Drop columns that ended up completely empty (safety guard).
  const nonEmptyCols = Array.from({ length: colCount }, (_, c) => c).filter((c) =>
    grid.some((row) => row[c]!.trim().length > 0),
  );
  if (nonEmptyCols.length < 2) return undefined;

  return grid.map((row) => nonEmptyCols.map((c) => row[c]!.trim()));
}
