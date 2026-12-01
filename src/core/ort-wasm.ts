/**
 * Self-hosted ONNX Runtime Web WASM configuration helper.
 *
 * When running single-threaded (`!self.crossOriginIsolated`, e.g. GitHub Pages
 * or standard static hosting), pre-fetches the self-hosted `.wasm` binary with
 * retries and configures `wasmBinary` + `{ wasm }` (without an external `mjs`
 * URL). This makes ONNX Runtime Web use the Emscripten JS factory already
 * bundled inline inside the worker, completely eliminating runtime dynamic
 * `import('.../ort-wasm-simd-threaded*.mjs')` failures on strict/HTTP/proxied
 * networks.
 */

import { resolveAppAssetUrl } from './config.ts';

export interface OrtWasmEnvLike {
  wasmPaths?: string | { mjs?: string | URL; wasm?: string | URL };
  wasmBinary?: ArrayBufferLike | Uint8Array;
  numThreads?: number;
}

const fetchedWasmCache = new Map<string, ArrayBuffer>();

async function fetchWasmWithRetry(url: string, attempts = 3): Promise<ArrayBuffer> {
  const cached = fetchedWasmCache.get(url);
  if (cached) return cached;

  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 100_000) {
        throw new Error(`Unexpected truncated WASM binary (${buf.byteLength} bytes) from ${url}`);
      }
      fetchedWasmCache.set(url, buf);
      return buf;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function configureSelfHostedOrtWasm(
  wasmEnv: OrtWasmEnvLike,
  dir: 'ort/' | 'ort-tf/',
  wasmFilename: 'ort-wasm-simd-threaded.wasm' | 'ort-wasm-simd-threaded.asyncify.wasm',
  appBaseUrl: string,
  options?: { forceSingleThread?: boolean },
): Promise<void> {
  // On Windows Chrome (especially hybrid Intel P/E-core CPUs), Emscripten WASM
  // pthreads hit severe futex spinlock regressions (~3-4x slower than 1 thread).
  // Parallel worker pools with numThreads=1 scale cleanly without spinlocks.
  const isWindows =
    typeof self.navigator?.userAgent === 'string' &&
    /Windows/i.test(self.navigator.userAgent);
  const numThreads =
    options?.forceSingleThread || isWindows || !self.crossOriginIsolated
      ? 1
      : Math.min(self.navigator.hardwareConcurrency || 4, 4);
  wasmEnv.numThreads = numThreads;

  if (numThreads > 1) {
    // Multi-threaded pthread workers require the external `.mjs` loader URL.
    wasmEnv.wasmPaths = resolveAppAssetUrl(dir, appBaseUrl);
    return;
  }

  const wasmUrl = resolveAppAssetUrl(`${dir}${wasmFilename}`, appBaseUrl);
  const wasmBuf = await fetchWasmWithRetry(wasmUrl);
  // Passing `wasmBinary` + `{ wasm }` (with NO `mjs` field) instructs ORT to use
  // the Emscripten factory already bundled inline inside the worker.
  wasmEnv.wasmBinary = wasmBuf;
  wasmEnv.wasmPaths = { wasm: wasmUrl };
}
