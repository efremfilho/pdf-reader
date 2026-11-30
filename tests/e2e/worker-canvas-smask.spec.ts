import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

/** Generates a tiny 8x8 RGBA PNG with semi-transparent pixels (forces PDF /SMask!). */
function makeTransparentPng(): Uint8Array {
  const w = 8;
  const h = 8;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = 0; // filter None
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      raw[p] = 30;
      raw[p + 1] = 120;
      raw[p + 2] = 220;
      raw[p + 3] = 128; // 50% alpha -> forces pdf.js SMask / CanvasFactory.create()!
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Uint8Array(
    Buffer.concat([
      sig,
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

test('pdf.worker handles broadsheet PDFs with RGBA SMask transparency without document.createElement errors', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));

  const pdf = await PDFDocument.create();
  // Broadsheet newspaper page (900 x 1400 pt) + RGBA PNG (/SMask) + transparency opacity
  const p = pdf.addPage([900, 1400]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const png = await pdf.embedPng(makeTransparentPng());
  p.drawImage(png, { x: 80, y: 980, width: 240, height: 180, opacity: 0.75 });
  p.drawText('Jornal Regional — Edicao Especial', { x: 80, y: 1280, size: 28, font });
  p.drawText(
    'Esta pagina testa imagens com canal alfa e transparencia dentro do Web Worker sem depender do DOM.',
    { x: 80, y: 900, size: 14, font },
  );
  const bytes = await pdf.save();

  await page.setViewportSize({ width: 400, height: 823 });
  await page.goto('/');
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('file-input').setInputFiles({
    name: 'broadsheet-smask.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(bytes),
  });

  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('reader-view')).toContainText('Jornal Regional');
  await expect(page.getByTestId('error-msg')).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});
