/**
 * Model weight download + Cache Storage helper.
 * Document recovery uses a separate IndexedDB database.
 */

export const MODEL_CACHE_NAMES = [
  'pdf-reader-models-v1',
  'transformers-cache',
] as const;

export interface ModelFetchResult {
  buffer: ArrayBuffer;
  bytes: number;
  elapsedMs: number;
  fromCache: boolean;
}

export async function fetchModelArrayBuffer(
  asset: string | { url: string; legacyCacheUrl: string; expectedBytes?: number },
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<ModelFetchResult> {
  const start = performance.now();
  const { url, legacyCacheUrl, expectedBytes } = typeof asset === 'string'
    ? { url: asset, legacyCacheUrl: undefined, expectedBytes: undefined } : asset;
  // Cache Storage may exist but reject operations in a private browsing session.
  let cache: Cache | undefined;
  try {
    if (typeof caches !== 'undefined') cache = await caches.open(MODEL_CACHE_NAMES[0]);
    if (cache) {
      for (const key of [url, legacyCacheUrl]) {
        if (!key) continue;
        const cached = await cache.match(key);
        if (!cached?.ok) continue;
        const buffer = await cached.arrayBuffer();
        if (expectedBytes && buffer.byteLength !== expectedBytes) continue;
        onProgress?.(buffer.byteLength, buffer.byteLength);
        return { buffer, bytes: buffer.byteLength, elapsedMs: performance.now() - start, fromCache: true };
      }
    }
  } catch {
    // Continue with a direct download when the cache cannot be read.
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Model download failed (${response.status} ${response.statusText}): ${url}`);
  }

  const totalBytes = expectedBytes || Number(response.headers.get('content-length')) || 0;
  let buffer: ArrayBuffer;
  if (response.body && expectedBytes) {
    // Fill the final buffer directly. Keeping all chunks while concatenating them
    // would transiently duplicate the 183 MB decoder on phones.
    const bytes = new Uint8Array(expectedBytes);
    const reader = response.body.getReader();
    let loaded = 0;
    let lastProgress = -Infinity;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.byteLength > expectedBytes) {
        await reader.cancel();
        throw new Error(`Unexpected model size: ${url}`);
      }
      bytes.set(value, loaded);
      loaded += value.byteLength;
      const now = performance.now();
      if (now - lastProgress >= 100) {
        lastProgress = now;
        onProgress?.(loaded, totalBytes);
      }
    }
    if (loaded !== expectedBytes) throw new Error(`Incomplete model download: ${url}`);
    buffer = bytes.buffer;
  } else if (!response.body) {
    buffer = await response.arrayBuffer();
    if (expectedBytes && buffer.byteLength !== expectedBytes) throw new Error(`Incomplete model download: ${url}`);
  } else {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, totalBytes);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buffer = merged.buffer;
  }
  onProgress?.(buffer.byteLength, totalBytes || buffer.byteLength);

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(buffer, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(buffer.byteLength),
          },
        }),
      );
    } catch {
      // Cache quota errors must not prevent in-memory inference from succeeding.
    }
  }

  return {
    buffer,
    bytes: buffer.byteLength,
    elapsedMs: performance.now() - start,
    fromCache: false,
  };
}

export async function removeRetiredVoiceWeights(): Promise<void> {
  if (typeof caches === 'undefined' || !(await caches.has(MODEL_CACHE_NAMES[0]))) return;
  const cache = await caches.open(MODEL_CACHE_NAMES[0]);
  const retired = /\/(?:open-world-group\/Supertonic-3-ONNX|onnx-community\/Kokoro-82M-v1\.0-ONNX-timestamped)\/resolve\//i;
  const entries = (await cache.keys()).filter(request => retired.test(new URL(request.url).pathname));
  await Promise.all(entries.map(request => cache.delete(request)));
}

export async function clearDownloadedModelCaches(): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  let cleared = 0;
  for (const name of MODEL_CACHE_NAMES) {
    if (await caches.delete(name)) {
      cleared++;
    }
  }
  return cleared;
}

export async function inspectDownloadedModelCacheBytes(): Promise<{
  entries: Array<{ cache: string; url: string; bytes: number }>;
  totalBytes: number;
}> {
  if (typeof caches === 'undefined') return { entries: [], totalBytes: 0 };
  const entries: Array<{ cache: string; url: string; bytes: number }> = [];
  let totalBytes = 0;
  for (const name of MODEL_CACHE_NAMES) {
    const exists = await caches.has(name);
    if (!exists) continue;
    const cache = await caches.open(name);
    const reqs = await cache.keys();
    for (const req of reqs) {
      const res = await cache.match(req);
      if (!res) continue;
      const cl = Number(res.headers.get('content-length'));
      const bytes = Number.isFinite(cl) && cl > 0 ? cl : (await res.clone().arrayBuffer()).byteLength;
      entries.push({ cache: name, url: req.url, bytes });
      totalBytes += bytes;
    }
  }
  return { entries, totalBytes };
}
