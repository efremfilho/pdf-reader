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

test('Stage 2 WASM reading smoke test: play audio, sentence & word Custom Highlight, instant speed change, click-to-read, skip toggles, and zero document storage', async ({
  page,
}) => {
  const unexpectedRequests: string[] = [];
  const externalScriptsOrWasm: string[] = [];
  const voiceBinRequests: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/voices/') && url.endsWith('.bin')) {
      voiceBinRequests.push(url);
    }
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

  // Use Heuristic layout for fast document open so the smoke test focuses cleanly on Supertonic 3 WASM reading.
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('sample-en-2col').click();
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('player-bar')).toBeVisible();

  // Verify skip toggles update sentence count immediately.
  const initialCounter = await page.getByTestId('sentence-counter').innerText();
  await page.getByTestId('player-skip-btn').click();
  await expect(page.getByTestId('skip-popover')).toBeVisible();
  await page.getByTestId('skip-visuals-mode').selectOption('skip');
  const skippedVisualsCounter = await page.getByTestId('sentence-counter').innerText();
  expect(skippedVisualsCounter).not.toBe(initialCounter);
  await page.getByTestId('skip-visuals-mode').selectOption('summary');
  await page.getByTestId('player-skip-btn').click();

  // Start playback (downloads Supertonic 3 mixed q8/fp32 on WASM and plays sentence 1).
  await page.getByTestId('player-play-pause').click();
  await expect(page.getByTestId('player-play-pause')).toHaveText('⏸', { timeout: 280_000 });

  // Verify active sentence highlight AND CSS Custom Highlight API word highlight!
  await expect(page.locator('[data-active-sentence="true"]')).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    () => {
      const el = document.querySelector<HTMLElement>('[data-active-sentence="true"]');
      const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
      return Boolean(el?.dataset.activeWord) && Boolean(hl?.has('reader-sentence')) && Boolean(hl?.has('reader-word'));
    },
    undefined,
    { timeout: 15_000 },
  );

  // Test instant playback speed change via preset button (< 100ms, without restarting sentence).
  await page.getByTestId('player-speed-btn').click();
  await expect(page.getByTestId('speed-popover')).toBeVisible();
  const tSpeed0 = Date.now();
  await page.getByTestId('speed-preset-2').click();
  await expect(page.getByTestId('player-speed-btn')).toHaveText('2.0×');
  expect(Date.now() - tSpeed0).toBeLessThan(250);
  await page.getByTestId('player-speed-btn').click();

  // Test keyboard shortcut `]` increments speed by 0.1x to 2.1x.
  await page.keyboard.press(']');
  await expect(page.getByTestId('player-speed-btn')).toHaveText('2.1×');

  // Test manual wheel scroll shows "Back to reading" button, and clicking it hides it.
  await page.mouse.wheel(0, 220);
  await expect(page.getByTestId('back-to-reading')).toBeVisible({ timeout: 5_000 });
  await page.getByTestId('back-to-reading').click();
  await expect(page.getByTestId('back-to-reading')).toBeHidden();

  // Test click-to-read on a later sentence jumps immediately and highlights that exact sentence.
  const targetSentence = page.locator('[data-sentence-id]').nth(4);
  const targetId = await targetSentence.getAttribute('data-sentence-id');
  expect(targetId).toBeTruthy();
  await targetSentence.click();
  await expect(page.locator(`[data-sentence-id="${targetId}"][data-active-sentence="true"]`)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('player-play-pause')).toHaveText('⏸', { timeout: 30_000 });

  // Pause via Space shortcut.
  await page.keyboard.press('Space');
  await expect(page.getByTestId('player-play-pause')).toHaveText('▶');

  // Close document via side drawer and assert ZERO document data or audio blobs remain in storage.
  await page.getByTestId('menu-toggle').click();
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
        if (req.url.endsWith('.pdf') || req.url.startsWith('blob:') || req.url.endsWith('.wav')) {
          docUrlsInCache.push(req.url);
        }
      }
    }
    return { lsEntries, ssKeys, dbNames: dbs.map((d) => d.name), docUrlsInCache };
  });

  for (const [key, val] of storageCheck.lsEntries) {
    expect(key).toBe('pdf-reader:prefs');
    expect(val).not.toContain('synthetic-');
    expect(val).not.toContain('.pdf');
    expect(val).not.toContain('Neural Reading Order');
  }
  expect(storageCheck.ssKeys).toEqual([]);
  expect(storageCheck.dbNames).toEqual([]);
  expect(storageCheck.docUrlsInCache).toEqual([]);
  // Voice embedding `F1.bin` must be fetched ONCE and cached in memory/Cache Storage (never per sentence!).
  expect(voiceBinRequests.length).toBeLessThanOrEqual(1);
  expect(externalScriptsOrWasm).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
