/**
 * Pure text normalization, dehyphenation, language detection, and sentence/word
 * segmentation utilities using `Intl.Segmenter` with abbreviation handling.
 */

import type { Sentence, WordSpan } from './types.ts';

/**
 * Normalizes a margin line for cross-page repetition detection by stripping
 * numbers/page counters and collapsing whitespace.
 */
export function normalizeMarginSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[—–\-|•·]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Joins wrapped lines of a paragraph while undoing end-of-line hyphenation
 * (e.g. `architec-` + `tural` -> `architectural`, `proces-` + `samento` -> `processamento`).
 */
export function dehyphenateLines(lines: string[]): string {
  let result = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!result) {
      result = line;
      continue;
    }
    // Undo soft/hard word-break hyphenation when previous line ends with <letter>-
    // and next line continues with a lowercase letter.
    if (
      /[A-Za-zÀ-ÖØ-öø-ÿ][\u00AD-]$/.test(result) &&
      !/\s-$/.test(result) &&
      !/--$/.test(result) &&
      /^[a-zà-öø-ÿ]/.test(line)
    ) {
      result = result.slice(0, -1) + line;
    } else {
      result += ' ' + line;
    }
  }
  return result.replace(/\s+/g, ' ').trim();
}

/**
 * Checks whether a paragraph appears to end mid-sentence and the next block
 * continues it across a column or page boundary.
 */
export function shouldMergeParagraphs(prevText: string, nextText: string): boolean {
  const prev = prevText.trim();
  const next = nextText.trim();
  if (!prev || !next) return false;
  // Do not merge if previous ends with terminal punctuation.
  if (/[.!?:;…)"”\]»]$/.test(prev)) return false;
  // Merge if next starts with lowercase letter, opening paren/quote, or continuation word.
  return /^[a-zà-öø-ÿ(,"“‘'\[]/.test(next);
}

/**
 * Joins two split paragraph fragments, undoing trailing hyphenation if present.
 */
export function mergeParagraphTexts(prevText: string, nextText: string): string {
  return dehyphenateLines([prevText, nextText]);
}

const PT_STOPWORDS = new Set([
  'de', 'da', 'do', 'dos', 'das', 'que', 'para', 'com', 'uma', 'um', 'não',
  'são', 'como', 'por', 'mais', 'este', 'esta', 'entre', 'sobre', 'também',
  'pelo', 'pela', 'nos', 'nas', 'aos', 'em', 'no', 'na', 'os', 'as', 'ou',
  'se', 'ao', 'foi', 'ser', 'sem', 'página', 'figura', 'tabela', 'resumo',
  'introdução', 'conclusão',
]);

const EN_STOPWORDS = new Set([
  'the', 'and', 'of', 'to', 'in', 'for', 'with', 'that', 'this', 'from',
  'are', 'can', 'which', 'between', 'without', 'page', 'figure', 'table',
  'abstract', 'introduction', 'conclusion', 'across', 'each', 'when', 'where',
]);

/**
 * Lightweight deterministic language detector (`pt` vs `en`).
 */
export function detectLanguage(text: string): 'pt' | 'en' {
  const sample = text.slice(0, 6000).toLowerCase();
  const words = sample.match(/[a-zà-öø-ÿ]+/g) ?? [];
  let ptScore = 0;
  let enScore = 0;

  for (const w of words) {
    if (PT_STOPWORDS.has(w)) ptScore += 2;
    if (EN_STOPWORDS.has(w)) enScore += 2;
  }

  // Portuguese-specific diacritics are a strong signal.
  const ptDiacritics = sample.match(/[ãõçáéíóúâêôà]/g)?.length ?? 0;
  ptScore += ptDiacritics * 1.5;

  return ptScore > enScore ? 'pt' : 'en';
}

const ABBREVIATION_END_RE =
  /(?:\b(?:et\s+al|fig|figs|tab|eq|ref|refs|vol|no|nos|pp|p|e\.g|i\.e|vs|dr|dra|prof|mr|mrs|ms|sr|sra|st|cf|etc|approx|cap|pág|art|inc|ltd|jr|ph\.d|p\.\s*ex)|^[0-9]+|[A-Z])\.\s*$/i;

const MULTI_DOT_CONTINUATION_RE = /^(?:ex\.|al\.|e\.|g\.)/i;

/**
 * Extracts word spans with character offsets inside a sentence string using `Intl.Segmenter`.
 */
export function extractWordSpans(text: string, lang: string): WordSpan[] {
  const words: WordSpan[] = [];
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter(lang === 'pt' ? 'pt-BR' : 'en-US', {
      granularity: 'word',
    });
    for (const part of seg.segment(text)) {
      if (!part.isWordLike) continue;
      words.push({
        text: part.segment,
        charStart: part.index,
        charEnd: part.index + part.segment.length,
      });
    }
    return words;
  }

  const re = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    words.push({
      text: m[0],
      charStart: m.index,
      charEnd: m.index + m[0].length,
    });
  }
  return words;
}

/**
 * Splits block text into sentences using `Intl.Segmenter`, repairing false breaks
 * caused by common academic and Portuguese/English abbreviations (`et al.`, `Fig.`,
 * `e.g.`, `i.e.`, `p. ex.`, numbered prefixes like `1.`).
 */
export function splitSentences(text: string, lang: string, blockId: string): Sentence[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const rawSegments: string[] = [];
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(lang === 'pt' ? 'pt-BR' : 'en-US', {
      granularity: 'sentence',
    });
    for (const seg of segmenter.segment(cleaned)) {
      if (seg.segment.trim()) {
        rawSegments.push(seg.segment);
      }
    }
  } else {
    rawSegments.push(...cleaned.split(/(?<=[.!?])\s+/));
  }

  const merged: string[] = [];
  for (const seg of rawSegments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;

    if (merged.length > 0) {
      const prev = merged[merged.length - 1]!;
      const prevEndsWithAbbrev = ABBREVIATION_END_RE.test(prev);
      const nextStartsLowerOrDigit = /^[a-zà-öø-ÿ0-9(,]/.test(trimmed);
      const isNumberedPrefix = /^\d+(?:\.\d+)*\.$/.test(prev);
      const isTwoPartAbbrev =
        /(?:\bp\.|\be\.|\bi\.|\bet)\s*$/i.test(prev) && MULTI_DOT_CONTINUATION_RE.test(trimmed);
      const isFigureRef = /\b(?:fig|figs|tab|eq|pág|vol|no|cap)\.$/i.test(prev) && /^\d/.test(trimmed);
      const isTrailingCommaAbbrev = /\b(?:et\s+al|e\.g|i\.e|p\.\s*ex)\.$/i.test(prev);

      if (
        isNumberedPrefix ||
        isTwoPartAbbrev ||
        isFigureRef ||
        isTrailingCommaAbbrev ||
        (prevEndsWithAbbrev && nextStartsLowerOrDigit)
      ) {
        merged[merged.length - 1] = `${prev} ${trimmed}`.replace(/\s+/g, ' ');
        continue;
      }
    }
    merged.push(trimmed);
  }

  return merged.map((displayText, index) => ({
    id: `${blockId}-s${index}`,
    displayText,
    spokenText: displayText,
    words: extractWordSpans(displayText, lang),
  }));
}
