/**
 * Pure JavaScript, MIT-licensed English G2P and Kokoro-82M phoneme tokenizer
 * with exact per-word token ranges for native duration timestamps.
 *
 * Uses `phonemize/en-g2p` (MIT, zero GPL / zero eSpeak NG) supporting both
 * General American (`en-US`) and British RP (`en-GB`) dialects.
 */

import { EnglishG2P, type EnglishDialect } from 'phonemize/en-g2p';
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
const KOKORO_CHUNK_TARGET_TOKENS = 420;

const PUNCT_ONLY_RE = /^[\s.,!?;:\-—–…"'()[\]{}“”‘’]+$/;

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

const usG2p = new EnglishG2P({ dialect: 'en-US' });
const gbG2p = new EnglishG2P({ dialect: 'en-GB' });

const SURFACE_TOKEN_RE =
  /\$?\d+(?:,\d{3})*(?:\.\d+)?%?(?:st|nd|rd|th)?|[A-Za-z]+(?:['’][A-Za-z]+)*|[.,!?;:\u2014\u2026()"“”]/g;

/**
 * Normalizes standard IPA emitted by `phonemize/en-g2p` into characters
 * strictly present in Kokoro's 114-token vocabulary.
 */
export function normalizeIpaForKokoro(ipa: string): string {
  return ipa
    .replace(/\u026b/g, 'l') // velarized dark L (ɫ) -> l
    .replace(/\u025d/g, '\u025c\u0279') // stressed rhotic vowel (ɝ) -> ɜɹ
    .replace(/g/g, '\u0261') // ASCII g -> IPA ɡ
    .replace(/r/g, '\u0279') // ASCII r -> alveolar approximant ɹ
    .replace(/\u0361/g, '') // tie bar
    .replace(/\u2013/g, '\u2014') // en-dash -> em-dash
    .replace(/\.\.\./g, '\u2026');
}

export function cleanTextForKokoro(text: string): string {
  return text
    .replace(/[\u2018\u2019´`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013/g, '\u2014')
    .replace(/\s+/g, ' ')
    .trim();
}

function encodePhonemeString(ipa: string): { ids: number[]; text: string } {
  const normalized = normalizeIpaForKokoro(ipa);
  const ids: number[] = [];
  let text = '';
  for (const ch of normalized) {
    const id = KOKORO_VOCAB[ch];
    if (id !== undefined && id !== 0) {
      ids.push(id);
      text += ch;
    }
  }
  return { ids, text };
}

function phonemizeSurfaceWord(
  g2p: EnglishG2P,
  surfaceWord: string,
  dialect: EnglishDialect,
  prevWord?: string,
  nextWord?: string,
): { ids: number[]; text: string } {
  const expanded = g2p.preProcess(surfaceWord);
  const subWords = expanded.match(/[A-Za-z']+/g) ?? [];
  if (subWords.length === 0) return { ids: [], text: '' };

  const allIds: number[] = [];
  let allText = '';

  for (let i = 0; i < subWords.length; i++) {
    const sw = subWords[i]!;
    const pos =
      subWords.length === 1
        ? g2p.tagWord(sw, { prev: prevWord, next: nextWord }).pos
        : g2p.tagWord(sw, { prev: subWords[i - 1], next: subWords[i + 1] }).pos;
    const rawIpa = g2p.predict(sw, dialect, pos) ?? sw.toLowerCase();
    const encoded = encodePhonemeString(rawIpa);
    if (encoded.ids.length === 0) continue;

    if (allIds.length > 0) {
      allIds.push(KOKORO_VOCAB[' ']!);
      allText += ' ';
    }
    for (const id of encoded.ids) allIds.push(id);
    allText += encoded.text;
  }

  return { ids: allIds, text: allText };
}

/**
 * Tokenizes English text into one or more Kokoro chunks (<= 510 tokens each)
 * while tracking exact padded token index spans for every spoken word so
 * Kokoro's native `durations` output maps straight into word timestamps.
 */
export function tokenizeEnglishForKokoro(
  text: string,
  dialect: EnglishDialect = 'en-US',
): KokoroTokenizedChunk[] {
  const clean = cleanTextForKokoro(text);
  if (!clean) return [];

  const g2p = dialect === 'en-GB' ? gbG2p : usG2p;
  const rawMatches = clean.match(SURFACE_TOKEN_RE) ?? [];
  if (rawMatches.length === 0) return [];

  const chunks: KokoroTokenizedChunk[] = [];
  let curIds: number[] = [];
  let curPhonemes = '';
  let curSpans: KokoroWordTokenSpan[] = [];

  const flushChunk = () => {
    if (curIds.length === 0) return;
    chunks.push({
      tokenIds: curIds,
      phonemes: curPhonemes,
      wordSpans: curSpans,
    });
    curIds = [];
    curPhonemes = '';
    curSpans = [];
  };

  for (let idx = 0; idx < rawMatches.length; idx++) {
    const surface = rawMatches[idx]!;
    const isPunct = PUNCT_ONLY_RE.test(surface);
    const prevWord = idx > 0 && !PUNCT_ONLY_RE.test(rawMatches[idx - 1]!) ? rawMatches[idx - 1] : undefined;
    const nextWord =
      idx + 1 < rawMatches.length && !PUNCT_ONLY_RE.test(rawMatches[idx + 1]!)
        ? rawMatches[idx + 1]
        : undefined;

    const encoded = isPunct
      ? encodePhonemeString(surface)
      : phonemizeSurfaceWord(g2p, surface, dialect, prevWord, nextWord);

    if (encoded.ids.length === 0) continue;

    // Need a space separator before words (not before closing/trailing punctuation).
    const needsSpace =
      curIds.length > 0 &&
      !isPunct &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB[' '] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['('] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['\u201c'];

    const projectedLen = curIds.length + (needsSpace ? 1 : 0) + encoded.ids.length;
    if (curIds.length > 0 && projectedLen > KOKORO_CHUNK_TARGET_TOKENS) {
      flushChunk();
    }

    const addSpaceNow =
      curIds.length > 0 &&
      !isPunct &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB[' '] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['('] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['\u201c'];

    if (addSpaceNow) {
      curIds.push(KOKORO_VOCAB[' ']!);
      curPhonemes += ' ';
    }

    // Account for leading pad token `0` in `[0, ...tokenIds, 0]`.
    const paddedStart = 1 + curIds.length;
    for (const id of encoded.ids) {
      if (curIds.length >= KOKORO_MAX_TOKENS) break;
      curIds.push(id);
    }
    curPhonemes += encoded.text.slice(0, curIds.length - (paddedStart - 1));
    const paddedEnd = 1 + curIds.length;

    if (!isPunct && paddedEnd > paddedStart) {
      curSpans.push({
        word: surface,
        paddedStart,
        paddedEnd,
      });
    }
  }

  flushChunk();
  return chunks;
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
