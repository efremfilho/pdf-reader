/**
 * Pure JavaScript, MIT-licensed English G2P and Kokoro-82M phoneme tokenizer
 * with exact per-word token ranges for native duration timestamps.
 *
 * Uses `phonemize/en-g2p` (MIT, zero GPL / zero eSpeak NG) supporting both
 * General American (`en-US`) and British RP (`en-GB`) dialects.
 */

import { EnglishG2P, type EnglishDialect } from 'phonemize/en-g2p';
import {
  KOKORO_MAX_TOKENS,
  KOKORO_VOCAB,
  durationsToWordTimings,
  type KokoroTokenizedChunk,
  type KokoroWordTokenSpan,
} from './kokoro-vocab.ts';

export {
  KOKORO_MAX_TOKENS,
  KOKORO_VOCAB,
  durationsToWordTimings,
  type KokoroTokenizedChunk,
  type KokoroWordTokenSpan,
};

const KOKORO_CHUNK_TARGET_TOKENS = 135;
const KOKORO_CLAUSE_SPLIT_MIN_TOKENS = 80;
const PUNCT_ONLY_RE = /^[\s.,!?;:\-—–…"'()[\]{}“”‘’]+$/;
const CLAUSE_PUNCT_RE = /^[.,!?;:\u2014\u2026]+$/;

let usG2p: EnglishG2P | null = null;
let gbG2p: EnglishG2P | null = null;

function getEnglishG2p(dialect: EnglishDialect): EnglishG2P {
  if (dialect === 'en-GB') {
    if (!gbG2p) gbG2p = new EnglishG2P({ dialect: 'en-GB' });
    return gbG2p;
  }
  if (!usG2p) usG2p = new EnglishG2P({ dialect: 'en-US' });
  return usG2p;
}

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

  const g2p = getEnglishG2p(dialect);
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

    // Prefer splitting long sentences cleanly right after clause punctuation (, ; : —)
    // to stay inside Kokoro's optimal <=135-token stability & prosody window.
    if (isPunct && CLAUSE_PUNCT_RE.test(surface) && curIds.length >= KOKORO_CLAUSE_SPLIT_MIN_TOKENS) {
      flushChunk();
    }
  }

  flushChunk();
  return chunks;
}
