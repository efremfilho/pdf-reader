/**
 * Stage 0 comprehensive browser benchmark runner.
 * Runs all three isolated proofs (pdf.js, Heron, Supertonic 3) AND the
 * `docling.rs-wasm` evaluation in real Chromium against the production Vite
 * build (`vite preview`), collecting exact measurements on both WebGPU (if
 * an adapter is available) and WASM.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Page } from 'playwright-core';

const PORT = 4174;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not become ready at ${url}`);
}

function startPreview(): ChildProcess {
  const proc = spawn(
    'npx',
    ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  proc.stderr?.on('data', (d) => process.stderr.write(`[preview] ${d}`));
  return proc;
}

function stopPreview(proc: ChildProcess) {
  if (proc.pid) {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      proc.kill('SIGTERM');
    }
  }
}

async function clickAndWaitDone(page: Page, buttonTestId: string, resultTestId: string, timeoutMs: number) {
  await page.getByTestId(buttonTestId).click();
  // Wait for either the button to finish being busy (or result/error to appear).
  await page.waitForFunction(
    ({ btnId, resId }) => {
      const err = document.querySelector('[data-testid="error-msg"]');
      if (err && err.textContent?.trim()) return true;
      const btn = document.querySelector(`[data-testid="${btnId}"]`) as HTMLButtonElement | null;
      const res = document.querySelector(`[data-testid="${resId}"]`);
      return Boolean(res) && btn !== null && !btn.disabled;
    },
    { btnId: buttonTestId, resId: resultTestId },
    { timeout: timeoutMs },
  );
  const errorText = await page.locator('[data-testid="error-msg"]').textContent().catch(() => null);
  if (errorText && errorText.trim()) {
    throw new Error(`UI error during ${buttonTestId}: ${errorText.trim()}`);
  }
  return page.getByTestId(resultTestId).innerText();
}

async function runSuiteForBackend(
  backend: 'webgpu' | 'wasm',
  launchArgs: string[],
  headless: boolean,
  skipTts = false,
) {
  const browser = await chromium.launch({ headless, args: launchArgs });
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleLogs: string[] = [];
  const networkHosts = new Set<string>();
  const modelDownloads: Array<{ url: string; status: number; contentLength: number }> = [];
  const externalScriptsOrWasm: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => consoleLogs.push(`[pageerror] ${err.message}`));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('blob:') && !url.startsWith('data:')) {
      const u = new URL(url);
      networkHosts.add(u.hostname);
      if (
        (req.resourceType() === 'script' || url.includes('.wasm')) &&
        u.hostname !== '127.0.0.1' &&
        u.hostname !== 'localhost'
      ) {
        externalScriptsOrWasm.push(`${req.resourceType()} ${url}`);
      }
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('huggingface.co') || url.includes('.hf.co')) {
      const cl = Number(res.headers()['content-length'] || '0');
      modelDownloads.push({ url, status: res.status(), contentLength: cl });
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });

  const gpuProbe = await page.evaluate(async () => {
    const nav = navigator as Navigator & {
      gpu?: {
        requestAdapter(opts?: { powerPreference?: string }): Promise<{
          info?: { vendor?: string; architecture?: string; description?: string; device?: string };
        } | null>;
      };
    };
    if (!nav.gpu) return { available: false, reason: 'navigator.gpu undefined' };
    try {
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return { available: false, reason: 'requestAdapter() returned null' };
      return {
        available: true,
        info: {
          vendor: adapter.info?.vendor,
          architecture: adapter.info?.architecture,
          description: adapter.info?.description,
          device: adapter.info?.device,
        },
      };
    } catch (e) {
      return { available: false, reason: String(e) };
    }
  });

  console.log(`\n=== [${backend.toUpperCase()}] WebGPU Probe (headless=${headless}) ===`, JSON.stringify(gpuProbe));

  if (backend === 'webgpu' && !gpuProbe.available) {
    await browser.close();
    return { backend, skipped: true, gpuProbe, consoleLogs };
  }

  await page.getByTestId('backend-select').selectOption(backend);
  await page.getByTestId('load-en-2col').click();
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="run-pdf"]') as HTMLButtonElement | null;
    return Boolean(b && !b.disabled);
  });

  console.log(`[${backend}] Running Proof 1: pdf.js...`);
  const pdfMetrics = await clickAndWaitDone(page, 'run-pdf', 'proof-pdf-result', 30_000);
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
  console.log(`[${backend}] Proof 1 done (nonWhitePixels=${nonWhitePixels})`);

  console.log(`[${backend}] Running Proof 2: Heron layout (cold)...`);
  let heronCold = '';
  let heronWarm = '';
  let heronError: string | null = null;
  try {
    heronCold = await clickAndWaitDone(page, 'run-heron', 'proof-heron-result', 300_000);
    console.log(`[${backend}] Proof 2 cold done.`);
    console.log(`[${backend}] Running Proof 2: Heron layout (cached)...`);
    heronWarm = await clickAndWaitDone(page, 'run-heron', 'proof-heron-result', 180_000);
    console.log(`[${backend}] Proof 2 cached done.`);
  } catch (err) {
    heronError = err instanceof Error ? err.message : String(err);
    console.error(`[${backend}] Proof 2 error:`, heronError);
  }

  let ttsCold = '';
  let ttsWarm = '';
  let ttsError: string | null = null;
  if (!skipTts) {
    console.log(`[${backend}] Running Proof 3: Supertonic 3 PT + EN (cold)...`);
    try {
      ttsCold = await clickAndWaitDone(page, 'run-tts', 'proof-tts-result', 420_000);
      console.log(`[${backend}] Proof 3 cold done.`);
      console.log(`[${backend}] Running Proof 3: Supertonic 3 PT + EN (cached)...`);
      ttsWarm = await clickAndWaitDone(page, 'run-tts', 'proof-tts-result', 300_000);
      console.log(`[${backend}] Proof 3 cached done.`);
    } catch (err) {
      ttsError = err instanceof Error ? err.message : String(err);
      console.error(`[${backend}] Proof 3 error:`, ttsError);
    }
  }

  const doclingReports: Record<string, string> = {};
  if (backend === 'wasm') {
    for (const [label, btnId] of [
      ['en-2col', 'load-en-2col'],
      ['pt-2col', 'load-pt-2col'],
      ['en-3col', 'load-en-3col'],
    ] as const) {
      console.log(`[${backend}] Evaluating docling.rs-wasm on ${label}...`);
      await page.getByTestId(btnId).click();
      await page.waitForFunction(() => !document.querySelector('[data-testid="proof-pdf-result"]'));
      await clickAndWaitDone(page, 'run-pdf', 'proof-pdf-result', 30_000);
      doclingReports[label] = await clickAndWaitDone(page, 'run-docling', 'proof-docling-result', 180_000);
      console.log(`[${backend}] docling.rs-wasm ${label} done.`);
    }
  }

  const cacheSummary = await page.getByTestId('cache-size').innerText();
  await browser.close();

  return {
    backend,
    skipped: false,
    gpuProbe,
    nonWhitePixels,
    pdfMetrics,
    heronCold,
    heronWarm,
    heronError,
    ttsCold,
    ttsWarm,
    ttsError,
    doclingReports,
    cacheSummary,
    networkHosts: Array.from(networkHosts),
    externalScriptsOrWasm,
    modelDownloadCount: modelDownloads.length,
    consoleLogs,
  };
}

async function main() {
  const onlyWebgpu = process.argv.includes('--webgpu-only');
  const onlyWasm = process.argv.includes('--wasm-only');
  const skipTts = process.argv.includes('--skip-tts');
  const preview = startPreview();
  try {
    await waitForServer(BASE_URL);
    console.log('Preview server ready at', BASE_URL);

    let webgpuResult: unknown = null;
    let wasmResult: unknown = null;

    if (!onlyWasm) {
      const webgpuArgs = [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan,UseSkiaRenderer',
        '--use-angle=vulkan',
        '--ignore-gpu-blocklist',
      ];
      webgpuResult = await runSuiteForBackend('webgpu', webgpuArgs, true, skipTts);
    }

    if (!onlyWebgpu) {
      wasmResult = await runSuiteForBackend('wasm', [], true, skipTts);
    }

    console.log('\n================ STAGE 0 BENCHMARK REPORT ================\n');
    console.log(JSON.stringify({ webgpuResult, wasmResult }, null, 2));
  } finally {
    stopPreview(preview);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
