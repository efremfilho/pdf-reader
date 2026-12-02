import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EN_1COL_PDF = path.resolve(__dirname, '../../fixtures/synthetic/synthetic-en-1col.pdf');

test('Stage 5: Kokoro-82M EN native word timestamps, offline cached playback, pt-BR i18n/dark theme, 360px layout, and zero 404/CDN leaks', async ({
  context,
  page,
}) => {
  test.setTimeout(300_000);
  const failed404: string[] = [];
  const externalScriptsOrWasm: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() === 404) {
      failed404.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on('request', (req) => {
    const url = req.url();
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

  // 1) Open English PDF with heuristic analyzer for fast setup and verify zero horizontal overflow at 360px.
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('file-input').setInputFiles(EN_1COL_PDF);
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('player-bar')).toBeVisible();

  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(2);

  // 2) Select Kokoro-82M English voice (`kokoro:af_heart`) inside Side Drawer and start playback.
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('speech-lang-select')).toHaveValue('auto');
  await page.getByTestId('voice-select').selectOption('kokoro:af_heart');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-drawer')).toBeHidden();
  await page.getByTestId('player-play-pause').click();
  await expect(page.getByTestId('player-play-pause')).toHaveText('⏸', { timeout: 240_000 });

  // Verify Kokoro produced NATIVE per-token word timestamps and drove CSS Custom Highlight API!
  await expect(page.getByTestId('player-bar')).toHaveAttribute('data-timing-source', 'native', {
    timeout: 15_000,
  });
  await page.waitForFunction(
    () => {
      const el = document.querySelector<HTMLElement>('[data-active-sentence="true"]');
      const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
      return Boolean(el?.dataset.activeWord) && Boolean(hl?.has('reader-sentence')) && Boolean(hl?.has('reader-word'));
    },
    undefined,
    { timeout: 15_000 },
  );

  // Pause before testing Portuguese fallback + Settings i18n/theme polish.
  await page.keyboard.press('Space');
  await expect(page.getByTestId('player-play-pause')).toHaveText('▶');

  // 3) Switching speech language to PT inside Side Drawer switches from Kokoro EN to Supertonic 3 PT-BR (`F1`),
  //    and manually switching to Kokoro Brazilian Portuguese (`kokoro:pf_dora`) plays immediately
  //    with native word timestamps too!
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('speech-lang-select').selectOption('pt');
  await expect(page.getByTestId('voice-select')).toHaveValue('F1');
  await page.getByTestId('voice-select').selectOption('kokoro:pf_dora');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-drawer')).toBeHidden();
  await page.getByTestId('player-play-pause').click();
  await expect(page.getByTestId('player-play-pause')).toHaveText('⏸', { timeout: 60_000 });
  await expect(page.getByTestId('player-bar')).toHaveAttribute('data-timing-source', 'native', {
    timeout: 15_000,
  });
  await page.keyboard.press('Space');
  await expect(page.getByTestId('player-play-pause')).toHaveText('▶');

  // 4) Switch UI to pt-BR and dark theme inside Side Drawer, press Escape to close Drawer.
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await page.getByTestId('theme-select').selectOption('dark');
  await page.getByTestId('ui-lang-select').selectOption('pt-BR');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-drawer')).toBeHidden();

  // 5) OFFLINE MODE TEST: Close document, turn browser 100% offline, reopen PDF, and synthesize
  //    a sentence completely offline from the cached Kokoro model!
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('close-doc').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();

  await context.setOffline(true);
  try {
    await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
    await page.getByTestId('file-input').setInputFiles(EN_1COL_PDF);
    await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });

    await page.getByTestId('menu-toggle').click();
    await page.getByTestId('speech-lang-select').selectOption('en');
    await page.getByTestId('voice-select').selectOption('kokoro:af_heart');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('side-drawer')).toBeHidden();
    await page.getByTestId('player-play-pause').click();
    await expect(page.getByTestId('player-play-pause')).toHaveText('⏸', { timeout: 30_000 });
    await expect(page.getByTestId('player-bar')).toHaveAttribute('data-timing-source', 'native', {
      timeout: 15_000,
    });
    await page.keyboard.press('Space');
  } finally {
    await context.setOffline(false);
  }

  // Close document via side drawer and assert zero 404s, zero external JS/WASM, zero console errors.
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('close-doc').click();
  await expect(page.getByTestId('empty-screen')).toBeVisible();

  expect(failed404).toEqual([]);
  expect(externalScriptsOrWasm).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
