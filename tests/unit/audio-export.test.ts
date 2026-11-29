import { describe, expect, it } from 'vitest';
import {
  AFTER_HEADING_PAUSE_MS,
  BETWEEN_BLOCKS_PAUSE_MS,
  SAME_BLOCK_PAUSE_MS,
  buildExportFilename,
  computePauseAfterMs,
} from '../../src/core/export/audio-export-plan.ts';
import {
  exportReadingQueueAudio,
  type AudioEncoderAdapter,
} from '../../src/core/export/audio-exporter.ts';
import type { SynthesizedClip } from '../../src/core/tts/synthesis-queue.ts';
import type { ReadingQueueItem, TtsEngine } from '../../src/core/tts/types.ts';
import { encodeInt16ChunksToWav, encodeMonoWav, extractInt16FromWav } from '../../src/core/wav.ts';

function makeQueue(): ReadingQueueItem[] {
  return [
    {
      queueIndex: 0,
      blockId: 'b0',
      blockType: 'title',
      pageIndex: 0,
      sentenceId: 'b0-s0',
      displayText: 'Title',
      spokenText: 'Title',
      displayWords: [],
      estimatedDurationSec: 1,
    },
    {
      queueIndex: 1,
      blockId: 'b1',
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: 'b1-s0',
      displayText: 'First sentence.',
      spokenText: 'First sentence.',
      displayWords: [],
      estimatedDurationSec: 1,
    },
    {
      queueIndex: 2,
      blockId: 'b1',
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: 'b1-s1',
      displayText: 'Second sentence.',
      spokenText: 'Second sentence.',
      displayWords: [],
      estimatedDurationSec: 1,
    },
    {
      queueIndex: 3,
      blockId: 'b2',
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: 'b2-s0',
      displayText: 'Next paragraph.',
      spokenText: 'Next paragraph.',
      displayWords: [],
      estimatedDurationSec: 1,
    },
  ];
}

describe('audio export helpers & streaming Int16 pipeline', () => {
  it('computes natural pauses across headings, paragraphs, and sentences', () => {
    const q = makeQueue();
    expect(computePauseAfterMs(q, 0)).toBe(AFTER_HEADING_PAUSE_MS);
    expect(computePauseAfterMs(q, 1)).toBe(SAME_BLOCK_PAUSE_MS);
    expect(computePauseAfterMs(q, 2)).toBe(BETWEEN_BLOCKS_PAUSE_MS);
    expect(computePauseAfterMs(q, 3)).toBe(0);
    expect(buildExportFilename('My Paper.pdf', 'mp3')).toBe('My Paper.mp3');
    expect(buildExportFilename('report.PDF', 'md')).toBe('report.md');
  });

  it('round-trips Int16 PCM through WAV header without Float32 expansion', () => {
    const c1 = new Int16Array([0, 1000, -1000, 32767]);
    const c2 = new Int16Array([-32768, 500, -500]);
    const wav = encodeInt16ChunksToWav([c1, c2], 44_100);
    const extracted = extractInt16FromWav(wav);
    expect(extracted.sampleRate).toBe(44_100);
    expect(Array.from(extracted.pcmInt16)).toEqual([0, 1000, -1000, 32767, -32768, 500, -500]);
  });

  it('reuses cached clips, streams Int16 chunks, and falls back to WAV if MP3 fails', async () => {
    const queue = makeQueue();
    const synthCalls: string[] = [];
    const sampleRate = 8000;

    const cachedWav = encodeMonoWav(new Float32Array(sampleRate).fill(0.2), sampleRate);
    const cachedClip: SynthesizedClip = {
      cacheKey: 'b0-s0|en|F1',
      sentenceId: 'b0-s0',
      wavBuffer: cachedWav,
      sampleRate,
      durationSec: 1,
      speechStartSec: 0,
      speechEndSec: 1,
      words: [],
      timingSource: 'estimated',
    };

    const mockEngine: TtsEngine = {
      id: 'mock',
      async load() {},
      voices: () => [],
      async synthesize(text) {
        synthCalls.push(text);
        return {
          pcm: new Float32Array(sampleRate).fill(0.1),
          sampleRate,
          durationSec: 1,
          synthMs: 2,
          rtf: 0.002,
        };
      },
      dispose() {},
    };

    const pushedPauses: number[] = [];
    let mp3FailedOnce = false;
    const chunks: Int16Array[] = [];
    const mockEncoder: AudioEncoderAdapter = {
      async start(_sr, preferMp3) {
        chunks.length = 0;
        pushedPauses.length = 0;
        if (preferMp3 && !mp3FailedOnce) {
          mp3FailedOnce = true;
          throw new Error('Simulated MP3 encoder failure');
        }
        return { format: preferMp3 ? 'mp3' : 'wav' };
      },
      async pushChunk(pcmInt16, pauseAfterMs) {
        chunks.push(pcmInt16);
        pushedPauses.push(pauseAfterMs);
        const total = chunks.reduce((s, c) => s + c.length, 0);
        return { totalDurationSec: total / sampleRate };
      },
      async finish() {
        const wavBuf = encodeInt16ChunksToWav(chunks, sampleRate);
        return {
          format: 'wav',
          mimeType: 'audio/wav',
          audioBuffer: wavBuf,
          durationSec: chunks.reduce((s, c) => s + c.length, 0) / sampleRate,
        };
      },
      async cancel() {},
      terminate() {},
    };

    const res = await exportReadingQueueAudio({
      queue,
      lang: 'en',
      voice: 'F1',
      engine: mockEngine,
      encoder: mockEncoder,
      getCachedClip: (id) => (id === 'b0-s0' ? cachedClip : undefined),
      preferMp3: true,
    });

    expect(res.format).toBe('wav');
    expect(res.fallbackReason).toContain('Simulated MP3 encoder failure');
    // Cached b0-s0 was NOT re-synthesized!
    expect(synthCalls).toEqual(['First sentence.', 'Second sentence.', 'Next paragraph.']);
    expect(pushedPauses).toEqual([
      AFTER_HEADING_PAUSE_MS,
      SAME_BLOCK_PAUSE_MS,
      BETWEEN_BLOCKS_PAUSE_MS,
      0,
    ]);
    expect(res.audioBuffer.byteLength).toBe(44 + 4 * sampleRate * 2);
  });

  it('cancels cleanly when AbortSignal fires mid-export', async () => {
    const queue = makeQueue();
    const ac = new AbortController();
    let cancelled = false;
    const sampleRate = 8000;

    const mockEngine: TtsEngine = {
      id: 'mock',
      async load() {},
      voices: () => [],
      async synthesize() {
        ac.abort();
        return { pcm: new Float32Array(100), sampleRate, durationSec: 0.01, synthMs: 1, rtf: 0.1 };
      },
      dispose() {},
    };
    const mockEncoder: AudioEncoderAdapter = {
      async start() {
        return { format: 'mp3' };
      },
      async pushChunk() {
        return { totalDurationSec: 0.01 };
      },
      async finish() {
        return { format: 'mp3', mimeType: 'audio/mpeg', audioBuffer: new ArrayBuffer(0), durationSec: 0 };
      },
      async cancel() {
        cancelled = true;
      },
      terminate() {},
    };

    await expect(
      exportReadingQueueAudio({
        queue,
        lang: 'en',
        voice: 'F1',
        engine: mockEngine,
        encoder: mockEncoder,
        signal: ac.signal,
      }),
    ).rejects.toThrow(/cancelled/i);
    expect(cancelled).toBe(true);
  });
});
