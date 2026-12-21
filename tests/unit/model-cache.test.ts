import { afterEach, expect, it, vi } from 'vitest';
import { fetchModelArrayBuffer } from '../../src/core/model-cache.ts';

const asset = { url: 'https://example.org/new', legacyCacheUrl: 'https://example.org/old', expectedBytes: 4 };

afterEach(() => vi.unstubAllGlobals());

it('reuses the previous offline voice without contacting the retired server', async () => {
  const match = vi.fn(async url => url === asset.legacyCacheUrl ? new Response('1234') : undefined);
  vi.stubGlobal('caches', { open: async () => ({ match }) });
  vi.stubGlobal('fetch', vi.fn());
  const result = await fetchModelArrayBuffer(asset);
  expect(result.fromCache).toBe(true);
  expect(result.bytes).toBe(4);
  expect(fetch).not.toHaveBeenCalled();
});

it('receives weights without Content-Length even when Cache Storage is denied', async () => {
  vi.stubGlobal('caches', { open: async () => { throw new Error('denied'); } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3, 4));
      controller.close();
    },
  }))));
  const progress = vi.fn();
  const result = await fetchModelArrayBuffer(asset, progress);
  expect([...new Uint8Array(result.buffer)]).toEqual([1, 2, 3, 4]);
  expect(progress).toHaveBeenLastCalledWith(4, 4);
  expect(fetch).toHaveBeenCalledWith(asset.url);
});

it.each(['123', '12345'])('rejects a wrong-sized model before caching it (%s)', async body => {
  const put = vi.fn();
  vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, put }) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
  await expect(fetchModelArrayBuffer(asset)).rejects.toThrow(/model (download|size)/);
  expect(put).not.toHaveBeenCalled();
});
