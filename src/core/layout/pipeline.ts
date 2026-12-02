/**
 * Unified, DOM-free document assembly pipeline.
 * Takes extracted pages (`PageExtract[]`) + per-page layout regions from ANY
 * `LayoutAnalyzer` (`HeuristicLayout` or `HeronLayout`) and produces the
 * structured `Doc` model + `PageLayoutDebug[]` for the Layout overlay view.
 */

import {
  dehyphenateLines,
  detectLanguage,
  mergeParagraphTexts,
  normalizeMarginSignature,
  shouldMergeParagraphs,
  splitSentences,
} from '../text-utils.ts';
import type {
  BBox,
  Block,
  BlockType,
  Doc,
  DroppedRegionReason,
  LayoutAnalyzerMode,
  LayoutLabel,
  LayoutRegion,
  OrderedLayoutRegion,
  PageExtract,
  PageLayoutDebug,
  PdfTextItem,
} from '../types.ts';
import { reconstructTableGrid } from './table-grid.ts';
import { orderRegionsXyCut } from './xy-cut.ts';

export type RegionCropper = (page: PageExtract, bbox: BBox) => Promise<Uint8Array | undefined>;

interface PopulatedRegion {
  region: LayoutRegion;
  pageIndex: number;
  items: PdfTextItem[];
  text: string;
  avgFontSize: number;
  tableRows?: string[][];
  caption?: string;
}

const REGION_MATCH_PRIORITY: Partial<Record<LayoutLabel, number>> = {
  table: 6,
  picture: 6,
  caption: 5,
  footnote: 5,
  title: 5,
  section_header: 5,
  list_item: 4,
  code: 4,
  formula: 4,
  page_header: 3,
  page_footer: 3,
  text: 2,
};

const BULLET_LINE_RE = /^[-•*▪◦‣]\s+/;

function bboxCenter(b: BBox): { cx: number; cy: number } {
  return { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
}

function pointInBBox(x: number, y: number, b: BBox, pad = 0): boolean {
  return x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
}

function bboxArea(b: BBox): number {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function unionBBox(boxes: BBox[]): BBox {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

function isVerticalMarginItem(item: PdfTextItem, pageWidth: number): boolean {
  return (
    item.isVertical &&
    (item.bbox.x0 < pageWidth * 0.08 || item.bbox.x1 > pageWidth * 0.92)
  );
}

/**
 * Sorts matched PDF text items into visual reading lines and joins them with
 * end-of-line dehyphenation.
 */
function itemsToLines(items: PdfTextItem[]): Array<{ text: string; bbox: BBox; fontSize: number }> {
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
      const tol = Math.max(3.5, Math.min(ref.fontSize, item.fontSize) * 0.55);
      if (Math.abs(cy - refCy) <= tol) {
        last.push(item);
        continue;
      }
    }
    groups.push([item]);
  }

  return groups.map((g) => {
    g.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const text = g
      .map((it) => it.text.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ');
    const fontSize = g.reduce((s, it) => s + it.fontSize, 0) / g.length;
    return { text, bbox: unionBBox(g.map((it) => it.bbox)), fontSize };
  });
}

function itemsToDehyphenatedText(items: PdfTextItem[]): string {
  const lines = itemsToLines(items);
  return dehyphenateLines(lines.map((l) => l.text));
}

function groupOrphanItems(orphans: PdfTextItem[]): Array<{ bbox: BBox; items: PdfTextItem[] }> {
  if (orphans.length === 0) return [];
  const lines = itemsToLines(orphans).map((line) => ({
    ...line,
    items: orphans.filter((it) => {
      const { cx, cy } = bboxCenter(it.bbox);
      return pointInBBox(cx, cy, line.bbox, 2);
    }),
  }));

  const groups: Array<{ bbox: BBox; items: PdfTextItem[]; fontSize: number }> = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    if (
      last &&
      line.bbox.y0 - last.bbox.y1 <= Math.max(12, last.fontSize * 1.5) &&
      Math.abs(line.bbox.x0 - last.bbox.x0) <= 60
    ) {
      last.bbox = unionBBox([last.bbox, line.bbox]);
      last.items.push(...line.items);
    } else {
      groups.push({ bbox: line.bbox, items: [...line.items], fontSize: line.fontSize });
    }
  }
  return groups.map(({ bbox, items }) => ({ bbox, items }));
}

/**
 * Computes repeating normalized margin signatures across processed pages as a
 * safety net against leaking running headers/footers.
 */
function findRepeatingMarginSignatures(pages: PageExtract[]): Set<string> {
  if (pages.length < 2) return new Set();
  const seenOnPages = new Map<string, Set<number>>();

  for (const page of pages) {
    const marginItems = page.textItems.filter(
      (it) =>
        !it.isVertical &&
        (it.bbox.y0 < page.height * 0.1 || it.bbox.y1 > page.height * 0.9),
    );
    for (const line of itemsToLines(marginItems)) {
      const sig = normalizeMarginSignature(line.text);
      if (!sig || sig.length < 2) continue;
      const set = seenOnPages.get(sig) ?? new Set<number>();
      set.add(page.pageIndex);
      seenOnPages.set(sig, set);
    }
  }

  const repeating = new Set<string>();
  for (const [sig, set] of seenOnPages) {
    if (set.size >= 2) repeating.add(sig);
  }
  return repeating;
}

function horizontalOverlapRatio(a: BBox, b: BBox): number {
  const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const minW = Math.max(1, Math.min(a.x1 - a.x0, b.x1 - b.x0));
  return overlap / minW;
}

function verticalDistance(a: BBox, b: BBox): number {
  if (a.y1 < b.y0) return b.y0 - a.y1;
  if (b.y1 < a.y0) return a.y0 - b.y1;
  return 0;
}

function inferHeadingLevel(text: string, fontSize: number, headingFontRanks: number[]): number {
  const trimmed = text.trim();
  if (/^\d+\.\d+\.\d+\b/.test(trimmed)) return 4;
  if (/^\d+\.\d+\b/.test(trimmed)) return 3;
  if (/^\d+\.?\s+\S/.test(trimmed)) return 2;

  const rounded = Math.round(fontSize * 2) / 2;
  const rank = headingFontRanks.indexOf(rounded);
  if (rank <= 0) return 2;
  if (rank === 1) return 3;
  return 4;
}

function mapLabelToBlockType(label: LayoutLabel): BlockType {
  switch (label) {
    case 'title':
      return 'title';
    case 'section_header':
      return 'heading';
    case 'list_item':
      return 'list_item';
    case 'table':
      return 'table';
    case 'picture':
      return 'figure';
    case 'footnote':
      return 'footnote';
    case 'formula':
      return 'formula';
    case 'code':
      return 'code';
    default:
      return 'paragraph';
  }
}

export async function assembleDocument(
  pages: PageExtract[],
  rawRegionsPerPage: LayoutRegion[][],
  totalPageCount: number,
  analyzerUsed: LayoutAnalyzerMode,
  cropper?: RegionCropper,
): Promise<Doc> {
  // Scanned / image-only PDF detection.
  const totalTextChars = pages.reduce(
    (sum, p) => sum + p.textItems.reduce((s, it) => s + it.text.trim().length, 0),
    0,
  );
  if (pages.length > 0 && totalTextChars < 20) {
    const pagesDebug: PageLayoutDebug[] = pages.map((p, idx) => ({
      pageIndex: p.pageIndex,
      width: p.width,
      height: p.height,
      imageWidth: p.imageWidth,
      imageHeight: p.imageHeight,
      pagePng: p.pagePng,
      regions: (rawRegionsPerPage[idx] ?? []).map((r) => ({ ...r })),
    }));
    return {
      language: 'en',
      pageCount: totalPageCount,
      processedPages: pages.length,
      blocks: [],
      pagesDebug,
      analyzerUsed,
      isScanned: true,
    };
  }

  const repeatingMargins = findRepeatingMarginSignatures(pages);

  // Estimate body font size across processed pages for heading promotion.
  const fontWeights = new Map<number, number>();
  for (const page of pages) {
    for (const item of page.textItems) {
      if (item.isVertical) continue;
      const r = Math.round(item.fontSize * 2) / 2;
      fontWeights.set(r, (fontWeights.get(r) ?? 0) + item.text.trim().length);
    }
  }
  let bodyFontSize = 10;
  let maxFontWeight = -1;
  for (const [size, weight] of fontWeights) {
    if (weight > maxFontWeight) {
      maxFontWeight = weight;
      bodyFontSize = size;
    }
  }

  const orderedEntriesAllPages: PopulatedRegion[] = [];
  const footnotesAllPages: PopulatedRegion[] = [];
  const pagesDebug: PageLayoutDebug[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx]!;
    const regions = rawRegionsPerPage[pIdx] ?? [];

    // 1. Match each horizontal non-margin-vertical text item to its best-containing region.
    const regionItems: PdfTextItem[][] = regions.map(() => []);
    const orphanItems: PdfTextItem[] = [];

    for (const item of page.textItems) {
      if (!item.text.trim()) continue;
      if (isVerticalMarginItem(item, page.width)) continue;

      const { cx, cy } = bboxCenter(item.bbox);
      let bestIdx = -1;
      let bestPriority = -1;
      let bestArea = Infinity;

      for (let rIdx = 0; rIdx < regions.length; rIdx++) {
        const reg = regions[rIdx]!;
        if (!pointInBBox(cx, cy, reg.bbox, 2)) continue;
        const prio = REGION_MATCH_PRIORITY[reg.label] ?? 1;
        const area = bboxArea(reg.bbox);
        if (prio > bestPriority || (prio === bestPriority && area < bestArea)) {
          bestPriority = prio;
          bestArea = area;
          bestIdx = rIdx;
        }
      }

      if (bestIdx >= 0) {
        regionItems[bestIdx]!.push(item);
      } else {
        orphanItems.push(item);
      }
    }

    // 2. Build debug + candidate entries, filtering headers, footers, repeating margins, and vertical stamps.
    const debugRegions: OrderedLayoutRegion[] = [];
    const keptBody: Array<{ entry: PopulatedRegion; debugRef: OrderedLayoutRegion }> = [];
    const keptFootnotes: Array<{ entry: PopulatedRegion; debugRef: OrderedLayoutRegion }> = [];

    for (let rIdx = 0; rIdx < regions.length; rIdx++) {
      const reg = regions[rIdx]!;
      const items = regionItems[rIdx]!;
      const text = itemsToDehyphenatedText(items);
      const avgFontSize =
        items.length > 0 ? items.reduce((s, it) => s + it.fontSize, 0) / items.length : bodyFontSize;

      let droppedReason: DroppedRegionReason | undefined;
      if (reg.label === 'page_header') {
        droppedReason = 'page_header';
      } else if (reg.label === 'page_footer') {
        droppedReason = 'page_footer';
      } else if (
        reg.bbox.x1 - reg.bbox.x0 < 28 &&
        reg.bbox.y1 - reg.bbox.y0 > 60 &&
        (reg.bbox.x0 < page.width * 0.08 || reg.bbox.x1 > page.width * 0.92)
      ) {
        droppedReason = 'vertical_margin';
      } else if (
        text &&
        (reg.bbox.y0 < page.height * 0.1 || reg.bbox.y1 > page.height * 0.9) &&
        repeatingMargins.has(normalizeMarginSignature(text))
      ) {
        droppedReason = 'margin_repeat';
      }

      const debugEntry: OrderedLayoutRegion = {
        ...reg,
        droppedReason,
      };
      debugRegions.push(debugEntry);

      if (droppedReason) continue;
      if (!text && reg.label !== 'picture' && reg.label !== 'table') continue;

      const entry: PopulatedRegion = {
        region: reg,
        pageIndex: page.pageIndex,
        items,
        text,
        avgFontSize,
      };

      if (reg.label === 'footnote') {
        keptFootnotes.push({ entry, debugRef: debugEntry });
      } else {
        keptBody.push({ entry, debugRef: debugEntry });
      }
    }

    // 3. Recover unmatched orphan text items (excluding repeating margin lines).
    const filteredOrphans = orphanItems.filter((it) => {
      const inMargin = it.bbox.y0 < page.height * 0.1 || it.bbox.y1 > page.height * 0.9;
      if (!inMargin) return true;
      return !repeatingMargins.has(normalizeMarginSignature(it.text));
    });

    for (const orphanGroup of groupOrphanItems(filteredOrphans)) {
      const text = itemsToDehyphenatedText(orphanGroup.items);
      if (!text) continue;
      const inMargin =
        orphanGroup.bbox.y0 < page.height * 0.1 || orphanGroup.bbox.y1 > page.height * 0.9;
      if (inMargin && repeatingMargins.has(normalizeMarginSignature(text))) continue;

      const avgFontSize =
        orphanGroup.items.reduce((s, it) => s + it.fontSize, 0) / orphanGroup.items.length;
      const syntheticRegion: LayoutRegion = {
        label: 'text',
        score: 0.5,
        bbox: orphanGroup.bbox,
      };
      const debugEntry: OrderedLayoutRegion = { ...syntheticRegion };
      debugRegions.push(debugEntry);
      keptBody.push({
        entry: {
          region: syntheticRegion,
          pageIndex: page.pageIndex,
          items: orphanGroup.items,
          text,
          avgFontSize,
        },
        debugRef: debugEntry,
      });
    }

    // 4. Order main body regions with recursive XY-cut, then append footnotes.
    const orderedBody = orderRegionsXyCut(
      keptBody.map((k) => ({ ...k, bbox: k.entry.region.bbox })),
    );
    const orderedFootnotes = [...keptFootnotes].sort(
      (a, b) => a.entry.region.bbox.y0 - b.entry.region.bbox.y0 || a.entry.region.bbox.x0 - b.entry.region.bbox.x0,
    );

    let orderCounter = 1;
    for (const item of orderedBody) {
      item.debugRef.readingOrder = orderCounter++;
    }
    for (const item of orderedFootnotes) {
      item.debugRef.readingOrder = orderCounter++;
    }

    pagesDebug.push({
      pageIndex: page.pageIndex,
      width: page.width,
      height: page.height,
      imageWidth: page.imageWidth,
      imageHeight: page.imageHeight,
      pagePng: page.pagePng,
      regions: debugRegions,
    });

    // 5. Attach captions to the nearest table or picture on this page.
    const pageBodyEntries = orderedBody.map((b) => b.entry);
    const consumedCaptions = new Set<PopulatedRegion>();
    const visuals = pageBodyEntries.filter(
      (e) => e.region.label === 'table' || e.region.label === 'picture',
    );

    for (const candidate of pageBodyEntries) {
      if (candidate.region.label !== 'caption' || !candidate.text) continue;
      let bestTarget: PopulatedRegion | null = null;
      let bestDist = Infinity;

      const prefersTable = /^(?:table|tabela|tab\.?)\b/i.test(candidate.text);
      const prefersFigure = /^(?:figure|figura|fig\.?)\b/i.test(candidate.text);

      for (const visual of visuals) {
        if (prefersTable && visual.region.label !== 'table') continue;
        if (prefersFigure && visual.region.label !== 'picture') continue;
        if (horizontalOverlapRatio(candidate.region.bbox, visual.region.bbox) < 0.25) continue;
        const dist = verticalDistance(candidate.region.bbox, visual.region.bbox);
        if (dist <= 75 && dist < bestDist) {
          bestDist = dist;
          bestTarget = visual;
        }
      }

      if (bestTarget) {
        bestTarget.caption = bestTarget.caption
          ? `${bestTarget.caption} ${candidate.text}`
          : candidate.text;
        consumedCaptions.add(candidate);
      }
    }

    for (const entry of pageBodyEntries) {
      if (consumedCaptions.has(entry)) continue;
      if (entry.region.label === 'table') {
        entry.tableRows = reconstructTableGrid(entry.items);
      }
      orderedEntriesAllPages.push(entry);
    }

    for (const fn of orderedFootnotes) {
      footnotesAllPages.push(fn.entry);
    }
  }

  // 6. Promote top-of-page-1 largest heading to `title` (H1) if no explicit `title` was detected.
  const hasExplicitTitle = orderedEntriesAllPages.some((e) => e.region.label === 'title');
  if (!hasExplicitTitle) {
    const p1Headings = orderedEntriesAllPages.filter(
      (e) =>
        e.pageIndex === 0 &&
        e.region.label === 'section_header' &&
        e.region.bbox.y0 < (pages[0]?.height ?? 842) * 0.25 &&
        e.avgFontSize >= bodyFontSize * 1.25,
    );
    if (p1Headings.length > 0) {
      p1Headings.sort((a, b) => b.avgFontSize - a.avgFontSize || a.region.bbox.y0 - b.region.bbox.y0);
      p1Headings[0]!.region = { ...p1Headings[0]!.region, label: 'title' };
    }
  }

  // Compute heading font-size rank table for unnumbered section headers.
  const headingFontRanks = Array.from(
    new Set(
      orderedEntriesAllPages
        .filter((e) => e.region.label === 'section_header')
        .map((e) => Math.round(e.avgFontSize * 2) / 2),
    ),
  ).sort((a, b) => b - a);

  // 7. Convert populated entries to Block[], split multi-bullet text regions, and merge split paragraphs.
  // Block IDs are anchored to (pageIndex, y0, x0) so streaming pages 2..N and dropping repeating
  // margin headers never renumbers or shifts existing block/sentence IDs on earlier pages.
  const blocks: Block[] = [];
  const usedBlockIds = new Set<string>();

  const makeStableBlockId = (pageIndex: number, kind: string, bbox: BBox): string => {
    const base = `p${pageIndex}-${kind}-${Math.round(bbox.y0)}-${Math.round(bbox.x0)}`;
    if (!usedBlockIds.has(base)) {
      usedBlockIds.add(base);
      return base;
    }
    let suffix = 2;
    while (usedBlockIds.has(`${base}-${suffix}`)) suffix++;
    const unique = `${base}-${suffix}`;
    usedBlockIds.add(unique);
    return unique;
  };

  const pushEntryAsBlocks = async (entry: PopulatedRegion) => {
    const page = pages.find((p) => p.pageIndex === entry.pageIndex);

    // Split a single `text` box that contains multiple bullet-prefixed visual lines into list_items.
    if (entry.region.label === 'text') {
      const lines = itemsToLines(entry.items);
      const bulletCount = lines.filter((l) => BULLET_LINE_RE.test(l.text)).length;
      if (bulletCount >= 2 || (bulletCount === 1 && lines.length >= 1 && BULLET_LINE_RE.test(lines[0]!.text))) {
        const bulletGroups: Array<{ textLines: string[]; bbox: BBox }> = [];
        for (const l of lines) {
          if (BULLET_LINE_RE.test(l.text) || bulletGroups.length === 0) {
            bulletGroups.push({ textLines: [l.text], bbox: l.bbox });
          } else {
            const g = bulletGroups[bulletGroups.length - 1]!;
            g.textLines.push(l.text);
            g.bbox = unionBBox([g.bbox, l.bbox]);
          }
        }
        for (const bg of bulletGroups) {
          const text = dehyphenateLines(bg.textLines).replace(BULLET_LINE_RE, '').trim();
          if (!text) continue;
          blocks.push({
            id: makeStableBlockId(entry.pageIndex, 'li', bg.bbox),
            type: 'list_item',
            pageIndex: entry.pageIndex,
            bbox: bg.bbox,
            text,
            sentences: [],
          });
        }
        return;
      }
    }

    const type = mapLabelToBlockType(entry.region.label);
    const level =
      type === 'title'
        ? 1
        : type === 'heading'
          ? inferHeadingLevel(entry.text, entry.avgFontSize, headingFontRanks)
          : undefined;

    // Cross-column / cross-page / hyphenated-split paragraph merging.
    const prevBlock = blocks[blocks.length - 1];
    if (
      type === 'paragraph' &&
      prevBlock &&
      prevBlock.type === 'paragraph' &&
      shouldMergeParagraphs(prevBlock.text, entry.text)
    ) {
      prevBlock.text = mergeParagraphTexts(prevBlock.text, entry.text);
      return;
    }

    let croppedImage: Uint8Array | undefined;
    if ((type === 'table' || type === 'figure') && page && cropper) {
      croppedImage = await cropper(page, entry.region.bbox);
    }

    const cleanedText =
      type === 'figure'
        ? entry.caption ?? ''
        : type === 'list_item'
          ? entry.text.replace(BULLET_LINE_RE, '').trim()
          : entry.text;
    const embeddedVisualText =
      type === 'figure' && entry.text.trim() && entry.text.trim() !== (entry.caption ?? '').trim()
        ? entry.text.trim()
        : undefined;

    blocks.push({
      id: makeStableBlockId(entry.pageIndex, type, entry.region.bbox),
      type,
      level,
      pageIndex: entry.pageIndex,
      bbox: entry.region.bbox,
      text: cleanedText,
      caption: entry.caption,
      embeddedVisualText,
      tableRows: entry.tableRows,
      croppedImage,
      sentences: [],
    });
  };

  for (const entry of orderedEntriesAllPages) {
    await pushEntryAsBlocks(entry);
  }
  for (const fn of footnotesAllPages) {
    blocks.push({
      id: makeStableBlockId(fn.pageIndex, 'fn', fn.region.bbox),
      type: 'footnote',
      pageIndex: fn.pageIndex,
      bbox: fn.region.bbox,
      text: fn.text,
      sentences: [],
    });
  }

  // 8. Detect document language and populate Sentence[] on every block.
  const fullTextSample = blocks
    .filter((b) => b.type !== 'figure' && b.type !== 'table')
    .map((b) => b.text)
    .join(' ');
  const language = detectLanguage(fullTextSample || blocks.map((b) => b.caption ?? '').join(' '));

  for (const block of blocks) {
    const sentenceSource =
      block.type === 'figure' || block.type === 'table'
        ? block.caption || ''
        : block.text;
    block.sentences = splitSentences(sentenceSource, language, block.id);
  }

  return {
    language,
    pageCount: totalPageCount,
    processedPages: pages.length,
    blocks,
    pagesDebug,
    analyzerUsed,
    isScanned: false,
  };
}
