/** Speech synthesis and reading queue types. */

import type { BlockType, WordSpan } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';

export interface TtsVoiceInfo {
  id: string;
  label: string;
  gender: 'female' | 'male';
  langs: readonly string[];
}

export interface WordTiming {
  word: string;
  startSec: number;
  endSec: number;
}

export interface TtsSynthesizeOptions {
  voice: string;
  lang: string;
  numInferenceSteps?: number;
  /** Hint that this utterance is needed immediately (routes to fastest worker slot). */
  priority?: boolean;
}

export interface TtsSynthesisResult {
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
  synthMs: number;
  rtf: number;
  /** Native engine word timestamps when available. */
  wordTimings?: WordTiming[];
}

export interface TtsEngine {
  readonly id: string;
  load(onProgress?: (progress: ProgressPayload) => void, voice?: string): Promise<void>;
  isLoaded?(voice?: string): boolean;
  /** Number of concurrent synthesis calls this engine can process in parallel (defaults to 1). */
  getConcurrency?(voice?: string): number;
  displayNameForVoice?(voice?: string): string;
  sampleRateForVoice?(voice?: string): number;
  voices(lang: string): TtsVoiceInfo[];
  synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult>;
  /** Drops stale queued synthesis jobs in workers (e.g. on voice switch or seek). */
  cancelPending?(): void;
  dispose(): void;
}

export type VisualReadMode = 'summary' | 'caption' | 'skip';

export interface SkipOptions {
  skipFootnotes: boolean;
  skipCitations: boolean;
  skipParentheses: boolean;
  skipBrackets: boolean;
  skipBraces: boolean;
  skipUrls: boolean;
  skipFormulas: boolean;
  visualsMode: VisualReadMode;
}

export const DEFAULT_SKIP_OPTIONS: SkipOptions = {
  skipFootnotes: true,
  skipCitations: true,
  skipParentheses: false,
  skipBrackets: false,
  skipBraces: false,
  skipUrls: true,
  skipFormulas: false,
  visualsMode: 'summary',
};

export interface ReadingQueueItem {
  /** Global index in the current reading queue. */
  queueIndex: number;
  blockId: string;
  blockType: BlockType;
  pageIndex: number;
  sentenceId: string;
  displayText: string;
  spokenText: string;
  /** Word spans indexed into `displayText` (for CSS Custom Highlight ranges). */
  displayWords: WordSpan[];
  /** Character-count estimate of duration at 1x speed before synthesis completes. */
  estimatedDurationSec: number;
}
