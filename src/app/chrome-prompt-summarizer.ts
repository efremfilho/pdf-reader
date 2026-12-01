/**
 * Level 1 `VisualSummarizer`: Chrome Built-in Prompt API (`LanguageModel`) with
 * image input.
 *
 * Key rules:
 * - Runs strictly on the main window (Chrome's Prompt API is not exposed in workers).
 * - Downloads zero weights inside the app.
 * - Verifies `LanguageModel.availability()` with explicit `expectedInputs` (image + text
 *   in the document language) and `expectedOutputs` (document language) before use,
 *   so unsupported languages (e.g. Portuguese before Chrome adds it) fall through cleanly.
 */

import { buildVisualSummaryPrompt, cleanSpokenSummary } from '../core/visual/prompts.ts';
import type {
  VisualSummarizeInput,
  VisualSummarizeResult,
  VisualSummarizer,
} from '../core/visual/types.ts';

export interface ChromeLanguageModelExpected {
  type: 'text' | 'image' | 'audio';
  languages?: string[];
}

export interface ChromeLanguageModelSession {
  prompt(
    input:
      | string
      | Array<{
          role: 'system' | 'user' | 'assistant';
          content: Array<{ type: 'text'; value: string } | { type: 'image'; value: Blob | ImageBitmap }>;
        }>,
    options?: { signal?: AbortSignal },
  ): Promise<string>;
  destroy?: () => void;
}

export interface ChromeLanguageModelStatic {
  availability(options?: {
    expectedInputs?: ChromeLanguageModelExpected[];
    expectedOutputs?: ChromeLanguageModelExpected[];
  }): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  create(options?: {
    expectedInputs?: ChromeLanguageModelExpected[];
    expectedOutputs?: ChromeLanguageModelExpected[];
    signal?: AbortSignal;
  }): Promise<ChromeLanguageModelSession>;
}

/**
 * Languages currently supported by Chrome's built-in `LanguageModel` (Prompt API).
 * Checking this before calling `LanguageModel.availability()` prevents Chrome from
 * logging an "Unsupported LanguageModel API languages were specified" console error
 * on Portuguese documents until Chrome ships `pt` support.
 */
const SUPPORTED_CHROME_PROMPT_LANGS: ReadonlySet<string> = new Set(['en', 'es', 'ja', 'de', 'fr']);

function getLanguageModelApi(): ChromeLanguageModelStatic | null {
  const g = globalThis as unknown as { LanguageModel?: ChromeLanguageModelStatic };
  if (!g.LanguageModel || typeof g.LanguageModel.availability !== 'function') {
    return null;
  }
  return g.LanguageModel;
}

export class ChromePromptVisualSummarizer implements VisualSummarizer {
  readonly id = 'chrome-prompt-api' as const;
  private sessions = new Map<string, ChromeLanguageModelSession>();
  private availabilityCache = new Map<'pt' | 'en', boolean>();

  private buildCapabilityOptions(lang: 'pt' | 'en') {
    return {
      expectedInputs: [
        { type: 'image' as const },
        { type: 'text' as const, languages: [lang] },
      ],
      expectedOutputs: [{ type: 'text' as const, languages: [lang] }],
    };
  }

  async isAvailable(lang: 'pt' | 'en'): Promise<boolean> {
    const cached = this.availabilityCache.get(lang);
    if (cached !== undefined) return cached;
    if (!SUPPORTED_CHROME_PROMPT_LANGS.has(lang)) {
      this.availabilityCache.set(lang, false);
      return false;
    }
    const api = getLanguageModelApi();
    if (!api) return false;
    try {
      const status = await api.availability(this.buildCapabilityOptions(lang));
      const available = status === 'available';
      this.availabilityCache.set(lang, available);
      return available;
    } catch {
      this.availabilityCache.set(lang, false);
      return false;
    }
  }

  private async getOrCreateSession(
    lang: 'pt' | 'en',
    signal?: AbortSignal,
  ): Promise<ChromeLanguageModelSession> {
    const existing = this.sessions.get(lang);
    if (existing) return existing;
    const api = getLanguageModelApi();
    if (!api) throw new Error('Chrome Prompt API (LanguageModel) is unavailable');
    const session = await api.create({
      ...this.buildCapabilityOptions(lang),
      signal,
    });
    this.sessions.set(lang, session);
    return session;
  }

  async summarize(
    input: VisualSummarizeInput,
    signal?: AbortSignal,
  ): Promise<VisualSummarizeResult> {
    const t0 = performance.now();
    const session = await this.getOrCreateSession(input.lang, signal);
    const promptText = buildVisualSummaryPrompt(input);

    const content: Array<
      { type: 'text'; value: string } | { type: 'image'; value: Blob }
    > = [];
    if (input.imagePng && input.imagePng.byteLength > 0) {
      const copy = new Uint8Array(input.imagePng.byteLength);
      copy.set(input.imagePng);
      content.push({ type: 'image', value: new Blob([copy], { type: 'image/png' }) });
    }
    content.push({ type: 'text', value: promptText });

    const raw = await session.prompt([{ role: 'user', content }], { signal });
    const cleaned = cleanSpokenSummary(raw);

    return {
      summary: cleaned,
      source: 'chrome-prompt-api',
      isAiGenerated: cleaned.length > 0,
      elapsedMs: performance.now() - t0,
    };
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      try {
        session.destroy?.();
      } catch {
        // ignore destroy errors
      }
    }
    this.sessions.clear();
    this.availabilityCache.clear();
  }
}
