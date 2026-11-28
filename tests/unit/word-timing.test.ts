import { describe, expect, it } from 'vitest';
import { extractWordSpans } from '../../src/core/text-utils.ts';
import {
  applyNativeWordTimings,
  detectSpeechBounds,
  estimateWordTimings,
  findActiveWordAtTime,
} from '../../src/core/tts/word-timing.ts';

describe('word-timing', () => {
  it('trims leading and trailing silence from PCM waveform', () => {
    const sampleRate = 16000;
    const totalSamples = sampleRate * 2; // 2.0s total
    const pcm = new Float32Array(totalSamples);
    // Active sine wave strictly between 0.35s and 1.55s
    const start = Math.round(0.35 * sampleRate);
    const end = Math.round(1.55 * sampleRate);
    for (let i = start; i < end; i++) {
      pcm[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    }

    const bounds = detectSpeechBounds(pcm, sampleRate);
    expect(bounds.durationSec).toBeCloseTo(2.0, 2);
    expect(bounds.speechStartSec).toBeGreaterThan(0.3);
    expect(bounds.speechStartSec).toBeLessThan(0.37);
    expect(bounds.speechEndSec).toBeGreaterThan(1.53);
    expect(bounds.speechEndSec).toBeLessThan(1.6);
  });

  it('allocates word durations proportionally to length with punctuation pause weights', () => {
    const text = 'Hi, synchronization works cleanly.';
    const words = extractWordSpans(text, 'en');
    const timed = estimateWordTimings(text, words, 0.2, 2.2, text);

    expect(timed).toHaveLength(4);
    const [hi, sync, works, cleanly] = timed;
    expect(hi!.startSec).toBeCloseTo(0.2, 3);
    expect(cleanly!.endSec).toBeCloseTo(2.2, 3);

    // Longer word gets more speech time than shorter word.
    const hiDur = hi!.endSec! - hi!.startSec!;
    const syncDur = sync!.endSec! - sync!.startSec!;
    expect(syncDur).toBeGreaterThan(hiDur * 2);

    // Comma after "Hi," inserts a pause gap before "synchronization".
    const commaPause = sync!.startSec! - hi!.endSec!;
    const normalGap = cleanly!.startSec! - works!.endSec!;
    expect(commaPause).toBeGreaterThan(0.1);
    expect(normalGap).toBeCloseTo(0, 5);
  });

  it('keeps word timings aligned on displayText when citations and URLs are skipped from spokenText', () => {
    const display = 'Read local notes [1, 2] at https://example.org/spec today.';
    const spoken = 'Read local notes at today.';
    const displayWords = extractWordSpans(display, 'en');
    const timed = estimateWordTimings(display, displayWords, 0.1, 1.9, spoken);

    const byWord = new Map(timed.map((w) => [w.text, w]));
    expect(byWord.get('Read')?.startSec).toBeCloseTo(0.1, 3);
    expect(byWord.get('1')?.startSec).toBeUndefined();
    expect(byWord.get('2')?.startSec).toBeUndefined();
    expect(byWord.get('https')?.startSec).toBeUndefined();
    expect(byWord.get('today')?.endSec).toBeCloseTo(1.9, 3);

    const active = findActiveWordAtTime(timed, 1.85);
    expect(active?.text).toBe('today');
  });

  it('applies native engine word timestamps accurately', () => {
    const display = 'Hello world today.';
    const words = extractWordSpans(display, 'en');
    const timed = applyNativeWordTimings(words, [
      { word: 'Hello', startSec: 0.05, endSec: 0.4 },
      { word: 'world', startSec: 0.42, endSec: 0.85 },
      { word: 'today', startSec: 0.9, endSec: 1.35 },
    ]);
    expect(findActiveWordAtTime(timed, 0.5)?.text).toBe('world');
    expect(findActiveWordAtTime(timed, 1.1)?.text).toBe('today');
  });
});
