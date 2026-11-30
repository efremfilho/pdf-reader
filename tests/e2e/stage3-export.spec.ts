import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EN_1COL_PDF = path.resolve(__dirname, '../../fixtures/synthetic/synthetic-en-1col.pdf');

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

test('Stage 3 export: download .md and streaming mono MP3 via self-hosted Mediabunny worker, verify real MP3 decoding & duration', async ({
  page,
}) => {
  const unexpectedRequests: string[] = [];
  const externalScriptsOrWasm: string[] = [];
  const mp3WorkerRequests: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (!isAllowedUrl(url)) unexpectedRequests.push(`${req.resourceType()} ${url}`);
    if (url.includes('mediabunny-mp3-encoder.worker.js')) {
      mp3WorkerRequests.push(url);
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

  // Upload synthetic-en-1col.pdf through the real FileDocumentSource input (Heuristic for speed).
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('file-input').setInputFiles(EN_1COL_PDF);
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });

  // 1) Download .md from side drawer and verify contents
  const mdDownloadPromise = page.waitForEvent('download');
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('download-md').click();
  const mdDownload = await mdDownloadPromise;
  expect(mdDownload.suggestedFilename()).toBe('synthetic-en-1col.md');
  const mdPath = await mdDownload.path();
  expect(mdPath).toBeTruthy();
  const mdContent = fs.readFileSync(mdPath!, 'utf8');
  expect(mdContent).toContain('# Client-Side Document Understanding Without Cloud Servers');
  expect(mdContent).toContain('| Runtime | Precision | First Audio (s) | RTF |');
  expect(mdContent).not.toContain('Journal of Local Browser AI');

  // Skip visuals so the E2E MP3 export synthesizes the 10 core sentences briskly in WASM.
  await page.getByTestId('player-skip-btn').click();
  await page.getByTestId('skip-visuals-mode').selectOption('skip');
  await page.getByTestId('player-skip-btn').click();

  // 2) Download MP3 audio from side drawer (streaming Int16 -> self-hosted Mediabunny LAME MP3 worker)
  const audioDownloadPromise = page.waitForEvent('download', { timeout: 300_000 });
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('download-audio').click();
  await expect(page.getByTestId('audio-export-banner')).toBeVisible({ timeout: 15_000 });

  const audioDownload = await audioDownloadPromise;
  expect(audioDownload.suggestedFilename()).toBe('synthetic-en-1col.mp3');
  await expect(page.getByTestId('audio-export-notice')).toContainText('MP3', { timeout: 30_000 });

  const mp3Path = await audioDownload.path();
  expect(mp3Path).toBeTruthy();
  const mp3Bytes = fs.readFileSync(mp3Path!);
  expect(mp3Bytes.byteLength).toBeGreaterThan(20_000);

  // Verify valid MP3 header (either ID3 tag or MPEG audio frame sync 0xFF 0xE0).
  const isId3 = mp3Bytes[0] === 0x49 && mp3Bytes[1] === 0x44 && mp3Bytes[2] === 0x33;
  const isMpegSync = mp3Bytes[0] === 0xff && (mp3Bytes[1]! & 0xe0) === 0xe0;
  expect(isId3 || isMpegSync).toBe(true);

  // Verify Chromium's native AudioContext decodes the MP3 cleanly with expected mono duration.
  const decoded = await page.evaluate(async (bytesArray: number[]) => {
    const u8 = new Uint8Array(bytesArray);
    const ctx = new AudioContext();
    try {
      const audioBuf = await ctx.decodeAudioData(u8.buffer.slice(0));
      const ch = audioBuf.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < ch.length; i++) sumSq += ch[i]! * ch[i]!;
      return {
        channels: audioBuf.numberOfChannels,
        sampleRate: audioBuf.sampleRate,
        durationSec: audioBuf.duration,
        rms: Math.sqrt(sumSq / Math.max(1, ch.length)),
      };
    } finally {
      await ctx.close();
    }
  }, Array.from(mp3Bytes));

  expect(decoded.channels).toBe(1);
  expect(decoded.durationSec).toBeGreaterThan(15);
  expect(decoded.rms).toBeGreaterThan(0.01);

  // Verify the self-hosted MP3 worker was served from localhost (not a blob: or CDN URL).
  expect(mp3WorkerRequests.length).toBeGreaterThanOrEqual(1);
  expect(mp3WorkerRequests[0]).toContain('127.0.0.1');

  // Verify zero CDN scripts/WASM and zero console errors.
  expect(externalScriptsOrWasm).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
