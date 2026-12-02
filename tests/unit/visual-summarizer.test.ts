import { describe, expect, it } from 'vitest';
import type { Block, Doc } from '../../src/core/types.ts';
import {
  orderVisualBlocksAhead,
  runBackgroundVisualSummaries,
  selectVisualSummarizer,
} from '../../src/core/visual/background-summarizer.ts';
import { CaptionOnlyVisualSummarizer } from '../../src/core/visual/caption-summarizer.ts';
import { buildVisualSummaryPrompt, cleanSpokenSummary } from '../../src/core/visual/prompts.ts';
import type { VisualSummarizer, VisualSummarizerId } from '../../src/core/visual/types.ts';

function makeMockSummarizer(
  id: VisualSummarizerId,
  availableLangs: string[],
  replyPrefix: string,
  calls: string[] = [],
): VisualSummarizer {
  return {
    id,
    async isAvailable(lang) {
      return availableLangs.includes(lang);
    },
    async summarize(input) {
      calls.push(input.blockId);
      return {
        summary: `${replyPrefix} ${input.blockId}.`,
        source: id,
        isAiGenerated: id !== 'caption-only',
        elapsedMs: 5,
      };
    },
    dispose() {},
  };
}

function makeVisualBlock(
  id: string,
  type: 'table' | 'figure',
  caption: string,
  y0 = 100,
): Block {
  return {
    id,
    type,
    pageIndex: 0,
    bbox: { x0: 48, y0, x1: 500, y1: y0 + 120 },
    text: type === 'table' ? 'Runtime WebGPU 2.1' : '',
    caption,
    tableRows:
      type === 'table'
        ? [
            ['Runtime', 'First Audio (s)'],
            ['WebGPU', '2.1'],
            ['WASM', '6.4'],
          ]
        : undefined,
    sentences: [],
  };
}

describe('visual-summarizer', () => {
  it('builds grounded prompts including caption and extracted table cell values in PT and EN', () => {
    const enPrompt = buildVisualSummaryPrompt({
      blockId: 't1',
      kind: 'table',
      lang: 'en',
      caption: 'Table 1: Latency comparison.',
      tableRows: [
        ['Runtime', 'Latency'],
        ['WebGPU', '140 ms'],
      ],
    });
    expect(enPrompt).toContain('one or two short, natural sentences in English');
    expect(enPrompt).toContain('Table 1: Latency comparison.');
    expect(enPrompt).toContain('WebGPU | 140 ms');

    const ptPrompt = buildVisualSummaryPrompt({
      blockId: 'f1',
      kind: 'figure',
      lang: 'pt',
      caption: 'Figura 1: Velocidade por motor.',
      figureText: 'Supertonic 4.3x | Kokoro 2.8x | WASM 1.1x',
    });
    expect(ptPrompt).toContain('português do Brasil');
    expect(ptPrompt).toContain('Figura 1: Velocidade por motor.');
    expect(ptPrompt).toContain('Supertonic 4.3x | Kokoro 2.8x');
  });

  it('cleans thinking tags, markdown, and excess sentences from model output', () => {
    const raw =
      '<think>Analyzing bar chart values.</think> **AI Summary:** WebGPU achieves the highest throughput at 88 points. WASM multi-thread reaches 52 points. Single-thread WASM is third at 24 points.';
    expect(cleanSpokenSummary(raw)).toBe(
      'WebGPU achieves the highest throughput at 88 points. WASM multi-thread reaches 52 points.',
    );
  });

  it('selects summarizers strictly in priority order respecting language availability', async () => {
    const chrome = makeMockSummarizer('chrome-prompt-api', ['en'], 'Chrome');
    const vlm = makeMockSummarizer('vlm-qwen35', ['en', 'pt'], 'VLM');
    const caption = new CaptionOnlyVisualSummarizer();

    const forEn = await selectVisualSummarizer([chrome, vlm, caption], 'en');
    expect(forEn.id).toBe('chrome-prompt-api');

    const forPt = await selectVisualSummarizer([chrome, vlm, caption], 'pt');
    expect(forPt.id).toBe('vlm-qwen35');

    const disabledVlm = makeMockSummarizer('vlm-qwen35', [], 'VLM');
    const forPtNoVlm = await selectVisualSummarizer([chrome, disabledVlm, caption], 'pt');
    expect(forPtNoVlm.id).toBe('caption-only');
  });

  it('prioritizes tables and figures ahead of current reading anchor before wrapping around', async () => {
    const blocks: Block[] = [
      makeVisualBlock('v0', 'figure', 'Figure 1', 100),
      {
        id: 'p1',
        type: 'paragraph',
        pageIndex: 0,
        bbox: { x0: 48, y0: 240, x1: 500, y1: 300 },
        text: 'Reading here.',
        sentences: [],
      },
      makeVisualBlock('v1', 'table', 'Table 1', 340),
      makeVisualBlock('v2', 'figure', 'Figure 2', 500),
    ];

    const ordered = orderVisualBlocksAhead(blocks, 1, new Set());
    expect(ordered.map((b) => b.id)).toEqual(['v1', 'v2', 'v0']);

    const doc: Doc = {
      language: 'en',
      pageCount: 1,
      processedPages: 1,
      blocks,
      pagesDebug: [],
      analyzerUsed: 'heuristic',
      isScanned: false,
    };

    const calls: string[] = [];
    const results = new Map<string, string>();
    const selected = await runBackgroundVisualSummaries(
      doc,
      [makeMockSummarizer('chrome-prompt-api', ['en'], 'Summary for', calls), new CaptionOnlyVisualSummarizer()],
      () => 1,
      new Set(),
      {
        onBlockSummarized: (id, _key, summary) => results.set(id, summary),
      },
    );

    expect(selected).toBe('chrome-prompt-api');
    expect(calls).toEqual(['v1', 'v2', 'v0']);
    expect(results.get('v1')).toBe('Summary for v1.');
  });

  it('rolls back attempted key when aborted mid-summarization so retries succeed', async () => {
    const blocks: Block[] = [makeVisualBlock('v1', 'table', 'Table 1', 100)];
    const doc: Doc = {
      language: 'en',
      pageCount: 1,
      processedPages: 1,
      blocks,
      pagesDebug: [],
      analyzerUsed: 'heuristic',
      isScanned: false,
    };

    const controller = new AbortController();
    const attempted = new Set<string>();
    const abortingSummarizer: VisualSummarizer = {
      id: 'chrome-prompt-api',
      async isAvailable() {
        return true;
      },
      async summarize() {
        controller.abort();
        return {
          summary: 'Should be ignored because aborted.',
          source: 'chrome-prompt-api',
          isAiGenerated: true,
          elapsedMs: 1,
        };
      },
      dispose() {},
    };

    const firstResults = new Map<string, string>();
    await runBackgroundVisualSummaries(
      doc,
      [abortingSummarizer, new CaptionOnlyVisualSummarizer()],
      () => 0,
      attempted,
      { onBlockSummarized: (id, _key, s) => firstResults.set(id, s) },
      controller.signal,
    );
    expect(firstResults.size).toBe(0);
    expect(attempted.size).toBe(0);

    const retryResults = new Map<string, string>();
    await runBackgroundVisualSummaries(
      doc,
      [makeMockSummarizer('chrome-prompt-api', ['en'], 'Retried'), new CaptionOnlyVisualSummarizer()],
      () => 0,
      attempted,
      { onBlockSummarized: (id, _key, s) => retryResults.set(id, s) },
    );
    expect(retryResults.get('v1')).toBe('Retried v1.');
  });
});
