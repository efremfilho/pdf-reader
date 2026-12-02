import { describe, expect, it, vi } from 'vitest';
import { KokoroTtsEngine, type KokoroWorkerAdapter } from '../../src/core/tts/kokoro-engine.ts';
import { SupertonicTtsEngine, type SupertonicWorkerAdapter } from '../../src/core/tts/supertonic-engine.ts';
import type { ProgressPayload } from '../../src/core/worker-protocol.ts';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TTS engine load resilience & progress fan-out', () => {
  it('replays latest progress and fans out live ticks to concurrent load() callers', async () => {
    const deferred = createDeferred<{
      actualBackend: 'wasm';
      dtypeDescription: string;
      downloadBytes: number;
      loadMs: number;
    }>();
    let emitProgress: ((p: ProgressPayload) => void) | undefined;

    const adapter: KokoroWorkerAdapter = {
      init: vi.fn((_backend, onProgress) => {
        emitProgress = onProgress;
        return deferred.promise;
      }),
      synthesize: vi.fn(),
      terminate: vi.fn(),
    };

    const engine = new KokoroTtsEngine(() => adapter, 'wasm');
    const prewarmEvents: number[] = [];
    const playEvents: number[] = [];

    const p1 = engine.load((p) => {
      if (p.percent !== undefined) prewarmEvents.push(p.percent);
    });

    // Worker emits 25% while only prewarm is listening.
    emitProgress?.({ stage: 'download', loadedBytes: 25, totalBytes: 100, percent: 25 });

    // User clicks Play mid-download: second load() caller joins and must immediately see 25%, then 80%.
    const p2 = engine.load((p) => {
      if (p.percent !== undefined) playEvents.push(p.percent);
    });

    emitProgress?.({ stage: 'download', loadedBytes: 80, totalBytes: 100, percent: 80 });
    deferred.resolve({
      actualBackend: 'wasm',
      dtypeDescription: 'q8f16',
      downloadBytes: 100,
      loadMs: 120,
    });

    await Promise.all([p1, p2]);

    expect(adapter.init).toHaveBeenCalledTimes(1);
    expect(prewarmEvents).toEqual([25, 80]);
    expect(playEvents).toEqual([25, 80]);
    expect(engine.isLoaded()).toBe(true);
  });

  it('discards failed worker adapters so retry spawns a fresh worker cleanly', async () => {
    const terminated: number[] = [];
    let attempt = 0;

    const factory = (): SupertonicWorkerAdapter => {
      const id = ++attempt;
      return {
        init: vi.fn(async () => {
          if (id === 1) {
            throw new Error('Worker startup crash');
          }
          return {
            actualBackend: 'wasm' as const,
            dtypeDescription: 'mixed-q8',
            downloadBytes: 0,
            loadMs: 10,
          };
        }),
        synthesize: vi.fn(),
        terminate: vi.fn(() => {
          terminated.push(id);
        }),
      };
    };

    const engine = new SupertonicTtsEngine(factory, 'wasm', 1);

    await expect(engine.load()).rejects.toThrow('Worker startup crash');
    expect(terminated).toEqual([1]);
    expect(engine.isLoaded()).toBe(false);

    await expect(engine.load()).resolves.toBeUndefined();
    expect(attempt).toBe(2);
    expect(engine.isLoaded()).toBe(true);
  });

  it('warms secondary WASM helper worker and executes concurrent Supertonic synthesis in parallel', async () => {
    const workerCalls: number[] = [];
    let workerId = 0;

    const factory = (): SupertonicWorkerAdapter => {
      const id = ++workerId;
      return {
        init: vi.fn(async () => ({
          actualBackend: 'wasm' as const,
          dtypeDescription: 'mixed-q8',
          downloadBytes: 0,
          loadMs: 5,
        })),
        synthesize: vi.fn(async () => {
          workerCalls.push(id);
          await new Promise((r) => setTimeout(r, 15));
          return {
            pcm: new Float32Array(4410).fill(0.1),
            sampleRate: 44_100,
            audioDurationSec: 0.1,
            synthMs: 15,
            rtf: 0.15,
          };
        }),
        terminate: vi.fn(),
      };
    };

    const engine = new SupertonicTtsEngine(factory, 'wasm', 2);
    await engine.load();
    // Helper warmup resolves asynchronously in the background without blocking load().
    await new Promise((r) => setTimeout(r, 5));
    expect(engine.getConcurrency()).toBe(2);
    expect(workerId).toBe(2);

    await Promise.all([
      engine.synthesize('Primeira frase.', { lang: 'pt', voice: 'F1', priority: true }),
      engine.synthesize('Segunda frase.', { lang: 'pt', voice: 'F1' }),
    ]);

    expect(new Set(workerCalls)).toEqual(new Set([1, 2]));
    engine.dispose();
  });
});
