/**
 * DOM-free core data model shared across PDF extraction, layout analysis,
 * Markdown export, synchronized reading, and audio export.
 */

export type ExecutionBackend = 'webgpu' | 'wasm';
export type LayoutAnalyzerMode = 'heron' | 'heuristic';

/** Axis-aligned bounding box in top-left PDF point coordinates. */
export interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The 17 canonical Docling Heron layout classes. */
export const HERON_LABELS = [
  'caption',
  'footnote',
  'formula',
  'list_item',
  'page_footer',
  'page_header',
  'picture',
  'section_header',
  'table',
  'text',
  'title',
  'document_index',
  'code',
  'checkbox_selected',
  'checkbox_unselected',
  'form',
  'key_value_region',
] as const;

export type LayoutLabel = (typeof HERON_LABELS)[number];

export interface LayoutRegion {
  label: LayoutLabel;
  score: number;
  bbox: BBox;
}

export type DroppedRegionReason =
  | 'page_header'
  | 'page_footer'
  | 'margin_repeat'
  | 'vertical_margin';

export interface OrderedLayoutRegion extends LayoutRegion {
  /** 1-based reading order index for kept regions; undefined if dropped. */
  readingOrder?: number;
  droppedReason?: DroppedRegionReason;
}

export interface PdfTextItem {
  text: string;
  bbox: BBox;
  fontName: string;
  fontSize: number;
  /** True when text orientation is vertical (e.g. arXiv side margin stamp). */
  isVertical: boolean;
  hasEOL: boolean;
}

/** Successful OCR results, including empty pages, keyed by 1-based PDF page number. */
export type OcrPages = Record<number, PdfTextItem[]>;

export function hasReadablePdfText(items: PdfTextItem[]): boolean {
  return items.some(item => /[\p{L}\p{N}]/u.test(item.text));
}

export interface PageExtract {
  ocrStatus?: 'recognized' | 'failed';
  pageIndex: number;
  width: number;
  height: number;
  textItems: PdfTextItem[];
  renderScale: number;
  imageWidth: number;
  imageHeight: number;
  /** RGBA pixel buffer from rendered page canvas (present in browser worker pipeline). */
  rgba?: Uint8ClampedArray;
  /** Compressed PNG preview of the rendered page for the Layout debug view. */
  pagePng?: Uint8Array;
}

export interface PageLayoutDebug {
  pageIndex: number;
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  pagePng?: Uint8Array;
  regions: OrderedLayoutRegion[];
}

export interface LayoutAnalyzer {
  readonly id: LayoutAnalyzerMode;
  analyzePage(page: PageExtract, contextPages?: PageExtract[]): Promise<LayoutRegion[]>;
}

export type BlockType =
  | 'title'
  | 'heading'
  | 'paragraph'
  | 'list_item'
  | 'table'
  | 'figure'
  | 'footnote'
  | 'formula'
  | 'code';

export interface WordSpan {
  text: string;
  charStart: number;
  charEnd: number;
  startSec?: number;
  endSec?: number;
}

export interface Sentence {
  id: string;
  displayText: string;
  spokenText: string;
  words: WordSpan[];
  durationSec?: number;
}

export interface Block {
  id: string;
  type: BlockType;
  level?: number;
  pageIndex: number;
  bbox: BBox;
  text: string;
  caption?: string;
  /** Optional embedded PDF vector text extracted inside a figure/chart bounding box. */
  embeddedVisualText?: string;
  tableRows?: string[][];
  croppedImage?: Uint8Array;
  summary?: string;
  sentences: Sentence[];
}

export interface Doc {
  language: 'pt' | 'en';
  pageCount: number;
  processedPages: number;
  blocks: Block[];
  pagesDebug: PageLayoutDebug[];
  analyzerUsed: LayoutAnalyzerMode | 'native';
  isScanned: boolean;
}
