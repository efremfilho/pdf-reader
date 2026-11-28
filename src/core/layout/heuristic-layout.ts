/**
 * Model-free geometric layout analyzer (`HeuristicLayout`), used as the fast
 * fallback whenever the Heron ONNX model is unavailable or disabled.
 *
 * Uses:
 * - Font size & bold cues for titles and section headers
 * - Margin position & cross-page repetition for headers, footers, and footnotes
 * - Horizontal X-projection histogram for 1-, 2-, and 3-column detection
 * - Multi-cell alignment & caption cues for tables and figures
 */

import { normalizeMarginSignature } from '../text-utils.ts';
import type {
  BBox,
  LayoutAnalyzer,
  LayoutLabel,
  LayoutRegion,
  PageExtract,
  PdfTextItem,
} from '../types.ts';

interface VisualLine {
  text: string;
  items: PdfTextItem[];
  bbox: BBox;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  cellCount: number;
}

function unionBBox(boxes: BBox[]): BBox {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

function isBoldFont(fontName: string): boolean {
  return /bold|black|heavy|demi|semi/i.test(fontName);
}

function isItalicFont(fontName: string): boolean {
  return /italic|oblique|slant/i.test(fontName);
}

/**
 * Estimates main body font size using prose-length non-margin, non-italic lines
 * so tables, footnotes, and headers never skew the body font size downward.
 */
function estimateBodyFontSize(lines: VisualLine[], pageHeight: number): number {
  const counts = new Map<number, number>();
  const proseLines = lines.filter(
    (l) =>
      l.bbox.y0 >= pageHeight * 0.08 &&
      l.bbox.y1 <= pageHeight * 0.88 &&
      !l.isBold &&
      !l.isItalic &&
      l.cellCount === 1 &&
      l.text.length >= 24,
  );
  const source = proseLines.length > 0 ? proseLines : lines;

  for (const line of source) {
    const rounded = Math.round(line.fontSize * 2) / 2;
    counts.set(rounded, (counts.get(rounded) ?? 0) + line.text.length);
  }
  let bestSize = 10;
  let bestWeight = -1;
  for (const [size, weight] of counts) {
    if (weight > bestWeight) {
      bestWeight = weight;
      bestSize = size;
    }
  }
  return bestSize;
}

function buildLinesFromItems(items: PdfTextItem[], cellGapThreshold: number): VisualLine[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => {
    const ay = (a.bbox.y0 + a.bbox.y1) / 2;
    const by = (b.bbox.y0 + b.bbox.y1) / 2;
    return ay - by || a.bbox.x0 - b.bbox.x0;
  });

  const groups: PdfTextItem[][] = [];
  for (const item of sorted) {
    const cy = (item.bbox.y0 + item.bbox.y1) / 2;
    const last = groups[groups.length - 1];
    if (last) {
      const ref = last[0]!;
      const refCy = (ref.bbox.y0 + ref.bbox.y1) / 2;
      const tol = Math.max(3.5, Math.min(ref.fontSize, item.fontSize) * 0.52);
      if (Math.abs(cy - refCy) <= tol) {
        last.push(item);
        continue;
      }
    }
    groups.push([item]);
  }

  return groups.map((group) => {
    group.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    let cellCount = 1;
    for (let i = 1; i < group.length; i++) {
      if (group[i]!.bbox.x0 - group[i - 1]!.bbox.x1 >= cellGapThreshold) {
        cellCount++;
      }
    }
    const text = group
      .map((it) => it.text.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ');
    const avgFont = group.reduce((s, it) => s + it.fontSize, 0) / group.length;
    const boldChars = group
      .filter((it) => isBoldFont(it.fontName))
      .reduce((s, it) => s + it.text.length, 0);
    const italicChars = group
      .filter((it) => isItalicFont(it.fontName))
      .reduce((s, it) => s + it.text.length, 0);
    const totalChars = Math.max(1, group.reduce((s, it) => s + it.text.length, 0));

    return {
      text,
      items: group,
      bbox: unionBBox(group.map((it) => it.bbox)),
      fontSize: avgFont,
      isBold: boldChars / totalChars >= 0.6,
      isItalic: italicChars / totalChars >= 0.6,
      cellCount,
    };
  });
}

/**
 * Detects column X intervals using a horizontal coverage histogram over
 * prose-width items, carefully distinguishing real multi-column pages (2 or 3
 * columns) from single-column pages that merely contain a table or chart.
 */
export function detectColumnIntervals(
  items: PdfTextItem[],
  pageWidth: number,
  bodyFont = 10,
): Array<{ x0: number; x1: number }> {
  if (items.length === 0) return [{ x0: 0, x1: pageWidth }];

  const contentMinX = Math.min(...items.map((i) => i.bbox.x0));
  const contentMaxX = Math.max(...items.map((i) => i.bbox.x1));
  const contentW = contentMaxX - contentMinX;
  if (contentW < 180) return [{ x0: 0, x1: pageWidth }];

  // Exclude short table-cell fragments (font smaller than body or short isolated tokens);
  // column detection should rely on actual prose items so a table on a 1-col page never
  // tricks the histogram into splitting the page into columns.
  const proseItems = items.filter(
    (i) => i.fontSize >= bodyFont * 0.92 && i.text.trim().length >= 16,
  );
  const wideItems = proseItems.filter((i) => i.bbox.x1 - i.bbox.x0 >= contentW * 0.56);
  const narrowItems = proseItems.filter((i) => i.bbox.x1 - i.bbox.x0 < contentW * 0.56);

  const wideChars = wideItems.reduce((s, i) => s + i.text.trim().length, 0);
  const narrowChars = narrowItems.reduce((s, i) => s + i.text.trim().length, 0);

  if (narrowItems.length < 4 || wideChars > narrowChars * 1.2) {
    return [{ x0: 0, x1: pageWidth }];
  }

  const binSize = 2;
  const numBins = Math.ceil(pageWidth / binSize);
  const hist = new Uint16Array(numBins);

  for (const item of narrowItems) {
    const startBin = Math.max(0, Math.floor(item.bbox.x0 / binSize));
    const endBin = Math.min(numBins - 1, Math.floor(item.bbox.x1 / binSize));
    for (let b = startBin; b <= endBin; b++) {
      hist[b]!++;
    }
  }

  const searchStart = Math.floor((contentMinX + contentW * 0.18) / binSize);
  const searchEnd = Math.floor((contentMinX + contentW * 0.82) / binSize);
  const minGutterBins = Math.ceil(10 / binSize);

  const gutters: Array<{ x: number; width: number }> = [];
  let runStart = -1;
  for (let b = searchStart; b <= searchEnd; b++) {
    if (hist[b] === 0) {
      if (runStart === -1) runStart = b;
    } else if (runStart !== -1) {
      if (b - runStart >= minGutterBins) {
        gutters.push({ x: ((runStart + b) / 2) * binSize, width: (b - runStart) * binSize });
      }
      runStart = -1;
    }
  }
  if (runStart !== -1 && searchEnd - runStart >= minGutterBins) {
    gutters.push({
      x: ((runStart + searchEnd) / 2) * binSize,
      width: (searchEnd - runStart) * binSize,
    });
  }

  if (gutters.length === 0) return [{ x0: 0, x1: pageWidth }];

  // Keep valid column boundaries where each resulting column contains meaningful text.
  const validCuts: number[] = [];
  let prev = contentMinX;
  for (const g of gutters) {
    if (g.x - prev >= contentW * 0.2 && contentMaxX - g.x >= contentW * 0.2) {
      validCuts.push(g.x);
      prev = g.x;
    }
  }
  if (validCuts.length === 0) return [{ x0: 0, x1: pageWidth }];
  if (validCuts.length > 2) validCuts.length = 2;

  const intervals: Array<{ x0: number; x1: number }> = [];
  let left = 0;
  for (const cut of validCuts) {
    intervals.push({ x0: left, x1: cut });
    left = cut;
  }
  intervals.push({ x0: left, x1: pageWidth });

  // Verify every detected column actually contains substantive prose lines.
  const populatedCols = intervals.filter((col) => {
    const colNarrow = narrowItems.filter((it) => {
      const cx = (it.bbox.x0 + it.bbox.x1) / 2;
      return cx >= col.x0 && cx <= col.x1;
    });
    const chars = colNarrow.reduce((s, it) => s + it.text.trim().length, 0);
    return colNarrow.length >= 2 && chars >= 50;
  });

  if (populatedCols.length < 2) {
    return [{ x0: 0, x1: pageWidth }];
  }

  return intervals;
}

const CAPTION_RE = /^(?:table|tabela|figure|figura|fig\.?)\s+\d+[:.\s–—-]/i;
const FIGURE_CAPTION_RE = /^(?:figure|figura|fig\.?)\s+\d+/i;
const BULLET_RE = /^[-•*▪◦‣]\s+/;
const PAGE_NUM_RE = /^(?:page|página|pag\.?|p\.)\s*\d+(?:\s*(?:of|de|\/)\s*\d+)?$|^\d+$/i;
const FOOTNOTE_START_RE = /^(?:\d+[.)]|\*)\s+\S/;

function isLikelyChartAxisLine(line: VisualLine, bodyFont: number): boolean {
  if (line.fontSize > bodyFont * 0.9) return false;
  if (line.text.length > 36) return false;
  const tokens = line.text.split(/\s+/).filter(Boolean);
  return tokens.length >= 2 && tokens.every((tok) => tok.length <= 10);
}

function isHeadingLine(line: VisualLine, bodyFont: number): boolean {
  if (line.fontSize >= bodyFont * 1.12) return true;
  if (line.isBold && line.text.length <= 90 && !/[.!?]$/.test(line.text)) return true;
  if (
    line.fontSize >= bodyFont * 1.07 &&
    line.text.length <= 90 &&
    !/[.!?]$/.test(line.text) &&
    /^\d+(?:\.\d+)*\.?\s+\S/.test(line.text)
  ) {
    return true;
  }
  return false;
}

function classifyStream(
  lines: VisualLine[],
  bodyFont: number,
  pageIndex: number,
  pageHeight: number,
): LayoutRegion[] {
  const regions: LayoutRegion[] = [];
  const streamMaxX = lines.length > 0 ? Math.max(...lines.map((l) => l.bbox.x1)) : 540;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // 0. Skip standalone bar-chart axis label lines directly above a Figure caption.
    if (
      isLikelyChartAxisLine(line, bodyFont) &&
      i + 1 < lines.length &&
      FIGURE_CAPTION_RE.test(lines[i + 1]!.text) &&
      lines[i + 1]!.bbox.y0 - line.bbox.y1 <= 40
    ) {
      i++;
      continue;
    }

    // 1. Caption lines (may wrap onto 2-3 lines if italic/small).
    if (CAPTION_RE.test(line.text)) {
      const capBoxes: BBox[] = [line.bbox];
      let j = i + 1;
      while (
        j < lines.length &&
        lines[j]!.fontSize <= line.fontSize + 0.6 &&
        lines[j]!.isItalic === line.isItalic &&
        lines[j]!.bbox.y0 - lines[j - 1]!.bbox.y1 <= line.fontSize * 1.45 &&
        !CAPTION_RE.test(lines[j]!.text) &&
        !BULLET_RE.test(lines[j]!.text)
      ) {
        capBoxes.push(lines[j]!.bbox);
        j++;
      }
      const capBBox = unionBBox(capBoxes);

      // If this is a Figure caption with a chart/figure band above it, emit a `picture`
      // region spanning above the caption (wide enough to cover all chart axis labels).
      if (FIGURE_CAPTION_RE.test(line.text)) {
        const prevRegion = regions[regions.length - 1];
        const minTop = prevRegion ? prevRegion.bbox.y1 + 6 : 56;
        const picTop = Math.max(minTop, capBBox.y0 - 135);
        const axisLineAbove = i > 0 && isLikelyChartAxisLine(lines[i - 1]!, bodyFont) ? lines[i - 1]! : null;
        if (capBBox.y0 - picTop >= 40) {
          regions.push({
            label: 'picture',
            score: 1,
            bbox: {
              x0: Math.min(capBBox.x0, axisLineAbove ? axisLineAbove.bbox.x0 - 8 : capBBox.x0),
              y0: picTop,
              x1: Math.max(
                capBBox.x1,
                axisLineAbove ? axisLineAbove.bbox.x1 + 8 : capBBox.x0 + 150,
                streamMaxX,
              ),
              y1: capBBox.y0 - 4,
            },
          });
        }
      }

      regions.push({ label: 'caption', score: 1, bbox: capBBox });
      i = j;
      continue;
    }

    // 2. Multi-column aligned table lines (at least 2 consecutive multi-cell lines).
    if (line.cellCount >= 2 && i + 1 < lines.length && lines[i + 1]!.cellCount >= 2) {
      const tableBoxes: BBox[] = [line.bbox];
      let j = i + 1;
      while (
        j < lines.length &&
        lines[j]!.cellCount >= 2 &&
        lines[j]!.bbox.y0 - lines[j - 1]!.bbox.y1 <= Math.max(24, bodyFont * 2.4) &&
        !CAPTION_RE.test(lines[j]!.text)
      ) {
        tableBoxes.push(lines[j]!.bbox);
        j++;
      }
      const rawBox = unionBBox(tableBoxes);
      regions.push({
        label: 'table',
        score: 1,
        bbox: {
          x0: Math.max(0, rawBox.x0 - 6),
          y0: Math.max(0, rawBox.y0 - 6),
          x1: rawBox.x1 + 6,
          y1: rawBox.y1 + 6,
        },
      });
      i = j;
      continue;
    }

    // 3. Title (large font near top of page 1).
    if (
      pageIndex === 0 &&
      line.bbox.y0 < pageHeight * 0.22 &&
      line.fontSize >= bodyFont * 1.35
    ) {
      const titleBoxes: BBox[] = [line.bbox];
      let j = i + 1;
      while (
        j < lines.length &&
        Math.abs(lines[j]!.fontSize - line.fontSize) <= 1.2 &&
        lines[j]!.bbox.y0 - lines[j - 1]!.bbox.y1 <= line.fontSize * 1.2
      ) {
        titleBoxes.push(lines[j]!.bbox);
        j++;
      }
      regions.push({ label: 'title', score: 1, bbox: unionBBox(titleBoxes) });
      i = j;
      continue;
    }

    // 4. Section headers (larger than body, bold standalone short heading, or numbered subheading).
    if (isHeadingLine(line, bodyFont)) {
      const headingBoxes: BBox[] = [line.bbox];
      let j = i + 1;
      while (
        j < lines.length &&
        Math.abs(lines[j]!.fontSize - line.fontSize) <= 0.8 &&
        lines[j]!.isBold === line.isBold &&
        lines[j]!.bbox.y0 - lines[j - 1]!.bbox.y1 <= line.fontSize * 1.1 &&
        lines[j]!.text.length <= 90
      ) {
        headingBoxes.push(lines[j]!.bbox);
        j++;
      }
      regions.push({ label: 'section_header', score: 1, bbox: unionBBox(headingBoxes) });
      i = j;
      continue;
    }

    // 5. Bullet list items (each bullet starts a separate list_item region).
    if (BULLET_RE.test(line.text)) {
      const itemBoxes: BBox[] = [line.bbox];
      let j = i + 1;
      while (
        j < lines.length &&
        !BULLET_RE.test(lines[j]!.text) &&
        !CAPTION_RE.test(lines[j]!.text) &&
        lines[j]!.fontSize < bodyFont * 1.1 &&
        lines[j]!.bbox.y0 - lines[j - 1]!.bbox.y1 <= bodyFont * 1.35 &&
        lines[j]!.bbox.x0 >= line.bbox.x0 - 4
      ) {
        itemBoxes.push(lines[j]!.bbox);
        j++;
      }
      regions.push({ label: 'list_item', score: 1, bbox: unionBBox(itemBoxes) });
      i = j;
      continue;
    }

    // 6. Regular paragraph (group adjacent compatible body lines).
    const paraBoxes: BBox[] = [line.bbox];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j]!;
      const prev = lines[j - 1]!;
      const gap = next.bbox.y0 - prev.bbox.y1;
      const nextIsHeading = isHeadingLine(next, bodyFont);
      const nextIsTable =
        next.cellCount >= 2 && j + 1 < lines.length && lines[j + 1]!.cellCount >= 2;
      const styleChanged =
        Math.abs(next.fontSize - line.fontSize) > 1.2 || next.isItalic !== line.isItalic;

      if (
        gap > bodyFont * 1.15 ||
        nextIsHeading ||
        nextIsTable ||
        styleChanged ||
        CAPTION_RE.test(next.text) ||
        BULLET_RE.test(next.text)
      ) {
        break;
      }
      paraBoxes.push(next.bbox);
      j++;
    }
    regions.push({ label: 'text', score: 1, bbox: unionBBox(paraBoxes) });
    i = j;
  }

  return regions;
}

export class HeuristicLayout implements LayoutAnalyzer {
  readonly id = 'heuristic' as const;

  async analyzePage(page: PageExtract, contextPages?: PageExtract[]): Promise<LayoutRegion[]> {
    const horizontal = page.textItems.filter((it) => !it.isVertical && it.text.trim().length > 0);
    if (horizontal.length === 0) return [];

    const initialLines = buildLinesFromItems(horizontal, 14);
    const bodyFont = estimateBodyFontSize(initialLines, page.height);

    // Cross-page repeating margin signatures (when context pages are available).
    const repeatingMargins = new Set<string>();
    if (contextPages && contextPages.length >= 2) {
      const counts = new Map<string, Set<number>>();
      for (const cp of contextPages) {
        const marginItems = cp.textItems.filter(
          (it) =>
            !it.isVertical && (it.bbox.y0 < cp.height * 0.09 || it.bbox.y1 > cp.height * 0.91),
        );
        for (const line of buildLinesFromItems(marginItems, 20)) {
          const sig = normalizeMarginSignature(line.text);
          if (!sig) continue;
          const set = counts.get(sig) ?? new Set<number>();
          set.add(cp.pageIndex);
          counts.set(sig, set);
        }
      }
      for (const [sig, pages] of counts) {
        if (pages.size >= 2) repeatingMargins.add(sig);
      }
    }

    const regions: LayoutRegion[] = [];
    const bodyItems: PdfTextItem[] = [];

    // Separate vertical margin stamps, page headers, page footers, and footnotes first.
    for (const item of page.textItems) {
      if (
        item.isVertical &&
        (item.bbox.x0 < page.width * 0.08 || item.bbox.x1 > page.width * 0.92)
      ) {
        regions.push({ label: 'page_header', score: 1, bbox: item.bbox });
      }
    }

    const allLines = buildLinesFromItems(horizontal, Math.max(12, bodyFont * 1.3));
    const footnoteItems: PdfTextItem[] = [];

    for (const line of allLines) {
      const sig = normalizeMarginSignature(line.text);
      const inTopMargin = line.bbox.y0 < page.height * 0.065;
      const inBottomMargin = line.bbox.y1 > page.height * 0.935;

      if (inTopMargin && (repeatingMargins.has(sig) || line.fontSize <= bodyFont * 0.95)) {
        regions.push({ label: 'page_header', score: 1, bbox: line.bbox });
        continue;
      }
      if (
        inBottomMargin &&
        (repeatingMargins.has(sig) || PAGE_NUM_RE.test(line.text) || line.fontSize <= bodyFont * 0.95)
      ) {
        regions.push({ label: 'page_footer', score: 1, bbox: line.bbox });
        continue;
      }

      const inFootnoteBand = line.bbox.y0 > page.height * 0.85 && line.bbox.y1 <= page.height * 0.94;
      if (
        inFootnoteBand &&
        (line.fontSize <= bodyFont * 0.9 || FOOTNOTE_START_RE.test(line.text))
      ) {
        footnoteItems.push(...line.items);
        continue;
      }

      bodyItems.push(...line.items);
    }

    if (footnoteItems.length > 0) {
      const fnLines = buildLinesFromItems(footnoteItems, 20);
      regions.push({
        label: 'footnote',
        score: 1,
        bbox: unionBBox(fnLines.map((l) => l.bbox)),
      });
    }

    // Separate full-width lines (including wrapped short last lines of titles/abstracts)
    // from column-bound body items.
    const cols = detectColumnIntervals(bodyItems, page.width, bodyFont);
    if (cols.length === 1) {
      const lines = buildLinesFromItems(bodyItems, Math.max(12, bodyFont * 1.4));
      regions.push(...classifyStream(lines, bodyFont, page.pageIndex, page.height));
      return filterChartAxisRegions(regions);
    }

    const roughLines = buildLinesFromItems(bodyItems, 999);
    const isFullWidth = roughLines.map((line) => {
      for (let k = 0; k < cols.length - 1; k++) {
        const cutX = cols[k]!.x1;
        if (line.items.some((it) => it.bbox.x0 < cutX - 2 && it.bbox.x1 > cutX + 2)) {
          return true;
        }
        const leftPart = line.items.filter((it) => (it.bbox.x0 + it.bbox.x1) / 2 < cutX);
        const rightPart = line.items.filter((it) => (it.bbox.x0 + it.bbox.x1) / 2 >= cutX);
        if (leftPart.length > 0 && rightPart.length > 0) {
          const leftMaxX = Math.max(...leftPart.map((it) => it.bbox.x1));
          const rightMinX = Math.min(...rightPart.map((it) => it.bbox.x0));
          if (rightMinX - leftMaxX < 10) return true;
        }
      }
      return false;
    });

    // Attach a short wrapped continuation line (e.g. second line of a 2-line Title or Abstract)
    // right below a full-width line if it shares the same font size/style and sits cleanly above columns.
    for (let idx = 1; idx < roughLines.length; idx++) {
      if (isFullWidth[idx] || !isFullWidth[idx - 1]) continue;
      const cur = roughLines[idx]!;
      const prev = roughLines[idx - 1]!;
      const gap = cur.bbox.y0 - prev.bbox.y1;
      const sameStyle =
        Math.abs(cur.fontSize - prev.fontSize) <= 1.0 &&
        cur.isBold === prev.isBold &&
        cur.isItalic === prev.isItalic;
      const startsAtLeftMargin = Math.abs(cur.bbox.x0 - prev.bbox.x0) <= 12;
      if (sameStyle && startsAtLeftMargin && gap <= cur.fontSize * 1.15) {
        isFullWidth[idx] = true;
      }
    }

    const fullWidthLines: VisualLine[] = [];
    const colItems: PdfTextItem[][] = cols.map(() => []);

    roughLines.forEach((line, idx) => {
      if (isFullWidth[idx]) {
        fullWidthLines.push(line);
      } else {
        for (const item of line.items) {
          const cx = (item.bbox.x0 + item.bbox.x1) / 2;
          let colIdx = cols.findIndex((c) => cx >= c.x0 && cx <= c.x1);
          if (colIdx < 0) colIdx = 0;
          colItems[colIdx]!.push(item);
        }
      }
    });

    if (fullWidthLines.length > 0) {
      regions.push(...classifyStream(fullWidthLines, bodyFont, page.pageIndex, page.height));
    }
    for (const itemsInCol of colItems) {
      if (itemsInCol.length === 0) continue;
      const lines = buildLinesFromItems(itemsInCol, Math.max(12, bodyFont * 1.4));
      regions.push(...classifyStream(lines, bodyFont, page.pageIndex, page.height));
    }

    return filterChartAxisRegions(regions);
  }
}

function filterChartAxisRegions(regions: LayoutRegion[]): LayoutRegion[] {
  const pictures = regions.filter((r) => r.label === 'picture');
  if (pictures.length === 0) return regions;

  return regions.filter((r) => {
    if (r.label !== 'text' && r.label !== 'table') return true;
    const cx = (r.bbox.x0 + r.bbox.x1) / 2;
    const cy = (r.bbox.y0 + r.bbox.y1) / 2;
    const insidePic = pictures.some(
      (p) => cx >= p.bbox.x0 - 4 && cx <= p.bbox.x1 + 4 && cy >= p.bbox.y0 - 4 && cy <= p.bbox.y1 + 4,
    );
    return !insidePic;
  });
}

export type { LayoutLabel };
