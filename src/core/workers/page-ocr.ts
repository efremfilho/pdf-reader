import { createWorker, OEM, PSM, type Worker as OcrWorker } from 'tesseract.js';
import type { PdfTextItem } from '../types.ts';

/** One Portuguese recognizer per open PDF. The enclosing PDF worker owns its lifetime. */
export class PageOcr {
  private readonly ready: Promise<OcrWorker>;
  private onProgress?: (percent: number) => void;

  constructor(assetUrl: string) {
    // Tesseract 6 reports some model initialization failures only to errorHandler.
    this.ready = new Promise<OcrWorker>((resolve, reject) => {
      createWorker('por', OEM.LSTM_ONLY, {
        workerPath: new URL('worker.min.js', assetUrl).href,
        corePath: assetUrl,
        langPath: assetUrl,
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: message => {
          if (message.status === 'recognizing text') this.onProgress?.(Math.round(message.progress * 100));
        },
        errorHandler: reject,
      }).then(async worker => {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
        return worker;
      }).then(resolve, reject);
    });
  }

  async recognize(canvas: OffscreenCanvas, width: number, height: number, onProgress: (percent: number) => void): Promise<PdfTextItem[]> {
    this.onProgress = onProgress;
    const worker = await this.ready;
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    const sx = width / canvas.width;
    const sy = height / canvas.height;
    const items: PdfTextItem[] = [];
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          const fontSize = Math.max(1, (line.bbox.y1 - line.bbox.y0) * sy);
          for (const [i, word] of line.words.entries()) {
            const { x0, y0, x1, y1 } = word.bbox;
            if (!word.text.trim() || x1 <= x0 || y1 <= y0) continue;
            items.push({
              text: word.text.trim(), bbox: { x0: x0 * sx, y0: y0 * sy, x1: x1 * sx, y1: y1 * sy },
              fontName: 'OCR', fontSize, isVertical: false, hasEOL: i === line.words.length - 1,
            });
          }
        }
      }
    }
    return items;
  }

  async close(): Promise<void> {
    const worker = await this.ready.catch(() => null);
    await worker?.terminate();
  }
}
