import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EN_1COL_PDF = path.resolve(__dirname, '../../fixtures/synthetic/synthetic-en-1col.pdf');
const PT_1COL_PDF = path.resolve(__dirname, '../../fixtures/synthetic/synthetic-pt-1col.pdf');

test('Stage 4 visual summaries: Chrome Prompt API checks language support, passes image + table cells, labels AI Summary in UI & Markdown, and keeps VLM strictly opt-in', async ({
  page,
}) => {
  const hfRequests: string[] = [];
  const consoleErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('huggingface.co') || url.includes('.hf.co')) {
      hfRequests.push(url);
    }
  });

  // Inject a spec-compliant Chrome Prompt API mock supporting English image+text only (not Portuguese).
  await page.addInitScript(() => {
    const log: {
      availabilityCalls: unknown[];
      prompts: Array<{ hasImage: boolean; text: string }>;
    } = {
      availabilityCalls: [],
      prompts: [],
    };
    (window as unknown as Record<string, unknown>).__promptApiLog = log;

    (window as unknown as Record<string, unknown>).LanguageModel = {
      async availability(options?: {
        expectedInputs?: Array<{ type: string; languages?: string[] }>;
        expectedOutputs?: Array<{ type: string; languages?: string[] }>;
      }) {
        log.availabilityCalls.push(options ?? null);
        const langs = options?.expectedOutputs?.[0]?.languages ?? [];
        return langs.includes('en') ? 'available' : 'unavailable';
      },
      async create() {
        return {
          async prompt(
            messages: Array<{
              content: Array<{ type: string; value: unknown }>;
            }>,
          ) {
            const parts = messages[0]?.content ?? [];
            const hasImage = parts.some((p) => p.type === 'image' && p.value instanceof Blob);
            const textPart = parts.find((p) => p.type === 'text');
            const text = String(textPart?.value ?? '');
            log.prompts.push({ hasImage, text });
            if (text.includes('Table 1')) {
              return 'WebGPU delivers first audio in 2.1 seconds with a 0.18 real-time factor, roughly three times faster than WASM SIMD.';
            }
            return 'The chart shows WebGPU achieving the highest throughput, followed by multi-thread and single-thread WebAssembly.';
          },
          destroy() {},
        };
      },
    };
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');

  // 1) English document: Chrome Prompt API confirms `en` availability and summarizes table + figure with 0 downloads!
  await page.getByTestId('empty-analyzer-select').selectOption('heuristic');
  await page.getByTestId('file-input').setInputFiles(EN_1COL_PDF);
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });

  // Wait for both AI summaries (table + figure) to appear with the "AI Summary" badge.
  await expect(page.locator('[data-testid^="ai-summary-"]')).toHaveCount(2, { timeout: 15_000 });
  const summariesText = await page.locator('[data-testid^="ai-summary-"]').allInnerTexts();
  expect(summariesText.join('\n')).toContain('AI Summary');
  expect(summariesText.join('\n')).toContain('WebGPU delivers first audio in 2.1 seconds');
  expect(summariesText.join('\n')).toContain('highest throughput');

  // Verify Prompt API received image Blob AND extracted PDF table cell values.
  const apiLog = await page.evaluate(
    () =>
      (window as unknown as {
        __promptApiLog?: {
          availabilityCalls: unknown[];
          prompts: Array<{ hasImage: boolean; text: string }>;
        };
      }).__promptApiLog,
  );
  expect(apiLog).toBeDefined();
  expect(apiLog!.prompts).toHaveLength(2);
  expect(apiLog!.prompts[0]!.hasImage).toBe(true);
  expect(apiLog!.prompts.some((p) => p.text.includes('2.1') && p.text.includes('6.4'))).toBe(true);

  // Verify downloaded Markdown includes "> **AI Summary:**" for both table and figure!
  const mdDownloadPromise = page.waitForEvent('download');
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('download-md').click();
  const mdDownload = await mdDownloadPromise;
  const mdContent = fs.readFileSync((await mdDownload.path())!, 'utf8');
  expect(mdContent).toContain('> **AI Summary:** WebGPU delivers first audio in 2.1 seconds');
  expect(mdContent).toContain('> **AI Summary:** The chart shows WebGPU achieving the highest throughput');

  // 2) Close and open Portuguese PDF: Chrome Prompt API returns `unavailable` for `pt`,
  // so app falls through cleanly to caption-only and keeps VLM strictly opt-in (0 downloads!).
  await page.getByTestId('menu-toggle').click();
  await page.getByTestId('close-doc').click();
  await page.getByTestId('file-input').setInputFiles(PT_1COL_PDF);
  await expect(page.getByTestId('reader-view')).toBeVisible({ timeout: 30_000 });

  // Inline CTA under figures/tables and inside the Settings popover informs user that PT needs local VLM opt-in.
  await expect(page.getByTestId('visual-enable-ai').first()).toBeVisible();
  await page.getByTestId('player-skip-btn').click();
  await expect(page.getByTestId('popover-visual-hint')).toBeVisible();
  await expect(page.getByTestId('popover-enable-vlm')).toBeVisible();
  await page.getByTestId('player-skip-btn').click();

  // Open side drawer and verify opt-in button shows VLM download size (~716–788 MB) and caption-only status.
  await page.getByTestId('menu-toggle').click();
  await expect(page.getByTestId('visual-summary-status')).toContainText(/Caption only|Só legenda/);
  await expect(page.getByTestId('toggle-vlm-opt-in')).toContainText('716–788 MB');
  expect(await page.locator('[data-testid^="ai-summary-"]').count()).toBe(0);

  // Zero Hugging Face downloads occurred without user opt-in.
  expect(hfRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
