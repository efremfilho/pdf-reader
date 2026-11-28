/**
 * Isolated PDF extraction & rendering worker (Stage 0 Proof 1).
 * Uses `pdfjs-dist` with a locally bundled worker module (zero CDN fetches)
 * to extract text items with PDF-point bounding boxes and render pages to
 * `OffscreenCanvas`.
 */

import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PdfTextItem } from '../types.ts';
import type { PdfWorkerRequest, PdfWorkerResponse } from '../worker-protocol.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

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

self.onmessage = async (event: MessageEvent<PdfWorkerRequest>) => {
  const req = event.data;
  if (req.type !== 'pdf:extract-page') return;

  const t0 = performance.now();
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(req.pdfBytes),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const pdf = await loadingTask.promise;
    const pageCount = pdf.numPages;
    const clampedPage = Math.max(1, Math.min(pageCount, req.pageNumber));
    const page = await pdf.getPage(clampedPage);

    const baseViewport = page.getViewport({ scale: 1.0 });
    const pageWidth = baseViewport.width;
    const pageHeight = baseViewport.height;

    const textContent = await page.getTextContent();
    const textItems: PdfTextItem[] = [];

    for (const raw of textContent.items) {
      if (!isTextItem(raw)) continue;
      if (!raw.str.trim()) continue;

      // PDF transform [a, b, c, d, e, f] in bottom-left PDF user coordinates.
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = raw.transform;
      const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || Math.abs(raw.height) || 10;
      const isVertical = Math.abs(b) > Math.abs(a) * 1.5;

      // Convert to top-left origin PDF point coordinates.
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

      textItems.push({
        text: raw.str,
        bbox: { x0, y0, x1, y1 },
        fontName: raw.fontName,
        fontSize,
        isVertical,
        hasEOL: raw.hasEOL,
      });
    }

    const renderViewport = page.getViewport({ scale: req.scale });
    const imageWidth = Math.max(1, Math.round(renderViewport.width));
    const imageHeight = Math.max(1, Math.round(renderViewport.height));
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

    const imageData = ctx.getImageData(0, 0, imageWidth, imageHeight);
    const rgbaBuffer = imageData.data.buffer;

    await pdf.cleanup();
    await loadingTask.destroy();

    const response: PdfWorkerResponse = {
      id: req.id,
      type: 'pdf:page-extracted',
      pageCount,
      pageIndex: clampedPage - 1,
      width: pageWidth,
      height: pageHeight,
      textItems,
      imageWidth,
      imageHeight,
      rgba: rgbaBuffer,
      elapsedMs: performance.now() - t0,
    };

    self.postMessage(response, [rgbaBuffer]);
  } catch (err) {
    const response: PdfWorkerResponse = {
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
