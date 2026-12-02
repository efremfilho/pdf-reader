/**
 * Background visual summarization scheduler (DOM-free).
 *
 * Selects the highest-priority available `VisualSummarizer` in strict order:
 *   1. Chrome Prompt API (when `availability()` confirms document language support)
 *   2. Opt-in VLM via Transformers.js (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`)
 *   3. Caption-only fallback (no-op)
 *
 * Prioritizes tables and figures immediately ahead of the current reading
 * block index, then wraps around to any earlier unsummarized visuals.
 */

import type { Block, Doc } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import type { VisualSummarizer, VisualSummarizerId } from './types.ts';

export interface VisualSummarySelection {
  summarizer: VisualSummarizer;
  id: VisualSummarizerId;
}

export async function selectVisualSummarizer(
  candidates: VisualSummarizer[],
  lang: 'pt' | 'en',
): Promise<VisualSummarySelection> {
  for (const candidate of candidates) {
    try {
      if (await candidate.isAvailable(lang)) {
        return { summarizer: candidate, id: candidate.id };
      }
    } catch {
      // ignore failed probe and continue down the priority chain
    }
  }
  const fallback = candidates[candidates.length - 1]!;
  return { summarizer: fallback, id: fallback.id };
}

/**
 * Stable geometric identity for a visual block across incremental page
 * reassemblies (survives block ID renumbering when later pages arrive).
 */
export function visualBlockKey(block: Pick<Block, 'pageIndex' | 'type' | 'bbox'>): string {
  return `${block.pageIndex}:${block.type}:${Math.round(block.bbox.x0)},${Math.round(block.bbox.y0)}`;
}

/**
 * Orders unsummarized table/figure blocks starting from `anchorBlockIndex`
 * forward (ahead of the current reading position), then wraps around to any
 * earlier visuals before `anchorBlockIndex`.
 */
export function orderVisualBlocksAhead(
  blocks: Block[],
  anchorBlockIndex: number,
  alreadyAttemptedKeys: ReadonlySet<string>,
): Block[] {
  const safeAnchor = Math.max(0, Math.min(blocks.length, anchorBlockIndex));
  const ahead: Block[] = [];
  const behind: Block[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type !== 'table' && b.type !== 'figure') continue;
    if (b.summary || alreadyAttemptedKeys.has(visualBlockKey(b))) continue;
    if (i >= safeAnchor) ahead.push(b);
    else behind.push(b);
  }

  return [...ahead, ...behind];
}

export interface BackgroundSummaryCallbacks {
  onSummarizerSelected?: (id: VisualSummarizerId) => void;
  onModelProgress?: (progress: ProgressPayload) => void;
  onModelReady?: () => void;
  onBlockSummarized: (
    blockId: string,
    blockKey: string,
    summary: string,
    source: VisualSummarizerId,
  ) => void;
  onError?: (err: Error) => void;
}

/**
 * Runs background summarization sequentially over upcoming visual blocks
 * without blocking reading or TTS synthesis.
 */
export async function runBackgroundVisualSummaries(
  docOrGetter: Doc | (() => Doc | null),
  candidates: VisualSummarizer[],
  getAnchorBlockIndex: () => number,
  attemptedKeys: Set<string>,
  callbacks: BackgroundSummaryCallbacks,
  signal?: AbortSignal,
): Promise<VisualSummarizerId> {
  const getDoc = typeof docOrGetter === 'function' ? docOrGetter : () => docOrGetter;
  const initialDoc = getDoc();
  if (!initialDoc || initialDoc.isScanned) return 'caption-only';

  const { summarizer, id } = await selectVisualSummarizer(candidates, initialDoc.language);
  if (signal?.aborted) return id;
  callbacks.onSummarizerSelected?.(id);

  if (id === 'caption-only') {
    return 'caption-only';
  }

  const pendingCheck = orderVisualBlocksAhead(
    (getDoc() ?? initialDoc).blocks,
    getAnchorBlockIndex(),
    attemptedKeys,
  );
  if (pendingCheck.length === 0) return id;

  if (signal?.aborted) return id;

  if (summarizer.load) {
    try {
      await summarizer.load(callbacks.onModelProgress);
      if (!signal?.aborted) {
        callbacks.onModelReady?.();
      }
    } catch (err) {
      if (signal?.aborted) return id;
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
      return 'caption-only';
    }
  }

  while (!signal?.aborted) {
    const currentDoc = getDoc();
    if (!currentDoc || currentDoc.isScanned) break;
    const ordered = orderVisualBlocksAhead(currentDoc.blocks, getAnchorBlockIndex(), attemptedKeys);
    const next = ordered[0];
    if (!next) break;

    const key = visualBlockKey(next);
    attemptedKeys.add(key);
    try {
      const res = await summarizer.summarize(
        {
          blockId: next.id,
          kind: next.type === 'table' ? 'table' : 'figure',
          lang: currentDoc.language,
          imagePng: next.croppedImage,
          caption: next.caption,
          tableRows: next.tableRows,
          rawTableText: next.type === 'table' ? next.text : undefined,
          figureText: next.type === 'figure' ? next.embeddedVisualText : undefined,
        },
        signal,
      );
      if (signal?.aborted) {
        // Roll back attempted state so a restarted pass retries this block.
        attemptedKeys.delete(key);
        break;
      }
      if (res.isAiGenerated && res.summary) {
        callbacks.onBlockSummarized(next.id, key, res.summary, res.source);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
        attemptedKeys.delete(key);
        break;
      }
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
      // Stop attempting further summaries with a broken model rather than looping on errors.
      break;
    }
  }

  return id;
}
