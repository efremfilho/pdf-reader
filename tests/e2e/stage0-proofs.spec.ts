import { expect, test } from '@playwright/test';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-eu-1.huggingface.co',
]);

function isAllowedUrl(urlString: string): boolean {
  if (urlString.startsWith('blob:') || urlString.startsWith('data:')) return true;
  const u = new URL(urlString);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return true;
  if (ALLOWED_EXTERNAL_HOSTS.has(u.hostname)) return true;
  if (u.hostname.endsWith('.hf.co') || u.hostname.endsWith('.huggingface.co')) return true;
  return false;
}

test('Stage 0 proofs run in browser (WASM), use zero external JS/WASM, and leave zero document storage', async ({
  page,
}) => {
  const unexpectedRequests: string[] = [];
  const externalScriptsOrWasm: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(err.message);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!isAllowedUrl(url)) {
      unexpectedRequests.push(`${req.resourceType()} ${url}`);
    }
    if (
      (req.resourceType() === 'script' || url.includes('.wasm')) &&
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('http://localhost') &&
      !url.startsWith('blob:')
    ) {
      externalScriptsOrWasm.push(`${req.resourceType()} ${url}`);
    }
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');

  // Force WASM backend for deterministic smoke verification.
  await page.getByTestId('backend-select').selectOption('wasm');

  // Load synthetic English 2-column fixture.
  await page.getByTestId('load-en-2col').click();
  await expect(page.getByTestId('run-pdf')).toBeEnabled();

  // Proof 1: pdf.js worker
  await page.getByTestId('run-pdf').click();
  await expect(page.getByTestId('proof-pdf-result')).toBeVisible({ timeout: 30_000 });
  const pdfText = await page.getByTestId('proof-pdf-result').innerText();
  expect(pdfText).toContain('3'); // 3 pages

  // Verify the rendered canvas actually contains non-white pixels (not blank/garbled).
  const nonWhitePixels = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.page-canvas') as HTMLCanvasElement | null;
    if (!canvas) return 0;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! < 245 || data[i + 1]! < 245 || data[i + 2]! < 245) count++;
    }
    return count;
  });
  expect(nonWhitePixels).toBeGreaterThan(2000);

  // Proof 2: Heron layout (int8 on WASM)
  await page.getByTestId('run-heron').click();
  await expect(page.getByTestId('proof-heron-result')).toBeVisible({ timeout: 120_000 });
  const heronText = await page.getByTestId('proof-heron-result').innerText();
  expect(heronText).toContain('wasm (int8)');

  // Proof 3: Supertonic 3 (PT + EN on WASM)
  await page.getByTestId('run-tts').click();
  await expect(page.getByTestId('proof-tts-result')).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId('tts-sample-pt')).toBeVisible();
  await expect(page.getByTestId('tts-sample-en')).toBeVisible();

  const audioCheck = await page.evaluate(async () => {
    const audios = Array.from(document.querySelectorAll('audio'));
    const results: Array<{ src: string; size: number }> = [];
    for (const a of audios) {
      const res = await fetch(a.src);
      const buf = await res.arrayBuffer();
      results.push({ src: a.src, size: buf.byteLength });
    }
    return results;
  });
  expect(audioCheck).toHaveLength(2);
  expect(audioCheck[0]!.size).toBeGreaterThan(20_000);
  expect(audioCheck[1]!.size).toBeGreaterThan(20_000);

  // Close document and verify zero document storage residue.
  await page.getByRole('button', { name: /Close document|Fechar documento/i }).click();
  const storageCheck = await page.evaluate(async () => {
    const lsKeys = Object.keys(localStorage);
    const ssKeys = Object.keys(sessionStorage);
    const dbs = indexedDB.databases ? await indexedDB.databases() : [];
    const cacheNames = typeof caches !== 'undefined' ? await caches.keys() : [];
    const docUrlsInCache: string[] = [];
    for (const name of cacheNames) {
      const c = await caches.open(name);
      for (const req of await c.keys()) {
        if (req.url.endsWith('.pdf') || req.url.startsWith('blob:')) {
          docUrlsInCache.push(req.url);
        }
      }
    }
    return { lsKeys, ssKeys, dbNames: dbs.map((d) => d.name), docUrlsInCache };
  });

  expect(storageCheck.lsKeys).toEqual([]);
  expect(storageCheck.ssKeys).toEqual([]);
  expect(storageCheck.dbNames).toEqual([]);
  expect(storageCheck.docUrlsInCache).toEqual([]);
  expect(externalScriptsOrWasm).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
