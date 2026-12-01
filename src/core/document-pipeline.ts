/**
 * Incremental page-by-page document pipeline orchestrator.
 * Publishes an updated `Doc` as soon as Page 1 is ready and refines cross-page
 * cleanup (headers/footers, paragraph merging) as subsequent pages arrive.
 */

import type { DocumentSource } from './document-source.ts';
import type {
  BBox,
  Doc,
  LayoutAnalyzer,
  LayoutRegion,
  PageExtract,
} from './types.ts';
import { assembleDocument, type RegionCropper } from './layout/pipeline.ts';

export interface PdfExtractionAdapter {
  open(bytes: Uint8Array): Promise<number>;
  extractPage(pageNumber: number, scale: number, includePng: boolean): Promise<PageExtract>;
  cropRegions(
    pageNumber: number,
    scale: number,
    boxes: Array<{ key: string; bbox: BBox }>,
  ): Promise<Map<string, Uint8Array>>;
  close(): Promise<void>;
}

export interface DocumentPipelineCallbacks {
  onPageReady: (doc: Doc) => void;
  onPageProgress?: (donePages: number, totalPages: number) => void;
  onStatus?: (message: string) => void;
}

export interface DocumentPipelineOptions {
  renderScale?: number;
  includePagePng?: boolean;
  /** Skip intermediate O(N^2) document re-assemblies when waiting for full document scan upfront. */
  deferFinalAssembly?: boolean;
  signal?: AbortSignal;
}

function cropKey(pageIndex: number, bbox: BBox): string {
  return `${pageIndex}:${Math.round(bbox.x0)},${Math.round(bbox.y0)},${Math.round(bbox.x1)},${Math.round(bbox.y1)}`;
}

/**
 * Processes a `DocumentSource` page by page using the given `PdfExtractionAdapter`
 * and `LayoutAnalyzer`. Releases raw RGBA buffers right after each page is analyzed
 * so memory stays bounded on large PDFs.
 */
export async function runIncrementalDocumentPipeline(
  source: DocumentSource,
  pdf: PdfExtractionAdapter,
  analyzer: LayoutAnalyzer,
  callbacks: DocumentPipelineCallbacks,
  options: DocumentPipelineOptions = {},
): Promise<Doc> {
  const renderScale = options.renderScale ?? 2.0;
  const includePagePng = options.includePagePng ?? true;
  const deferFinalAssembly = options.deferFinalAssembly ?? false;
  const signal = options.signal;

  const bytes = await source.readBytes();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const pageCount = await pdf.open(bytes);
  // For large books/reports (> 20 pages), cap rasterization scale to 1.25x (still > Heron's
  // 640x640 input) and skip storing debug full-page PNGs to save ~3x scan time and ~50 MB RAM.
  const effectiveScale = pageCount > 20 ? Math.min(renderScale, 1.25) : renderScale;
  const effectiveIncludePng = pageCount > 20 ? false : includePagePng;

  const pages: PageExtract[] = [];
  const regionsPerPage: LayoutRegion[][] = [];
  const cropCache = new Map<string, Uint8Array>();

  const cropper: RegionCropper = async (page, bbox) => cropCache.get(cropKey(page.pageIndex, bbox));

  let latestDoc: Doc = {
    language: 'en',
    pageCount,
    processedPages: 0,
    blocks: [],
    pagesDebug: [],
    analyzerUsed: analyzer.id,
    isScanned: false,
  };

  try {
    let lastEmitTime = 0;
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      callbacks.onStatus?.(`Extracting page ${pageNumber} of ${pageCount}…`);
      const extracted = await pdf.extractPage(pageNumber, effectiveScale, effectiveIncludePng);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      callbacks.onStatus?.(`Analyzing layout on page ${pageNumber} of ${pageCount}…`);
      pages.push(extracted);
      const regions = await analyzer.analyzePage(extracted, pages);
      regionsPerPage.push(regions);

      // Immediately crop table & figure regions while the worker still holds this page's canvas.
      const visualBoxes = regions
        .filter((r) => r.label === 'table' || r.label === 'picture')
        .map((r) => ({ key: cropKey(extracted.pageIndex, r.bbox), bbox: r.bbox }));

      if (visualBoxes.length > 0) {
        const crops = await pdf.cropRegions(pageNumber, effectiveScale, visualBoxes);
        for (const [k, png] of crops) {
          cropCache.set(k, png);
        }
      }

      // Free the heavy uncompressed RGBA buffer once layout detection and cropping are complete.
      extracted.rgba = undefined;
      callbacks.onPageProgress?.(pageNumber, pageCount);

      const scannedStop =
        pages.reduce((sum, p) => sum + p.textItems.reduce((s, it) => s + it.text.trim().length, 0), 0) < 20 &&
        pageNumber >= Math.min(pageCount, 3);

      const now = performance.now();
      const shouldEmit = deferFinalAssembly
        ? pageNumber === pageCount || scannedStop
        : pageNumber <= 2 ||
          pageNumber === pageCount ||
          scannedStop ||
          now - lastEmitTime >= 500;

      if (shouldEmit) {
        latestDoc = await assembleDocument(
          pages,
          regionsPerPage,
          pageCount,
          analyzer.id,
          cropper,
        );
        lastEmitTime = performance.now();
        callbacks.onPageReady(latestDoc);

        if (latestDoc.isScanned && pageNumber >= Math.min(pageCount, 3)) {
          break;
        }
      }
    }
  } finally {
    await pdf.close().catch(() => {});
  }

  return latestDoc;
}
