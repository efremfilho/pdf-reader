/**
 * Zero-DOM-overhead sentence & word highlighting using the CSS Custom Highlight API
 * (`::highlight(reader-sentence)` and `::highlight(reader-word)`).
 * Falls back gracefully to a sentence-level data attribute on browsers without `CSS.highlights`.
 */

import type { WordSpan } from '../core/types.ts';

const SENTENCE_HIGHLIGHT_NAME = 'reader-sentence';
const WORD_HIGHLIGHT_NAME = 'reader-word';

interface CssHighlightsRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

function getCssHighlights(): CssHighlightsRegistry | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  return (CSS as unknown as { highlights?: CssHighlightsRegistry }).highlights ?? null;
}

function createHighlight(range: Range): unknown | null {
  const Ctor = (globalThis as unknown as { Highlight?: new (...ranges: AbstractRange[]) => unknown })
    .Highlight;
  if (!Ctor) return null;
  return new Ctor(range);
}

export class ReaderHighlighter {
  private activeSentenceEl: HTMLElement | null = null;
  private activeBlockEl: HTMLElement | null = null;
  private activeSentenceId: string | null = null;
  private activeWordKey: string | null = null;

  private scrollToReadingSweetSpot(el: HTMLElement): void {
    const container = el.closest<HTMLElement>('.main-scroll');
    if (container && typeof container.scrollTo === 'function') {
      const scRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      if (scRect.height > 120) {
        const relTop = (elRect.top - scRect.top) / scRect.height;
        const relBottom = (elRect.bottom - scRect.top) / scRect.height;
        // Keep reading flow calm: skip jittery micro-scrolls when the active sentence
        // already sits comfortably inside the middle eye-level reading band (22%–66%).
        if (relTop >= 0.22 && relBottom <= 0.66) {
          return;
        }
        // Position the active sentence around 36% from the top (eye-level sweet spot,
        // leaving ~64% upcoming context visible below just like Speechify).
        const targetTop = Math.max(
          0,
          container.scrollTop + (elRect.top - scRect.top) - scRect.height * 0.36,
        );
        container.scrollTo({ top: targetTop, behavior: 'smooth' });
        return;
      }
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /**
   * Highlights the sentence element matching `sentenceId`, tags its parent block
   * for Speechify-style Focus Mode, and smoothly scrolls into the reading sweet spot.
   */
  setActiveSentence(sentenceId: string | null, autoScroll: boolean): HTMLElement | null {
    if (this.activeSentenceId === sentenceId && this.activeSentenceEl?.isConnected) {
      if (autoScroll) {
        this.scrollToReadingSweetSpot(this.activeSentenceEl);
      }
      return this.activeSentenceEl;
    }

    if (this.activeSentenceEl) {
      delete this.activeSentenceEl.dataset.activeSentence;
      this.activeSentenceEl.removeAttribute('aria-current');
      this.activeSentenceEl = null;
    }
    if (this.activeBlockEl) {
      delete this.activeBlockEl.dataset.activeBlock;
      this.activeBlockEl = null;
    }
    this.activeSentenceId = sentenceId;
    this.activeWordKey = null;

    const registry = getCssHighlights();
    registry?.delete(WORD_HIGHLIGHT_NAME);

    if (!sentenceId) {
      registry?.delete(SENTENCE_HIGHLIGHT_NAME);
      return null;
    }

    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(sentenceId) : sentenceId;
    const el = document.querySelector<HTMLElement>(`[data-sentence-id="${escaped}"]`);
    if (!el) {
      registry?.delete(SENTENCE_HIGHLIGHT_NAME);
      return null;
    }

    el.dataset.activeSentence = 'true';
    el.setAttribute('aria-current', 'location');
    this.activeSentenceEl = el;

    const blockEl = el.closest<HTMLElement>('[data-block-id]');
    if (blockEl) {
      blockEl.dataset.activeBlock = 'true';
      this.activeBlockEl = blockEl;
    }

    if (registry) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const hl = createHighlight(range);
      if (hl) registry.set(SENTENCE_HIGHLIGHT_NAME, hl);
    }

    if (autoScroll) {
      this.scrollToReadingSweetSpot(el);
    }

    return el;
  }

  /**
   * Highlights the active word inside the currently highlighted sentence using
   * a `Range` over its `Text` node (zero extra DOM elements per word).
   */
  setActiveWord(sentenceId: string, word: WordSpan | null): void {
    const key = word ? `${sentenceId}:${word.charStart}:${word.charEnd}` : null;
    if (key === this.activeWordKey) return;
    this.activeWordKey = key;

    const registry = getCssHighlights();
    if (!word) {
      registry?.delete(WORD_HIGHLIGHT_NAME);
      if (this.activeSentenceEl) delete this.activeSentenceEl.dataset.activeWord;
      return;
    }

    let el = this.activeSentenceEl;
    if (!el || !el.isConnected || this.activeSentenceId !== sentenceId) {
      el = this.setActiveSentence(sentenceId, false);
    }
    if (!el) return;

    el.dataset.activeWord = word.text;

    if (!registry) return;
    const textNode = findFirstTextNode(el);
    if (!textNode) return;
    const maxLen = textNode.data.length;
    const start = Math.max(0, Math.min(maxLen, word.charStart));
    const end = Math.max(start, Math.min(maxLen, word.charEnd));
    if (end <= start) {
      registry.delete(WORD_HIGHLIGHT_NAME);
      return;
    }

    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    const hl = createHighlight(range);
    if (hl) {
      registry.set(WORD_HIGHLIGHT_NAME, hl);
    }
  }

  clear(): void {
    if (this.activeSentenceEl) {
      delete this.activeSentenceEl.dataset.activeSentence;
      delete this.activeSentenceEl.dataset.activeWord;
      this.activeSentenceEl.removeAttribute('aria-current');
      this.activeSentenceEl = null;
    }
    if (this.activeBlockEl) {
      delete this.activeBlockEl.dataset.activeBlock;
      this.activeBlockEl = null;
    }
    this.activeSentenceId = null;
    this.activeWordKey = null;
    const registry = getCssHighlights();
    registry?.delete(SENTENCE_HIGHLIGHT_NAME);
    registry?.delete(WORD_HIGHLIGHT_NAME);
  }
}

function findFirstTextNode(el: Node): Text | null {
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) return child as Text;
    const nested = findFirstTextNode(child);
    if (nested) return nested;
  }
  return null;
}
