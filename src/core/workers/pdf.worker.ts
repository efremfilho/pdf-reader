/**
 * Stateful PDF extraction, rendering, and region-cropping Web Worker.
 * Uses `pdfjs-dist/legacy/build` with a locally bundled worker module (zero CDN).
 */

import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import type { PageOcr } from './page-ocr.ts';
import { hasReadablePdfText, type PdfTextItem } from '../types.ts';
import type { PdfWorkerRequest, PdfWorkerResponse } from '../worker-protocol.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/**
 * OffscreenCanvas-backed CanvasFactory for `pdfjs-dist` inside a Web Worker
 * where `globalThis.document` does not exist. Prevents `DOMCanvasFactory` from
 * crashing with `Cannot read properties of undefined (reading 'createElement')`
 * on PDFs containing transparency groups, SMasks, tiling patterns, or masked images.
 */
class WorkerOffscreenCanvasFactory {
  private readonly enableHWA: boolean;

  constructor({ enableHWA = false }: { enableHWA?: boolean } = {}) {
    this.enableHWA = enableHWA;
  }

  create(width: number, height: number): {
    canvas: OffscreenCanvas;
    context: OffscreenCanvasRenderingContext2D | null;
  } {
    const w = Math.max(1, Math.ceil(width));
    const h = Math.max(1, Math.ceil(height));
    const canvas = new OffscreenCanvas(w, h);
    const context = canvas.getContext('2d', { willReadFrequently: !this.enableHWA });
    return { canvas, context };
  }

  reset(
    canvasAndContext: { canvas: OffscreenCanvas | null; context: OffscreenCanvasRenderingContext2D | null },
    width: number,
    height: number,
  ): void {
    if (!canvasAndContext.canvas) return;
    canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
    canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
  }

  destroy(canvasAndContext: {
    canvas: OffscreenCanvas | null;
    context: OffscreenCanvasRenderingContext2D | null;
  }): void {
    if (!canvasAndContext.canvas) return;
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }

  getNoAlphaContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D | null {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: !this.enableHWA });
  }
}

/**
 * DOM-free FilterFactory matching `pdfjs-dist`'s `BaseFilterFactory` contract
 * so SVG filter/SMask paths never access `document.createElement` in a Worker.
 */
class WorkerNoopFilterFactory {
  addFilter(): string {
    return 'none';
  }
  addHCMFilter(): string {
    return 'none';
  }
  addAlphaFilter(): string {
    return 'none';
  }
  addLuminosityFilter(): string {
    return 'none';
  }
  addKnockoutFilter(): string {
    return 'none';
  }
  addHighlightHCMFilter(): string {
    return 'none';
  }
  addSelectionHCMFilter(): string {
    return 'none';
  }
  addSelectionFilter(): string {
    return 'none';
  }
  createSelectionStyle(): null {
    return null;
  }
  destroy(): void {}
}

const MAX_RENDER_SIDE_PX = 2048;

interface PdfTextContentItem {
  str: string;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
}

function isTextItem(item: unknown): item is PdfTextContentItem {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    typeof (item as PdfTextContentItem).str === 'string' &&
    Array.isArray((item as PdfTextContentItem).transform)
  );
}

let pageOcr: PageOcr | undefined;
let activeTask: PDFDocumentLoadingTask | null = null;
let activePdf: PDFDocumentProxy | null = null;
let lastRenderedPage = -1;
let lastRenderedCanvas: OffscreenCanvas | null = null;
let lastRenderedWidth = 0;
let lastRenderedHeight = 0;

async function closeActivePdf(): Promise<void> {
  await pageOcr?.close();
  pageOcr = undefined;
  lastRenderedPage = -1;
  lastRenderedCanvas = null;
  if (activePdf) {
    try {
      await activePdf.cleanup();
    } catch {
      // ignore cleanup errors on close
    }
    activePdf = null;
  }
  if (activeTask) {
    try {
      await activeTask.destroy();
    } catch {
      // ignore destroy errors on close
    }
    activeTask = null;
  }
}

self.onmessage = async (event: MessageEvent<PdfWorkerRequest>) => {
  const req = event.data;

  try {
    if (req.type === 'pdf:close') {
      await closeActivePdf();
      const res: PdfWorkerResponse = { id: req.id, type: 'pdf:closed' };
      self.postMessage(res);
      return;
    }

    if (req.type === 'pdf:open') {
      await closeActivePdf();
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(req.pdfBytes),
        useSystemFonts: true,
        disableFontFace: true,
        isOffscreenCanvasSupported: true,
        CanvasFactory: WorkerOffscreenCanvasFactory,
        FilterFactory: WorkerNoopFilterFactory,
      } as unknown as Parameters<typeof pdfjsLib.getDocument>[0]) as unknown as PDFDocumentLoadingTask;
      const pdf = await loadingTask.promise;
      activeTask = loadingTask;
      activePdf = pdf;
      const res: PdfWorkerResponse = {
        id: req.id,
        type: 'pdf:opened',
        pageCount: pdf.numPages,
      };
      self.postMessage(res);
      return;
    }

    if (req.type === 'pdf:extract-page') {
      if (!activePdf) {
        throw new Error('No PDF document is open in pdf.worker');
      }
      const t0 = performance.now();
      const pageCount = activePdf.numPages;
      const clampedPage = Math.max(1, Math.min(pageCount, req.pageNumber));
      const page = await activePdf.getPage(clampedPage);

      const baseViewport = page.getViewport({ scale: 1.0 });
      const pageWidth = baseViewport.width;
      const pageHeight = baseViewport.height;

      const textContent = await page.getTextContent();
      const textItems: PdfTextItem[] = [];

      for (const raw of textContent.items) {
        if (!isTextItem(raw)) continue;
        if (!raw.str.trim()) continue;

        const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = raw.transform;
        const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || Math.abs(raw.height) || 10;
        const isVertical = Math.abs(b) > Math.abs(a) * 1.5;

        const ptTopY = pageHeight - f;
        let x0: number;
        let y0: number;
        let x1: number;
        let y1: number;

        if (isVertical) {
          const span = Math.abs(raw.width) || fontSize * raw.str.length * 0.5;
          x0 = Math.max(0, e - fontSize);
          x1 = Math.min(pageWidth, e + fontSize * 0.3);
          y0 = Math.max(0, ptTopY - span);
          y1 = Math.min(pageHeight, ptTopY);
        } else {
          const w = Math.abs(raw.width) || fontSize * raw.str.length * 0.5;
          const h = Math.abs(raw.height) || fontSize;
          x0 = Math.max(0, e);
          x1 = Math.min(pageWidth, e + w);
          y0 = Math.max(0, ptTopY - h);
          y1 = Math.min(pageHeight, ptTopY + h * 0.2);
        }

        // Resolve font style clues from PDF styles table if available.
        const styleEntry = textContent.styles?.[raw.fontName];
        const fontLabel = styleEntry?.fontFamily
          ? `${raw.fontName} ${styleEntry.fontFamily}`
          : raw.fontName;

        textItems.push({
          text: raw.str,
          bbox: { x0, y0, x1, y1 },
          fontName: fontLabel,
          fontSize,
          isVertical,
          hasEOL: raw.hasEOL,
        });
      }

      const imageOnly = !hasReadablePdfText(textItems);
      const ocrAssetUrl = imageOnly ? req.ocrAssetUrl : undefined;
      // Keep scan layout identical when restoring cached OCR at a later visit.
      const effectiveScale = Math.min(
        imageOnly ? Math.max(3, req.scale) : req.scale,
        (imageOnly ? 3072 : MAX_RENDER_SIDE_PX) / Math.max(1, pageWidth, pageHeight),
      );
      const renderViewport = page.getViewport({ scale: effectiveScale });
      const imageWidth = Math.max(1, Math.round(renderViewport.width));
      const imageHeight = Math.max(1, Math.round(renderViewport.height));
      // The geometric analyzer uses text coordinates. Skip the full-page
      // bitmap when neither OCR, layout preview nor the neural model needs it.
      // A later request for a figure can render it in pdf:crop-regions.
      if (req.includeRgba === false && !req.includePng && (!imageOnly || !req.ocrAssetUrl)) {
        page.cleanup();
        const response: PdfWorkerResponse = {
          id: req.id, type: 'pdf:page-extracted', pageCount, pageIndex: clampedPage - 1,
          width: pageWidth, height: pageHeight, imageWidth, imageHeight, textItems,
          elapsedMs: performance.now() - t0,
        };
        self.postMessage(response);
        return;
      }
      const canvas = new OffscreenCanvas(imageWidth, imageHeight);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        throw new Error('Failed to acquire 2D context on OffscreenCanvas');
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, imageWidth, imageHeight);

      await page.render({
        canvas: null,
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport: renderViewport,
      }).promise;

      let ocrStatus: 'recognized' | 'failed' | undefined;
      if (ocrAssetUrl) {
        const progress = (percent: number) => {
          const msg: PdfWorkerResponse = { id: req.id, idRef: req.id, type: 'progress', progress: { stage: 'ocr', percent } };
          self.postMessage(msg);
        };
        progress(0);
        try {
          if (!pageOcr) {
            const { PageOcr } = await import('./page-ocr.ts');
            pageOcr = new PageOcr(ocrAssetUrl);
          }
          const items = await pageOcr.recognize(canvas, pageWidth, pageHeight, progress);
          textItems.length = 0;
          for (const item of items) textItems.push(item);
          ocrStatus = 'recognized';
        } catch (error) {
          console.warn('PDF OCR failed on page', clampedPage, error);
          ocrStatus = 'failed';
        }
      }
      const rgbaBuffer = req.includeRgba === false
        ? undefined
        : ctx.getImageData(0, 0, imageWidth, imageHeight).data.buffer;

      // Retain the latest page canvas briefly so immediate region crops avoid re-rendering.
      lastRenderedPage = clampedPage;
      lastRenderedCanvas = canvas;
      lastRenderedWidth = pageWidth;
      lastRenderedHeight = pageHeight;

      let pagePngBuffer: ArrayBuffer | undefined;
      if (req.includePng) {
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        pagePngBuffer = await blob.arrayBuffer();
      }

      page.cleanup();

      const transfer: Transferable[] = rgbaBuffer ? [rgbaBuffer] : [];
      if (pagePngBuffer) transfer.push(pagePngBuffer);

      const response: PdfWorkerResponse = {
        id: req.id,
        type: 'pdf:page-extracted',
        pageCount,
        pageIndex: clampedPage - 1,
        width: pageWidth,
        height: pageHeight,
        textItems,
        ocrStatus,
        imageWidth,
        imageHeight,
        rgba: rgbaBuffer,
        pagePng: pagePngBuffer,
        elapsedMs: performance.now() - t0,
      };

      self.postMessage(response, transfer);
      return;
    }

    if (req.type === 'pdf:crop-regions') {
      if (!activePdf) {
        throw new Error('No PDF document is open in pdf.worker');
      }

      let srcCanvas = lastRenderedCanvas;
      let pageWidth = lastRenderedWidth;
      let pageHeight = lastRenderedHeight;

      if (!srcCanvas || lastRenderedPage !== req.pageNumber) {
        const page = await activePdf.getPage(req.pageNumber);
        const baseViewport = page.getViewport({ scale: 1.0 });
        pageWidth = baseViewport.width;
        pageHeight = baseViewport.height;
        const effectiveScale = Math.min(
          req.scale,
          MAX_RENDER_SIDE_PX / Math.max(1, pageWidth, pageHeight),
        );
        const renderViewport = page.getViewport({ scale: effectiveScale });
        srcCanvas = new OffscreenCanvas(
          Math.max(1, Math.round(renderViewport.width)),
          Math.max(1, Math.round(renderViewport.height)),
        );
        const ctx = srcCanvas.getContext('2d');
        if (!ctx) throw new Error('Failed to create OffscreenCanvas context for cropping');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);
        await page.render({
          canvas: null,
          canvasContext: ctx as unknown as CanvasRenderingContext2D,
          viewport: renderViewport,
        }).promise;
        page.cleanup();
        lastRenderedPage = req.pageNumber;
        lastRenderedCanvas = srcCanvas;
        lastRenderedWidth = pageWidth;
        lastRenderedHeight = pageHeight;
      }

      const sx = srcCanvas.width / pageWidth;
      const sy = srcCanvas.height / pageHeight;
      const crops: Array<{ key: string; png: ArrayBuffer }> = [];
      const transfer: Transferable[] = [];

      for (const { key, bbox } of req.boxes) {
        const pad = 4;
        const px0 = Math.max(0, Math.floor(bbox.x0 * sx - pad));
        const py0 = Math.max(0, Math.floor(bbox.y0 * sy - pad));
        const px1 = Math.min(srcCanvas.width, Math.ceil(bbox.x1 * sx + pad));
        const py1 = Math.min(srcCanvas.height, Math.ceil(bbox.y1 * sy + pad));
        const cw = Math.max(1, px1 - px0);
        const ch = Math.max(1, py1 - py0);

        const cropCanvas = new OffscreenCanvas(cw, ch);
        const cropCtx = cropCanvas.getContext('2d');
        if (!cropCtx) continue;
        cropCtx.drawImage(srcCanvas, px0, py0, cw, ch, 0, 0, cw, ch);
        const blob = await cropCanvas.convertToBlob({ type: 'image/png' });
        const buf = await blob.arrayBuffer();
        crops.push({ key, png: buf });
        transfer.push(buf);
      }

      const res: PdfWorkerResponse = {
        id: req.id,
        type: 'pdf:crops-ready',
        crops,
      };
      self.postMessage(res, transfer);
    }
  } catch (err) {
    const response: PdfWorkerResponse = {
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
