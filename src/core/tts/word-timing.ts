/**
 * Pure PCM silence detection and weighted word-timing estimation.
 *
 * When a TTS engine does not provide native word timestamps (e.g. Supertonic 3),
 * this module:
 * 1. Detects actual leading and trailing silence in the PCM waveform via RMS
 *    energy frames so highlights never drift on vocoder padding.
 * 2. Distributes active speech duration across spoken words proportionally to
 *    character length with extra pause weights after punctuation (`,`, `;`, `:`,
 *    `.`, `!`, `?`, `—`).
 * 3. Maps spoken word timings back onto the visible `displayText` `WordSpan`s
 *    so skipped citations or URLs never desynchronize the word highlight.
 */

import type { WordSpan } from '../types.ts';
import type { WordTiming } from './types.ts';

export interface SpeechBounds {
  speechStartSec: number;
  speechEndSec: number;
  durationSec: number;
}

/**
 * Finds the start and end timestamps (in seconds) of active speech in a mono
 * Float32 PCM waveform by scanning 10 ms RMS energy frames.
 */
export function detectSpeechBounds(pcm: Float32Array, sampleRate: number): SpeechBounds {
  const durationSec = sampleRate > 0 ? pcm.length / sampleRate : 0;
  if (pcm.length === 0 || sampleRate <= 0) {
    return { speechStartSec: 0, speechEndSec: 0, durationSec: 0 };
  }

  const frameSize = Math.max(1, Math.round(sampleRate * 0.01)); // 10 ms frames
  const frameCount = Math.ceil(pcm.length / frameSize);
  const frameRms = new Float32Array(frameCount);

  let maxRms = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSize;
    const end = Math.min(pcm.length, start + frameSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = pcm[i]!;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    frameRms[f] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  if (maxRms < 1e-4) {
    return { speechStartSec: 0, speechEndSec: durationSec, durationSec };
  }

  // Adaptive threshold: 3.5% of peak frame RMS, floored at 0.008.
  const threshold = Math.max(0.008, maxRms * 0.035);

  let firstActive = 0;
  while (firstActive < frameCount && frameRms[firstActive]! < threshold) {
    firstActive++;
  }
  let lastActive = frameCount - 1;
  while (lastActive > firstActive && frameRms[lastActive]! < threshold) {
    lastActive--;
  }

  if (firstActive >= frameCount) {
    return { speechStartSec: 0, speechEndSec: durationSec, durationSec };
  }

  // Keep a small 15 ms margin around detected edges to avoid clipping soft consonants.
  const speechStartSec = Math.max(0, (firstActive * frameSize) / sampleRate - 0.015);
  const speechEndSec = Math.min(durationSec, ((lastActive + 1) * frameSize) / sampleRate + 0.015);

  if (speechEndSec - speechStartSec < 0.05) {
    return { speechStartSec: 0, speechEndSec: durationSec, durationSec };
  }

  return { speechStartSec, speechEndSec, durationSec };
}

function trailingPauseWeight(text: string, charEnd: number): number {
  const after = text.slice(charEnd, charEnd + 4);
  if (/^\s*$/.test(after)) return 0;
  const trimmed = after.trimStart();
  const ch = trimmed[0];
  if (!ch) return 0;
  if (ch === '.' || ch === '!' || ch === '?' || ch === '…') return 5.0;
  if (ch === ';' || ch === ':' || ch === '—' || ch === '–') return 3.8;
  if (ch === ',') return 3.0;
  if (ch === ')' || ch === ']' || ch === '"' || ch === '”') {
    const ch2 = trimmed[1];
    if (ch2 === '.' || ch2 === '!' || ch2 === '?') return 5.0;
    if (ch2 === ',') return 3.0;
  }
  return 0;
}

function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Estimates per-word start/end timestamps across `words` within `[speechStartSec, speechEndSec]`.
 * Characters contribute speech duration (with a gentle floor for 1-2 char words),
 * and punctuation following a word adds proportional pause weight before the next word.
 */
export function estimateWordTimings(
  displayText: string,
  displayWords: WordSpan[],
  speechStartSec: number,
  speechEndSec: number,
  spokenText?: string,
): WordSpan[] {
  if (displayWords.length === 0) return [];
  const activeDuration = Math.max(0.05, speechEndSec - speechStartSec);

  // Determine which display words actually appear in `spokenText` (e.g. skip `[1, 2]` or URLs).
  const activeFlags = computeSpokenWordMask(displayWords, spokenText);
  const activeIndices: number[] = [];
  for (let i = 0; i < displayWords.length; i++) {
    if (activeFlags[i]) activeIndices.push(i);
  }
  // Fallback: if nothing matched (e.g. synthesized announcement for a figure/table), spread over all words.
  if (activeIndices.length === 0) {
    for (let i = 0; i < displayWords.length; i++) activeIndices.push(i);
  }

  const wordWeights: number[] = [];
  const pauseWeights: number[] = [];
  let totalWeight = 0;

  for (let k = 0; k < activeIndices.length; k++) {
    const idx = activeIndices[k]!;
    const w = displayWords[idx]!;
    // Base syllable/character weight: slight floor so short words like "a"/"o" stay readable.
    const speechW = Math.max(2.0, w.text.length + 0.6);
    // Pause after word (except after the very last word, whose trailing silence is already trimmed).
    const pauseW = k < activeIndices.length - 1 ? trailingPauseWeight(displayText, w.charEnd) : 0;
    wordWeights.push(speechW);
    pauseWeights.push(pauseW);
    totalWeight += speechW + pauseW;
  }

  const timed = displayWords.map((w) => ({ ...w }));
  let cursor = speechStartSec;

  for (let k = 0; k < activeIndices.length; k++) {
    const idx = activeIndices[k]!;
    const wordDur = (wordWeights[k]! / totalWeight) * activeDuration;
    const pauseDur = (pauseWeights[k]! / totalWeight) * activeDuration;
    timed[idx] = {
      ...timed[idx]!,
      startSec: cursor,
      endSec: cursor + wordDur,
    };
    cursor += wordDur + pauseDur;
  }

  return timed;
}

/**
 * Aligns native engine word timings (e.g. Kokoro timestamped) onto `displayWords`.
 */
export function applyNativeWordTimings(
  displayWords: WordSpan[],
  nativeTimings: WordTiming[],
): WordSpan[] {
  if (displayWords.length === 0 || nativeTimings.length === 0) return displayWords;
  const out = displayWords.map((w) => ({ ...w }));
  let tIdx = 0;

  for (let dIdx = 0; dIdx < out.length && tIdx < nativeTimings.length; dIdx++) {
    const dw = normalizeToken(out[dIdx]!.text);
    if (!dw) continue;

    // Look ahead up to 4 tokens to handle minor punctuation/contraction splits.
    let matched = -1;
    for (let look = tIdx; look < Math.min(nativeTimings.length, tIdx + 4); look++) {
      const tw = normalizeToken(nativeTimings[look]!.word);
      if (tw && (tw === dw || dw.startsWith(tw) || tw.startsWith(dw))) {
        matched = look;
        break;
      }
    }

    if (matched >= 0) {
      out[dIdx] = {
        ...out[dIdx]!,
        startSec: nativeTimings[matched]!.startSec,
        endSec: nativeTimings[matched]!.endSec,
      };
      tIdx = matched + 1;
    }
  }

  return out;
}

/**
 * Binary/linear search returning the active `WordSpan` at `currentTimeSec`
 * (or the most recently started word during an inter-word pause).
 */
export function findActiveWordAtTime(words: WordSpan[], currentTimeSec: number): WordSpan | null {
  let candidate: WordSpan | null = null;
  for (const w of words) {
    if (w.startSec === undefined || w.endSec === undefined) continue;
    if (currentTimeSec >= w.startSec && currentTimeSec <= w.endSec) {
      return w;
    }
    if (currentTimeSec > w.endSec) {
      candidate = w;
    } else if (currentTimeSec < w.startSec) {
      break;
    }
  }
  return candidate;
}

function computeSpokenWordMask(displayWords: WordSpan[], spokenText?: string): boolean[] {
  if (!spokenText) return displayWords.map(() => true);
  const spokenTokens = (spokenText.match(/[\p{L}\p{N}]+/gu) ?? []).map(normalizeToken).filter(Boolean);
  if (spokenTokens.length === 0) return displayWords.map(() => true);

  const mask = displayWords.map(() => false);
  let sIdx = 0;

  for (let dIdx = 0; dIdx < displayWords.length && sIdx < spokenTokens.length; dIdx++) {
    const dw = normalizeToken(displayWords[dIdx]!.text);
    if (!dw) continue;

    // Check immediate match or tiny lookahead (to skip citation numbers or URL fragments).
    if (spokenTokens[sIdx] === dw) {
      mask[dIdx] = true;
      sIdx++;
      continue;
    }

    let foundAt = -1;
    for (let look = sIdx + 1; look < Math.min(spokenTokens.length, sIdx + 3); look++) {
      if (spokenTokens[look] === dw) {
        foundAt = look;
        break;
      }
    }
    if (foundAt >= 0) {
      mask[dIdx] = true;
      sIdx = foundAt + 1;
    }
  }

  return mask;
}
