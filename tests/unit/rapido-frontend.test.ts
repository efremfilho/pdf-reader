import { describe, expect, it, vi } from 'vitest';
import { RapidoTtsEngine, type RapidoWorkerAdapter } from '../../src/core/tts/rapido-engine.ts';
import {
  buildRapidoFrameLayout,
  buildRapidoWordLayout,
  chunkNormalizedRapidoText,
  normalizePtBrForRapido,
} from '../../src/core/tts/rapido-frontend.ts';
import { SynthesisQueue } from '../../src/core/tts/synthesis-queue.ts';
import type { ReadingQueueItem, TtsEngine } from '../../src/core/tts/types.ts';

describe('Rápido PT-BR text frontend & native word layout', () => {
  it('normalizes Brazilian currency, dates, times, ordinals, abbreviations, and tech loanwords', () => {
    const boleto = normalizePtBrForRapido(
      'O boleto de R$ 1.299,90 vence em 05/11/2026 às 14h30.',
    );
    expect(boleto).toContain('mil duzentos e noventa e nove reais e noventa centavos');
    expect(boleto).toContain('cinco de novembro de dois mil e vinte e seis');
    expect(boleto).toContain('quatorze horas e trinta minutos');

    const news = normalizePtBrForRapido(
      'A Nvidia lançou um software em PDF com 4,5% de ganho na 2ª edição (2 páginas).',
    );
    expect(news).toContain('enevídia');
    expect(news).toContain('sóftuer');
    expect(news).toContain('pê dê éfe');
    expect(news).toContain('quatro vírgula cinco por cento');
    expect(news).toContain('segunda edição');
    expect(news).toContain('duas páginas');
  });

  it('chunks long normalized Portuguese text cleanly at clause boundaries', () => {
    const longText = normalizePtBrForRapido(
      'Uma startup de software escreve o código uma vez e distribui milhões de cópias a custo zero, sem fábricas nem subestações próprias, o que permite crescer com pouco capital físico e escalar globalmente em poucos meses.',
    );
    const chunks = chunkNormalizedRapidoText(longText, 120);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(125);
    }
  });

  it('computes frame-exact native word timestamps from token durations (40 ms/frame)', () => {
    const norm = normalizePtBrForRapido('Olá, mundo!');
    const layout = buildRapidoWordLayout(norm);
    expect(layout.words).toEqual(['olá', 'mundo']);

    // 1 frame per character -> "olá, " has 5 chars (5 frames = 0.20s), "mundo!" has 6 chars (6 frames = 0.24s)
    const durs = new Float32Array(layout.tokenIds.length).fill(1.0);
    const frames = buildRapidoFrameLayout(durs, layout, 1920, 48_000, 0);
    expect(frames.totalFrames).toBe(layout.tokenIds.length);
    expect(frames.wordTimings).toHaveLength(2);
    expect(frames.wordTimings[0]!.word).toBe('olá');
    expect(frames.wordTimings[0]!.startSec).toBeCloseTo(0, 4);
    expect(frames.wordTimings[0]!.endSec).toBeCloseTo(0.2, 3);
    expect(frames.wordTimings[1]!.word).toBe('mundo');
    expect(frames.wordTimings[1]!.startSec).toBeCloseTo(0.2, 3);
  });

  it('cancels pending worker jobs on voice switch and reports honest upcoming buffer stats', async () => {
    let cancelledCount = 0;
    const mockEngine: TtsEngine = {
      id: 'mock',
      async load() {},
      voices: () => [],
      async synthesize() {
        return {
          pcm: new Float32Array(24_000).fill(0.1),
          sampleRate: 24_000,
          durationSec: 1.0,
          synthMs: 2,
          rtf: 0.002,
        };
      },
      cancelPending() {
        cancelledCount++;
      },
      dispose() {},
    };

    const items: ReadingQueueItem[] = [0, 1, 2].map((i) => ({
      queueIndex: i,
      blockId: `b${i}`,
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: `b${i}-s0`,
      displayText: `Frase ${i + 1}.`,
      spokenText: `Frase ${i + 1}.`,
      displayWords: [],
      estimatedDurationSec: 1,
    }));

    const sq = new SynthesisQueue(mockEngine);
    sq.setQueue(items, 'pt', 'rapido:1');
    await sq.prebufferRange(0, 2, 10);

    // While idle (includeCurrent = true): 2 clips (2.0s) ready
    expect(sq.getBufferedAheadStats(0, true)).toEqual({ count: 2, durationSec: 2.0 });
    // While playing sentence 0 (includeCurrent = false): strictly 1 upcoming clip (1.0s)!
    expect(sq.getBufferedAheadStats(0, false)).toEqual({ count: 1, durationSec: 1.0 });
    // While playing sentence 1 (includeCurrent = false): 0 upcoming clips!
    expect(sq.getBufferedAheadStats(1, false)).toEqual({ count: 0, durationSec: 0 });

    // Switching voice invokes worker preemption (`cancelPending`) and clears cached stats for new voice.
    sq.setQueue(items, 'pt', 'rapido:2');
    expect(cancelledCount).toBeGreaterThanOrEqual(1);
    expect(sq.getBufferedAheadStats(0, true)).toEqual({ count: 0, durationSec: 0 });
  });

  it('dispatches concurrent SynthesisQueue work across primary WebGPU and helper WASM Rapido workers', async () => {
    const workerCalls: Array<{ slot: number; backend: string; text: string }> = [];
    const backends: string[] = [];
    let workerSeq = 0;

    const createAdapter = (): RapidoWorkerAdapter => {
      const slot = workerSeq++;
      return {
        init: vi.fn(async (backend) => {
          backends.push(backend);
          return {
            actualBackend: backend,
            dtypeDescription: backend === 'webgpu' ? 'int8+webgpu' : 'int8-wasm',
            downloadBytes: 0,
            loadMs: 5,
          };
        }),
        synthesize: vi.fn(async (text) => {
          workerCalls.push({ slot, backend: backends[slot] ?? 'wasm', text });
          await new Promise((r) => setTimeout(r, slot === 0 ? 15 : 25));
          return {
            pcm: new Float32Array(48_000).fill(0.1),
            sampleRate: 48_000,
            audioDurationSec: 1.0,
            synthMs: 15,
            rtf: 0.015,
            wordTimings: [],
          };
        }),
        cancelPending: vi.fn(),
        terminate: vi.fn(),
      };
    };

    const engine = new RapidoTtsEngine(createAdapter, 'webgpu', 2);
    await engine.load();
    // Wait briefly for silent background helper init
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.getConcurrency()).toBe(2);
    expect(backends).toEqual(['webgpu', 'wasm']);

    const items: ReadingQueueItem[] = [0, 1, 2, 3].map((i) => ({
      queueIndex: i,
      blockId: `b${i}`,
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: `b${i}-s0`,
      displayText: `Frase ${i + 1}.`,
      spokenText: `Frase ${i + 1}.`,
      displayWords: [],
      estimatedDurationSec: 1,
    }));

    const sq = new SynthesisQueue(engine, {}, 10);
    sq.setQueue(items, 'pt', 'rapido:1');
    await sq.prebufferRange(0, 4, 10);

    // Both primary (slot 0, webgpu) and helper (slot 1, wasm) synthesized items in parallel!
    expect(workerCalls.some((c) => c.slot === 0)).toBe(true);
    expect(workerCalls.some((c) => c.slot === 1)).toBe(true);
    expect(new Set(workerCalls.map((c) => c.text)).size).toBe(4);
    expect(sq.getBufferedAheadStats(0, true).count).toBe(4);
    engine.dispose();
  });
});
