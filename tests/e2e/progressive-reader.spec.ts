import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36',
});

test('read and play a page on mobile while the next page is still being extracted', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const first = 'Vamos começar a leitura.';
  const second = 'Agora já podemos ouvir a segunda página.';
  for (const line of [first, second]) {
    pdf.addPage([540, 480]).drawText(line, { x: 30, y: 250, size: 16 });
  }
  // Delay one extraction RPC, leaving PDF.js, all voice requests and playback real.
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, options = []) {
      const forward = () => send.call(this, message, options as StructuredSerializeOptions);
      if (message.type === 'pdf:extract-page' && message.pageNumber === 2) {
        window.addEventListener('release-page', forward, { once: true });
      } else {
        forward();
      }
    };
  });
  const workers: string[] = [];
  const remote: string[] = [];
  page.on('worker', worker => workers.push(worker.url()));
  page.on('request', request => {
    if (new URL(request.url()).hostname === 'huggingface.co') remote.push(request.url());
  });
  await page.goto(process.env.READER_TEST_URL ?? '/');
  await expect(page.getByTestId('empty-analyzer-select')).toHaveValue('heuristic');
  await page.getByTestId('file-input').setInputFiles({
    name: 'leitura.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const reader = page.getByTestId('reader-view');
  const play = page.getByTestId('player-play-pause');
  await expect(reader).toContainText(first, { timeout: 15000 });
  await expect(reader).not.toContainText(second);
  await expect(play).toBeEnabled();
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('copy-markdown')).toBeDisabled();
  await expect(page.getByTestId('download-audio')).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(remote).toEqual([]);
  await play.click();
  await expect(page.getByTestId('player-bar')).toHaveAttribute('data-timing-source', 'native', { timeout: 200000 });
  await expect(page.getByTestId('player-busy-status')).toBeVisible({ timeout: 15000 });
  expect(workers.filter(url => url.includes('rapido.worker'))).toHaveLength(1);
  expect(remote.filter(url => url.endsWith('/decoder.onnx'))).toHaveLength(1);
  await page.evaluate(() => { window.dispatchEvent(new Event('release-page')); });
  await expect(reader).toContainText(second, { timeout: 15000 });
  await expect(reader.locator('[data-active-sentence="true"]')).toContainText(second, { timeout: 30000 });
  await expect(play).toHaveText('⏸');
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('download-audio')).toBeEnabled();
  await expect(page.getByTestId('copy-markdown')).toBeEnabled();
});
