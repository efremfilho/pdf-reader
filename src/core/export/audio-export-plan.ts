/**
 * Pure audio export helpers: inter-block/inter-sentence pauses and safe filenames.
 */

import type { ReadingQueueItem } from '../tts/types.ts';

export const SAME_BLOCK_PAUSE_MS = 160;
export const BETWEEN_BLOCKS_PAUSE_MS = 420;
export const AFTER_HEADING_PAUSE_MS = 520;

/**
 * Computes the silence pause (in milliseconds) to insert after item `index`
 * in the reading queue so exported audio sounds natural across headings and blocks.
 */
export function computePauseAfterMs(queue: ReadingQueueItem[], index: number): number {
  const cur = queue[index];
  const next = queue[index + 1];
  if (!cur || !next) return 0;
  if (cur.blockId === next.blockId) return SAME_BLOCK_PAUSE_MS;
  if (cur.blockType === 'title' || cur.blockType === 'heading') {
    return AFTER_HEADING_PAUSE_MS;
  }
  return BETWEEN_BLOCKS_PAUSE_MS;
}

/**
 * Derives a clean export filename preserving the base name of the source PDF.
 */
export function buildExportFilename(sourceName: string, ext: 'md' | 'mp3' | 'wav'): string {
  const trimmed = sourceName.trim() || 'document';
  const base = trimmed.replace(/\.[^.]+$/i, '').replace(/[/\\:*?"<>|]+/g, '-').trim() || 'document';
  return `${base}.${ext}`;
}
