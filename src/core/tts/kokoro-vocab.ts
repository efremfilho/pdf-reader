/**
 * Shared Kokoro-82M v1.0 phoneme vocabulary, chunk types, and native
 * `durations`-to-word-timing conversion.
 *
 * Kept strictly separate from `phonemize/en-g2p` so Portuguese (`pt-BR`)
 * synthesis and worker startup never load the English G2P dictionary.
 */

import type { WordTiming } from './types.ts';

/**
 * Official Kokoro-82M v1.0 phoneme vocabulary from
 * `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/tokenizer.json`.
 */
export const KOKORO_VOCAB: Readonly<Record<string, number>> = {
  $: 0,
  ';': 1,
  ':': 2,
  ',': 3,
  '.': 4,
  '!': 5,
  '?': 6,
  '\u2014': 9,
  '\u2026': 10,
  '"': 11,
  '(': 12,
  ')': 13,
  '\u201c': 14,
  '\u201d': 15,
  ' ': 16,
  '\u0303': 17,
  '\u02a3': 18,
  '\u02a5': 19,
  '\u02a6': 20,
  '\u02a8': 21,
  '\u1d5d': 22,
  '\uab67': 23,
  A: 24,
  I: 25,
  O: 31,
  Q: 33,
  S: 35,
  T: 36,
  W: 39,
  Y: 41,
  '\u1d4a': 42,
  a: 43,
  b: 44,
  c: 45,
  d: 46,
  e: 47,
  f: 48,
  h: 50,
  i: 51,
  j: 52,
  k: 53,
  l: 54,
  m: 55,
  n: 56,
  o: 57,
  p: 58,
  q: 59,
  r: 60,
  s: 61,
  t: 62,
  u: 63,
  v: 64,
  w: 65,
  x: 66,
  y: 67,
  z: 68,
  '\u0251': 69, // ɑ
  '\u0250': 70, // ɐ
  '\u0252': 71, // ɒ
  '\u00e6': 72, // æ
  '\u03b2': 75, // β
  '\u0254': 76, // ɔ
  '\u0255': 77, // ɕ
  '\u00e7': 78, // ç
  '\u0256': 80, // ɖ
  '\u00f0': 81, // ð
  '\u02a4': 82, // ʤ
  '\u0259': 83, // ə
  '\u025a': 85, // ɚ
  '\u025b': 86, // ɛ
  '\u025c': 87, // ɜ
  '\u025f': 90, // ɟ
  '\u0261': 92, // ɡ
  '\u0265': 99, // ɥ
  '\u0268': 101, // ɨ
  '\u026a': 102, // ɪ
  '\u029d': 103, // ʝ
  '\u026f': 110, // ɯ
  '\u0270': 111, // ɰ
  '\u014b': 112, // ŋ
  '\u0273': 113, // ɳ
  '\u0272': 114, // ɲ
  '\u0274': 115, // ɴ
  '\u00f8': 116, // ø
  '\u0278': 118, // ɸ
  '\u03b8': 119, // θ
  '\u0153': 120, // œ
  '\u0279': 123, // ɹ
  '\u027e': 125, // ɾ
  '\u027b': 126, // ɻ
  '\u0281': 128, // ʁ
  '\u027d': 129, // ɽ
  '\u0282': 130, // ʂ
  '\u0283': 131, // ʃ
  '\u0288': 132, // ʈ
  '\u02a7': 133, // ʧ
  '\u028a': 135, // ʊ
  '\u028b': 136, // ʋ
  '\u028c': 138, // ʌ
  '\u0263': 139, // ɣ
  '\u0264': 140, // ɤ
  '\u03c7': 142, // χ
  '\u028e': 143, // ʎ
  '\u0292': 147, // ʒ
  '\u0294': 148, // ʔ
  '\u02c8': 156, // ˈ
  '\u02cc': 157, // ˌ
  '\u02d0': 158, // ː
  '\u02b0': 162, // ʰ
  '\u02b2': 164, // ʲ
  '\u2193': 169,
  '\u2192': 171,
  '\u2197': 172,
  '\u2198': 173,
  '\u1d7b': 177,
};

export const KOKORO_MAX_TOKENS = 510;

export interface KokoroWordTokenSpan {
  word: string;
  /** Inclusive index into the padded `[0, ...tokenIds, 0]` input sequence. */
  paddedStart: number;
  /** Exclusive index into the padded `[0, ...tokenIds, 0]` input sequence. */
  paddedEnd: number;
}

export interface KokoroTokenizedChunk {
  /** Unpadded phoneme token IDs (length <= KOKORO_MAX_TOKENS). */
  tokenIds: number[];
  /** Phoneme string matching `tokenIds`. */
  phonemes: string;
  /** Per-word token spans indexed into the padded `[0, ...tokenIds, 0]` tensor. */
  wordSpans: KokoroWordTokenSpan[];
}

/**
 * Converts Kokoro's per-token `durations` tensor into exact word timestamps
 * (in seconds) anchored strictly to the actual generated audio duration.
 */
export function durationsToWordTimings(
  wordSpans: readonly KokoroWordTokenSpan[],
  durations: ArrayLike<number>,
  audioSamples: number,
  sampleRate: number,
  timeOffsetSec = 0,
): WordTiming[] {
  if (wordSpans.length === 0 || durations.length === 0 || audioSamples <= 0 || sampleRate <= 0) {
    return [];
  }

  const totalAudioSec = audioSamples / sampleRate;
  const prefix = new Float64Array(durations.length + 1);
  for (let i = 0; i < durations.length; i++) {
    const val = Number(durations[i]);
    prefix[i + 1] = prefix[i]! + (Number.isFinite(val) && val > 0 ? val : 0);
  }
  const totalDurUnits = prefix[durations.length]!;
  if (totalDurUnits <= 0) return [];

  const secPerUnit = totalAudioSec / totalDurUnits;
  const timings: WordTiming[] = [];

  for (const span of wordSpans) {
    const sIdx = Math.max(0, Math.min(durations.length, span.paddedStart));
    const eIdx = Math.max(sIdx, Math.min(durations.length, span.paddedEnd));
    const startSec = timeOffsetSec + prefix[sIdx]! * secPerUnit;
    const endSec = timeOffsetSec + prefix[eIdx]! * secPerUnit;
    timings.push({
      word: span.word,
      startSec,
      endSec: Math.max(startSec + 0.02, endSec),
    });
  }

  return timings;
}
