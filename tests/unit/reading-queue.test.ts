import { describe, expect, it } from 'vitest';
import { splitSentences } from '../../src/core/text-utils.ts';
import {
  buildReadingQueue,
  computePlaybackProgressTimes,
  sanitizeSpokenText,
} from '../../src/core/tts/reading-queue.ts';
import { SynthesisQueue } from '../../src/core/tts/synthesis-queue.ts';
import {
  DEFAULT_SKIP_OPTIONS,
  type SkipOptions,
  type TtsEngine,
  type TtsSynthesisResult,
} from '../../src/core/tts/types.ts';
import type { Doc } from '../../src/core/types.ts';

function makeDoc(): Doc {
  const b0Text = 'Local synthesis works without servers [1, 2]. See https://example.org/spec for details.';
  const b1Text = 'E = mc^2';
  const b4Text = '1. Measured offline.';
  return {
    language: 'en',
    pageCount: 1,
    processedPages: 1,
    analyzerUsed: 'heuristic',
    isScanned: false,
    pagesDebug: [],
    blocks: [
      {
        id: 'b0',
        type: 'paragraph',
        pageIndex: 0,
        bbox: { x0: 48, y0: 100, x1: 500, y1: 150 },
        text: b0Text,
        sentences: splitSentences(b0Text, 'en', 'b0'),
      },
      {
        id: 'b1',
        type: 'formula',
        pageIndex: 0,
        bbox: { x0: 48, y0: 160, x1: 200, y1: 180 },
        text: b1Text,
        sentences: splitSentences(b1Text, 'en', 'b1'),
      },
      {
        id: 'b2',
        type: 'table',
        pageIndex: 0,
        bbox: { x0: 48, y0: 200, x1: 500, y1: 300 },
        text: 'A B',
        caption: 'Table 1: Latency comparison.',
        summary: 'WebGPU is three times faster than WASM.',
        sentences: splitSentences('Table 1: Latency comparison.', 'en', 'b2'),
      },
      {
        id: 'b3',
        type: 'figure',
        pageIndex: 0,
        bbox: { x0: 48, y0: 320, x1: 500, y1: 420 },
        text: '',
        caption: 'Throughput chart.',
        sentences: splitSentences('Throughput chart.', 'en', 'b3'),
      },
      {
        id: 'b4',
        type: 'footnote',
        pageIndex: 0,
        bbox: { x0: 48, y0: 760, x1: 300, y1: 780 },
        text: b4Text,
        sentences: splitSentences(b4Text, 'en', 'b4'),
      },
    ],
  };
}

describe('reading-queue & skip filters', () => {
  it('sanitizes bracket citations, parenthetical citations, and URLs cleanly', () => {
    const raw =
      'Neural models (Smith et al., 2024) run fast [1, 2]. Visit https://example.org/demo for code.';
    const clean = sanitizeSpokenText(raw, DEFAULT_SKIP_OPTIONS);
    expect(clean).toBe('Neural models run fast. Visit for code.');

    const kept = sanitizeSpokenText(raw, {
      ...DEFAULT_SKIP_OPTIONS,
      skipCitations: false,
      skipUrls: false,
    });
    expect(kept).toBe(raw);
  });

  it('filters footnotes, formulas, and table/figure modes accurately', () => {
    const doc = makeDoc();

    // Default: skipFootnotes=true, skipFormulas=false, visualsMode='summary'
    const qDefault = buildReadingQueue(doc, DEFAULT_SKIP_OPTIONS);
    expect(qDefault.some((q) => q.blockType === 'footnote')).toBe(false);
    expect(qDefault.some((q) => q.blockType === 'formula')).toBe(true);
    const tableItem = qDefault.find((q) => q.blockType === 'table')!;
    expect(tableItem.spokenText).toContain('Table 1: Latency comparison.');
    expect(tableItem.spokenText).toContain('WebGPU is three times faster');
    const figItem = qDefault.find((q) => q.blockType === 'figure')!;
    expect(figItem.spokenText).toBe('Figure 1. Throughput chart.');

    // Caption-only mode omits AI summary
    const qCaption = buildReadingQueue(doc, { ...DEFAULT_SKIP_OPTIONS, visualsMode: 'caption' });
    expect(qCaption.find((q) => q.blockType === 'table')!.spokenText).toBe(
      'Table 1: Latency comparison.',
    );

    // Skip visuals + formulas + include footnotes
    const opts: SkipOptions = {
      ...DEFAULT_SKIP_OPTIONS,
      skipFootnotes: false,
      skipCitations: true,
      skipUrls: true,
      skipFormulas: true,
      visualsMode: 'skip',
    };
    const qFiltered = buildReadingQueue(doc, opts);
    expect(qFiltered.some((q) => q.blockType === 'table' || q.blockType === 'figure')).toBe(false);
    expect(qFiltered.some((q) => q.blockType === 'formula')).toBe(false);
    expect(qFiltered.some((q) => q.blockType === 'footnote')).toBe(true);
  });

  it('skips selected balanced delimiters across sentences and preserves visible words', () => {
    const doc = makeDoc();
    const block = doc.blocks[0]!;
    doc.blocks = [block];
    block.text = 'Antes (texto [dentro]. Ainda aqui.) Depois {fim} [aberto.';
    block.sentences = splitSentences(block.text, 'pt', block.id);
    const items = buildReadingQueue(doc, { ...DEFAULT_SKIP_OPTIONS, skipParentheses: true, skipBraces: true });
    expect(items.map(item => item.spokenText).join(' ')).toBe('Antes Depois [aberto.');
    expect(items.map(item => item.displayText).join(' ')).toContain('[dentro]');
    expect(items.flatMap(item => item.displayWords.map(word => word.text))).not.toContain('dentro');
    const options = { ...DEFAULT_SKIP_OPTIONS, skipCitations: false, skipBrackets: true };
    expect(sanitizeSpokenText('(um) [dois {três}] {quatro} [5]', options)).toBe('(um) {quatro}');
    expect(sanitizeSpokenText('(um) [dois] {três}', DEFAULT_SKIP_OPTIONS)).toBe('(um) [dois] {três}');
  });

  it('computes elapsed and remaining time scaled by playback speed', () => {
    const doc = makeDoc();
    const queue = buildReadingQueue(doc, DEFAULT_SKIP_OPTIONS);
    const realDurations = new Map(queue.map((q) => [q.sentenceId, 10]));

    const t1x = computePlaybackProgressTimes(queue, 1, 4, realDurations, 1.0);
    expect(t1x.elapsedSec).toBeCloseTo(14, 3);
    expect(t1x.totalSec).toBeCloseTo(queue.length * 10, 3);
    expect(t1x.remainingSec).toBeCloseTo(queue.length * 10 - 14, 3);

    const t2x = computePlaybackProgressTimes(queue, 1, 4, realDurations, 2.0);
    expect(t2x.elapsedSec).toBeCloseTo(7, 3);
    expect(t2x.remainingSec).toBeCloseTo((queue.length * 10 - 14) / 2, 3);
  });

  it('buffers ~30s ahead in SynthesisQueue and redirects immediately on jump', async () => {
    const synthCalls: string[] = [];
    const sampleRate = 8000;
    const mockEngine: TtsEngine = {
      id: 'mock',
      async load() {},
      voices() {
        return [];
      },
      async synthesize(text): Promise<TtsSynthesisResult> {
        synthCalls.push(text);
        // Each clip is 12 seconds long so 3 clips = 36s >= 30s lookahead limit.
        const pcm = new Float32Array(sampleRate * 12).fill(0.1);
        return { pcm, sampleRate, durationSec: 12, synthMs: 5, rtf: 0.001 };
      },
      dispose() {},
    };

    const items = Array.from({ length: 8 }, (_, i) => ({
      queueIndex: i,
      blockId: `b${i}`,
      blockType: 'paragraph' as const,
      pageIndex: 0,
      sentenceId: `s${i}`,
      displayText: `Sentence ${i}.`,
      spokenText: `Sentence ${i}.`,
      displayWords: [{ text: `Sentence`, charStart: 0, charEnd: 8 }],
      estimatedDurationSec: 12,
    }));

    const evicted: string[] = [];
    const sq = new SynthesisQueue(mockEngine, { onEvict: (k) => evicted.push(k) }, 30);
    sq.setQueue(items, 'en', 'F1');

    const first = await sq.ensureAt(0);
    expect(first.sentenceId).toBe('s0');
    // Allow lookahead pump to reach >= 30s (3 clips = 36s -> stops before s3).
    await new Promise((r) => setTimeout(r, 40));
    expect(synthCalls).toEqual(['Sentence 0.', 'Sentence 1.', 'Sentence 2.']);

    // Jump to sentence 6 -> synthesizes s6 immediately.
    const jumped = await sq.ensureAt(6);
    expect(jumped.sentenceId).toBe('s6');
    expect(synthCalls).toContain('Sentence 6.');

    sq.clearAll();
    expect(evicted.length).toBeGreaterThanOrEqual(4);
  });

  it('resumes a ready sentence when synthesis of the following one exceeds the wait budget', async () => {
    const items = buildReadingQueue(makeDoc(), DEFAULT_SKIP_OPTIONS).slice(0, 2);
    let finishSecond!: () => void;
    const second = new Promise<void>((resolve) => { finishSecond = resolve; });
    const sq = new SynthesisQueue({
      id: 'mock',
      async load() {},
      voices: () => [],
      async synthesize(text) {
        if (text === items[1]!.spokenText) await second;
        return { pcm: new Float32Array(8000), sampleRate: 8000, durationSec: 1, synthMs: 5, rtf: 0.005 };
      },
      dispose() {},
    });
    sq.setQueue(items, 'pt', 'rapido:1');
    const clip = await sq.waitForBufferCushion(0, 10, 2, undefined, undefined, 20);
    expect(clip.sentenceId).toBe(items[0]!.sentenceId);
    expect(sq.getBufferedAheadStats(0, true).count).toBe(1);
    finishSecond();
    await sq.ensureAt(1);
    expect(sq.getBufferedAheadStats(0, true).count).toBe(2);
    sq.clearAll();
  });
});
