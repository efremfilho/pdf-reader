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
  url: string,
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<ModelFetchResult> {
  const start = performance.now();
  const hasCacheApi = typeof caches !== 'undefined';

  if (hasCacheApi) {
    const cache = await caches.open(MODEL_CACHE_NAMES[0]);
    const cached = await cache.match(url);
    if (cached && cached.ok) {
      const buffer = await cached.arrayBuffer();
      onProgress?.(buffer.byteLength, buffer.byteLength);
      return {
        buffer,
        bytes: buffer.byteLength,
        elapsedMs: performance.now() - start,
        fromCache: true,
      };
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Model download failed (${response.status} ${response.statusText}): ${url}`);
  }

  const totalBytes = Number(response.headers.get('content-length')) || 0;
  let buffer: ArrayBuffer;

  if (!response.body) {
    buffer = await response.arrayBuffer();
    onProgress?.(buffer.byteLength, totalBytes || buffer.byteLength);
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

  if (hasCacheApi) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAMES[0]);
      await cache.put(
        url,
        new Response(buffer.slice(0), {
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
