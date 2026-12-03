/**
 * Builds the filtered reading queue from a `Doc` according to user skip options
 * (footnotes, citations, URLs, formulas, and table/figure mode).
 */

import { extractWordSpans } from '../text-utils.ts';
import type { Block, Doc } from '../types.ts';
import type { ReadingQueueItem, SkipOptions } from './types.ts';

// Bracketed numeric/alpha citations: `[1]`, `[1, 2]`, `[12–15]`, `[Smith 2024]`
const BRACKET_CITATION_RE = /\s*\[(?:\d+(?:\s*[-–—,]\s*\d+)*|[A-Z][a-zA-Z]+(?:\s+et\s+al\.?)?,?\s*\d{4}[a-z]?)\]/g;
// Parenthetical author-year citations: `(Smith et al., 2024)`, `(Silva, 2023; Doe, 2024)`
const PAREN_CITATION_RE =
  /\s*\([A-ZÀ-Ü][A-Za-zÀ-ÿ-]+(?:\s+et\s+al\.?|\s+(?:&|and|e)\s+[A-ZÀ-Ü][A-Za-zÀ-ÿ-]+)?,?\s*\d{4}[a-z]?(?:;\s*[A-ZÀ-Ü][^)]*\d{4}[a-z]?)*\)/g;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s)\]>]+/gi;

// Average spoken rate at 1x speed (~14.5 characters/sec for PT & EN).
const CHARS_PER_SEC_1X = 14.5;

export function sanitizeSpokenText(text: string, skip: SkipOptions): string {
  return cleanSpokenText(maskDelimiters(text, skip), skip);
}

// Keep character offsets intact so a pair spanning two sentences can be
// removed from speech while each sentence still points at its original text.
function maskDelimiters(text: string, skip: SkipOptions): string {
  if (!skip.skipParentheses && !skip.skipBrackets && !skip.skipBraces) return text;
  const enabled: Record<string, boolean> = {
    '(': skip.skipParentheses, '[': skip.skipBrackets, '{': skip.skipBraces,
  };
  const opener: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const stack: number[] = [];
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch in enabled) stack.push(i);
    if (!(ch in opener)) continue;
    const start = stack.at(-1);
    if (start === undefined || text[start] !== opener[ch]) {
      stack.length = 0;
      continue;
    }
    stack.pop();
    if (enabled[text[start]!]) {
      while (ranges.length && ranges[ranges.length - 1]![0] > start) ranges.pop();
      ranges.push([start, i + 1]);
    }
  }
  if (!ranges.length) return text;
  const parts: string[] = [];
  let offset = 0;
  for (const [start, end] of ranges) {
    parts.push(text.slice(offset, start), ' '.repeat(end - start));
    offset = end;
  }
  parts.push(text.slice(offset));
  return parts.join('');
}

function cleanSpokenText(text: string, skip: SkipOptions): string {
  let out = text;

  if (skip.skipUrls) {
    out = out.replace(URL_RE, '');
  }

  if (skip.skipCitations) {
    out = out.replace(BRACKET_CITATION_RE, '');
    out = out.replace(PAREN_CITATION_RE, '');
  }

  // Clean up orphan punctuation/spaces left after removals.
  out = out
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  return out;
}

function buildVisualAnnouncement(
  block: Block,
  lang: 'pt' | 'en',
  mode: 'summary' | 'caption',
  visualIndex: number,
  skip: SkipOptions,
): { displayText: string; spokenText: string } | null {
  const isTable = block.type === 'table';
  const defaultPrefix =
    lang === 'pt'
      ? isTable
        ? `Tabela ${visualIndex}`
        : `Figura ${visualIndex}`
      : isTable
        ? `Table ${visualIndex}`
        : `Figure ${visualIndex}`;

  const rawCaption = block.caption?.trim() || '';
  const hasExplicitLabel = /^(?:table|tabela|figure|figura|fig\.?)\s+\d+/i.test(rawCaption);
  const captionPart = rawCaption
    ? hasExplicitLabel
      ? rawCaption
      : `${defaultPrefix}. ${rawCaption}`
    : defaultPrefix;

  const summaryPart = mode === 'summary' && block.summary?.trim() ? block.summary.trim() : '';
  const combinedDisplay = summaryPart ? `${captionPart} ${summaryPart}` : captionPart;
  const combinedSpoken = sanitizeSpokenText(combinedDisplay, skip);
  if (!combinedSpoken) return null;

  return {
    displayText: combinedDisplay,
    spokenText: combinedSpoken,
  };
}

export function estimateSentenceDuration1x(spokenText: string): number {
  const cleanLen = spokenText.trim().length;
  return Math.max(0.8, cleanLen / CHARS_PER_SEC_1X);
}

/**
 * Produces the ordered list of speakable items for a `Doc`, applying all
 * content-skipping toggles cleanly while preserving stable `sentenceId`s
 * matching the DOM `<span data-sentence-id="...">` elements.
 */
export function buildReadingQueue(doc: Doc, skip: SkipOptions): ReadingQueueItem[] {
  if (doc.isScanned) return [];

  const queue: ReadingQueueItem[] = [];
  let tableCounter = 0;
  let figureCounter = 0;

  const skipDelimiters = skip.skipParentheses || skip.skipBrackets || skip.skipBraces;
  const spokenBlocks = doc.blocks.filter(block =>
    !(block.type === 'footnote' && skip.skipFootnotes) && !(block.type === 'formula' && skip.skipFormulas)
  );
  const mask = skipDelimiters
    ? maskDelimiters(spokenBlocks.filter(b => b.type !== 'table' && b.type !== 'figure')
        .flatMap(b => b.sentences.map(sentence => sentence.displayText)).join(' '), skip)
    : null;
  let offset = 0;
  for (const block of spokenBlocks) {
    if (block.type === 'table' || block.type === 'figure') {
      if (block.type === 'table') tableCounter++;
      else figureCounter++;

      if (skip.visualsMode === 'skip') continue;

      const idx = block.type === 'table' ? tableCounter : figureCounter;
      const announcement = buildVisualAnnouncement(
        block,
        doc.language,
        skip.visualsMode,
        idx,
        skip,
      );
      if (!announcement) continue;

      const sentenceId = block.sentences[0]?.id ?? `${block.id}-visual`;
      queue.push({
        queueIndex: queue.length,
        blockId: block.id,
        blockType: block.type,
        pageIndex: block.pageIndex,
        sentenceId,
        displayText: block.caption || announcement.displayText,
        spokenText: announcement.spokenText,
        displayWords: extractWordSpans(block.caption || announcement.displayText, doc.language),
        estimatedDurationSec: estimateSentenceDuration1x(announcement.spokenText),
      });
      continue;
    }

    for (const sentence of block.sentences) {
      const end = offset + sentence.displayText.length;
      const visibleSpeech = mask?.slice(offset, end) ?? sentence.displayText;
      const spokenText = cleanSpokenText(visibleSpeech, skip);
      offset = end + 1;
      if (!spokenText || !/[\p{L}\p{N}]/u.test(spokenText)) continue;

      queue.push({
        queueIndex: queue.length,
        blockId: block.id,
        blockType: block.type,
        pageIndex: block.pageIndex,
        sentenceId: sentence.id,
        displayText: sentence.displayText,
        spokenText,
        displayWords: mask ? sentence.words.filter(w => visibleSpeech.slice(w.charStart, w.charEnd).trim()) : sentence.words,
        estimatedDurationSec: estimateSentenceDuration1x(spokenText),
      });
    }
  }

  return queue;
}

/**
 * Estimates elapsed and remaining listening time (in real wall-clock seconds
 * at the active `playbackSpeed`), using real synthesized durations whenever
 * known and character-based estimates for remaining unsynthesized sentences.
 */
export function computePlaybackProgressTimes(
  queue: ReadingQueueItem[],
  currentIndex: number,
  currentAudioTimeSec: number,
  realDurations1x: ReadonlyMap<string, number>,
  playbackSpeed: number,
): { elapsedSec: number; remainingSec: number; totalSec: number } {
  const speed = Math.max(0.5, Math.min(4.0, playbackSpeed || 1.0));
  let elapsed1x = 0;
  let total1x = 0;

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]!;
    const dur1x = realDurations1x.get(item.sentenceId) ?? item.estimatedDurationSec;
    total1x += dur1x;
    if (i < currentIndex) {
      elapsed1x += dur1x;
    } else if (i === currentIndex) {
      elapsed1x += Math.min(dur1x, Math.max(0, currentAudioTimeSec));
    }
  }

  const remaining1x = Math.max(0, total1x - elapsed1x);
  return {
    elapsedSec: elapsed1x / speed,
    remainingSec: remaining1x / speed,
    totalSec: total1x / speed,
  };
}
