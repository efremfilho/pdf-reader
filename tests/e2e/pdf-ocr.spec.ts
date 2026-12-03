import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

const scannedText = 'A educação transforma o coração.';
const nativeText = 'Página digital com texto selecionável.';

async function makeScan(page: Page, mixed: boolean, leadingBlankPages = mixed ? 3 : 0) {
  const png = await page.evaluate(text => {
    const canvas = document.createElement('canvas');
    canvas.width = 1100;
    canvas.height = 420;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    ctx.font = '40px Arial';
    ctx.fillText(text, 75, 180);
    return canvas.toDataURL('image/png');
  }, scannedText);

  const pdf = await PDFDocument.create();
  for (let i = 0; i < leadingBlankPages; i++) pdf.addPage([550, 210]);
  const image = await pdf.embedPng(png);
  pdf.addPage([550, 210]).drawImage(image, { x: 0, y: 0, width: 550, height: 210 });
  if (mixed) pdf.addPage([550, 210]).drawText(nativeText, { x: 35, y: 100, size: 15 });
  return { name: 'leitura.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

async function openReader(page: Page) {
  await page.goto('/');
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
}

test('short digital text stays readable without loading OCR', async ({ page, context }) => {
  await openReader(page);
  const requests: string[] = [];
  await context.route('**/ocr/**', route => {
    requests.push(route.request().url());
    return route.abort();
  });
  const pdf = await PDFDocument.create();
  pdf.addPage([550, 210]).drawText('Olá!', { x: 60, y: 100, size: 15 });
  await page.getByTestId('file-input').setInputFiles({
    name: 'curto.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.getByTestId('reader-view')).toContainText('Olá!');
  expect(requests).toEqual([]);
});

test('recognizes a Portuguese scan locally and restores its text without OCR after refresh', async ({ page, context }) => {
  await openReader(page);
  const requests: string[] = [];
  context.on('request', req => { if (req.url().includes('/ocr/')) requests.push(req.url()); });
  await page.getByTestId('file-input').setInputFiles(await makeScan(page, false));
  await expect(page.getByTestId('reader-view')).toContainText(scannedText, { timeout: 30000 });
  await expect(page.getByTestId('player-play-pause')).toBeEnabled();
  expect(requests.some(url => url.endsWith('/por.traineddata.gz'))).toBe(true);
  expect(requests.every(url => new URL(url).origin === new URL(page.url()).origin)).toBe(true);

  requests.length = 0;
  await context.route('**/ocr/**', route => route.abort());
  await page.reload();
  await expect(page.getByTestId('reader-view')).toContainText(scannedText);
  expect(requests).toEqual([]);
});

test('handles blank pages, a scan and native text in one PDF without duplicating native text', async ({ page }) => {
  await openReader(page);
  await page.getByTestId('file-input').setInputFiles(await makeScan(page, true));
  const reader = page.getByTestId('reader-view');
  await expect(reader).toContainText(scannedText, { timeout: 30000 });
  await expect(reader.getByText(nativeText, { exact: true })).toHaveCount(1);
  const cachedPages = await page.evaluate(() => new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = indexedDB.open('pdf-reader-session');
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('snapshot').objectStore('snapshot').getAllKeys(IDBKeyRange.bound(1, Number.MAX_SAFE_INTEGER));
      read.onsuccess = () => { db.close(); resolve(read.result); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
    request.onerror = () => reject(request.error);
  }));
  expect(cachedPages).toEqual([1, 2, 3, 4]);
});

test('preserves native text when the OCR model cannot load and retries failed scans on reload', async ({ page, context }) => {
  await openReader(page);
  await context.route('**/por.traineddata.gz', route => route.abort());
  await page.getByTestId('file-input').setInputFiles(await makeScan(page, true));
  await expect(page.getByTestId('reader-view')).toContainText(nativeText, { timeout: 20000 });
  await expect(page.getByText(/OCR could not process|Falha no OCR/)).toBeVisible();
  await context.unroute('**/por.traineddata.gz');
  await page.reload();
  await expect(page.getByTestId('reader-view')).toContainText(scannedText, { timeout: 30000 });
});

test('keeps completed OCR pages when refreshed during extraction', async ({ page, context }) => {
  await openReader(page);
  // Hold page two so the reload happens after the first checkpoint and before the final assembly.
  await page.evaluate(() => {
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(post, worker, args) {
        if (args[0]?.type === 'pdf:extract-page' && args[0].pageNumber === 2) {
          document.documentElement.dataset.awaitingPageTwo = 'true';
          return;
        }
        return Reflect.apply(post, worker, args);
      },
    });
  });
  await page.getByTestId('file-input').setInputFiles(await makeScan(page, true, 0));
  await expect(page.locator('html')).toHaveAttribute('data-awaiting-page-two', 'true', { timeout: 30000 });
  await context.route('**/ocr/**', route => route.abort());
  await page.reload();
  const reader = page.getByTestId('reader-view');
  await expect(reader).toContainText(scannedText);
  await expect(reader).toContainText(nativeText);
});

test('cancelling OCR during model loading clears the unfinished session', async ({ page, context }) => {
  await openReader(page);
  const pending = context.waitForEvent('request', req => req.url().endsWith('/por.traineddata.gz'));
  await context.route('**/por.traineddata.gz', () => {});
  await page.getByTestId('file-input').setInputFiles(await makeScan(page, false));
  await pending;
  await page.getByTestId('cancel-loading').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('empty-screen')).toBeVisible();
  await expect(page.getByTestId('session-recovery-card')).toHaveCount(0);
  await page.getByTestId('file-input').setInputFiles({
    name: 'novo.txt', mimeType: 'text/plain', buffer: Buffer.from('Um novo documento.'),
  });
  await expect(page.getByTestId('reader-view')).toContainText('Um novo documento.');
});

test('upgrades a saved scan from the original session format', async ({ page, context }) => {
  await openReader(page);
  const scan = await makeScan(page, false);
  await page.evaluate(bytes => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('pdf-reader-session', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('snapshot');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('snapshot', 'readwrite');
      tx.objectStore('snapshot').put({
        name: 'anterior.pdf', size: bytes.length, pdfBytes: new Uint8Array(bytes).buffer,
        analyzerMode: 'heuristic', sentenceIndex: 0, pageNumber: 1, totalPages: 1,
        totalSentences: 0, savedAt: Date.now(),
      }, 'latest');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
    open.onerror = () => reject(open.error);
  }), Array.from(scan.buffer));
  await page.reload();
  await expect(page.getByTestId('reader-view')).toContainText(scannedText);
  await context.route('**/ocr/**', route => route.abort());
  await page.reload();
  await expect(page.getByTestId('reader-view')).toContainText(scannedText);
});
