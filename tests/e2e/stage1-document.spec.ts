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

test('Stage 1 document pipeline (Heuristic + Heron WASM), Layout view, Scanned PDF, and zero-storage privacy at 360px', async ({
  page,
}) => {
  const unexpectedRequests: string[] = [];
  const externalScriptsOrWasm: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (!isAllowedUrl(url)) unexpectedRequests.push(`${req.resourceType()} ${url}`);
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

  // 1) Heuristic analyzer on 3-column English PDF
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('sample-en-3col').click();
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('doc-status')).toContainText('2');

  const threeColText = await page.getByTestId('reader-view').innerText();
  expect(threeColText).not.toContain('Three-Column Technical Bulletin');
  expect(threeColText).not.toContain('Page 1 of 2');
  expect(threeColText.indexOf('1. Column One')).toBeLessThan(threeColText.indexOf('2. Column Two'));
  expect(threeColText.indexOf('2. Column Two')).toBeLessThan(threeColText.indexOf('3. Column Three'));

  // 2) Close via side drawer and check scanned PDF detection
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('close-doc').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();
  await page.getByTestId('sample-scanned').click();
  await expect(page.getByTestId('scanned-notice')).toBeVisible({ timeout: 20_000 });

  // 3) Close and run full Heron AI (ONNX int8 on WASM) + unified voice prewarm on 2-column 3-page English article
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('close-doc').click();
  await page.getByTestId('empty-analyzer-select').selectOption('heron');
  await page.getByTestId('sample-en-2col').click();

  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 240_000 });
  await expect(page.getByTestId('doc-status')).toContainText('heron', { timeout: 30_000 });

  const heronReaderText = await page.getByTestId('reader-view').innerText();
  expect(heronReaderText).not.toContain('Proceedings of Browser ML Systems');
  expect(heronReaderText).not.toContain('Page 1 of 3');
  expect(heronReaderText).not.toContain('arXiv:2611.04201v1');
  expect(heronReaderText).toContain('our architectural design');
  expect(heronReaderText).toContain('cross-column merging can be verified accurately');

  const heronMarkers = [
    'Neural Reading Order',
    '1. Introduction',
    '2. Layout Pipeline',
    '2.1 Visual Elements',
    '3. Speech Synchronization',
    '4. Privacy Guarantees',
    '5. Future Extension Architecture',
    '6. Summary',
  ];
  let prevIdx = -1;
  for (const m of heronMarkers) {
    const idx = heronReaderText.indexOf(m);
    expect(idx, `Heron reading order marker missing/misordered: ${m}`).toBeGreaterThan(prevIdx);
    prevIdx = idx;
  }

  // Verify cropped table & figure images rendered in place.
  const cropCount = await page.locator('img.visual-crop').count();
  expect(cropCount).toBeGreaterThanOrEqual(2);

  // Switch to Layout view via side drawer and verify canvas + reading-order badges.
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('tab-layout').click();
  await expect(page.getByTestId('layout-view')).toBeVisible();
  await expect(page.getByTestId('layout-region-list')).toContainText('#1');

  // Verify Copy Markdown works from side drawer.
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('copy-markdown').click();
  await expect(page.getByTestId('copy-markdown')).toContainText(/Copied|Copiado/);

  // Close document and assert ZERO document data remains in any browser storage.
  await page.getByTestId('close-doc').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();

  const storageCheck = await page.evaluate(async () => {
    const lsEntries = Object.keys(localStorage).map((k) => [k, localStorage.getItem(k) ?? '']);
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
    return { lsEntries, ssKeys, dbNames: dbs.map((d) => d.name), docUrlsInCache };
  });

  // Only small UI/playback preferences (`pdf-reader:prefs`) may exist; zero document data anywhere.
  for (const [key, val] of storageCheck.lsEntries) {
    expect(key).toBe('pdf-reader:prefs');
    expect(val).not.toContain('synthetic-');
    expect(val).not.toContain('.pdf');
    expect(val).not.toContain('Neural Reading Order');
  }
  expect(storageCheck.ssKeys).toEqual([]);
  expect(storageCheck.dbNames).toEqual([]);
  expect(storageCheck.docUrlsInCache).toEqual([]);
  expect(externalScriptsOrWasm).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
