/**
 * DOM-free 30-second lookahead synthesis queue.
 * Synthesizes one sentence at a time at 1x speed in the background worker,
 * computes silence-trimmed word timings, caches WAV buffers in memory, and
 * cancels/restarts immediately whenever the user jumps or changes voice/lang.
 */

import type { WordSpan } from '../types.ts';
import { encodeMonoWav } from '../wav.ts';
import type { ReadingQueueItem, TtsEngine } from './types.ts';
import {
  applyNativeWordTimings,
  detectSpeechBounds,
  estimateWordTimings,
} from './word-timing.ts';

export interface SynthesizedClip {
  cacheKey: string;
  sentenceId: string;
  wavBuffer: ArrayBuffer;
  sampleRate: number;
  durationSec: number;
  speechStartSec: number;
  speechEndSec: number;
  words: WordSpan[];
  timingSource: 'native' | 'estimated';
}

export interface SynthesisQueueCallbacks {
  onClipReady?: (clip: SynthesizedClip, queueIndex: number) => void;
  onEvict?: (cacheKey: string) => void;
  onError?: (err: Error) => void;
}

const DEFAULT_LOOKAHEAD_SEC = 30;
const MAX_CACHED_CLIPS = 80;

export class SynthesisQueue {
  private readonly engine: TtsEngine;
  private readonly lookaheadSec: number;
  private readonly callbacks: SynthesisQueueCallbacks;

  private queue: ReadingQueueItem[] = [];
  private lang = 'en';
  private voice = 'F1';
  private anchorIndex = 0;
  private generation = 0;
  private running = false;

  private cache = new Map<string, SynthesizedClip>();
  private waiters = new Map<string, Array<{ resolve: (c: SynthesizedClip) => void; reject: (e: Error) => void }>>();
  private activePumpPromise: Promise<void> | null = null;
  private priorityKey: string | null = null;

  constructor(
    engine: TtsEngine,
    callbacks: SynthesisQueueCallbacks = {},
    lookaheadSec = DEFAULT_LOOKAHEAD_SEC,
  ) {
    this.engine = engine;
    this.callbacks = callbacks;
    this.lookaheadSec = lookaheadSec;
  }

  makeKey(sentenceId: string, lang = this.lang, voice = this.voice): string {
    return `${sentenceId}|${lang}|${voice}`;
  }

  getCached(sentenceId: string): SynthesizedClip | undefined {
    return this.cache.get(this.makeKey(sentenceId));
  }

  getRealDurationsMap(): Map<string, number> {
    const out = new Map<string, number>();
    const suffix = `|${this.lang}|${this.voice}`;
    for (const [key, clip] of this.cache) {
      if (key.endsWith(suffix)) {
        out.set(clip.sentenceId, clip.durationSec);
      }
    }
    return out;
  }

  setQueue(queue: ReadingQueueItem[], lang: string, voice: string): void {
    this.queue = queue;
    const voiceOrLangChanged = lang !== this.lang || voice !== this.voice;
    this.lang = lang;
    this.voice = voice;
    if (voiceOrLangChanged) {
      this.generation++;
      this.rejectAllWaiters(new Error('Voice or language changed'));
    }
    if (this.running) {
      this.kickPump();
    }
  }

  /**
   * Moves the lookahead anchor to `index`, cancelling any pending lookahead work
   * so synthesis immediately prioritizes the new position and buffers ~30s ahead.
   */
  focusAt(index: number): void {
    const clamped = Math.max(0, Math.min(Math.max(0, this.queue.length - 1), index));
    if (clamped !== this.anchorIndex) {
      this.anchorIndex = clamped;
      this.generation++;
    }
    this.running = true;
    this.kickPump();
  }

  pauseLookahead(): void {
    this.running = false;
    this.generation++;
  }

  clearAll(): void {
    this.running = false;
    this.generation++;
    this.priorityKey = null;
    this.rejectAllWaiters(new Error('Synthesis queue cleared'));
    for (const key of this.cache.keys()) {
      this.callbacks.onEvict?.(key);
    }
    this.cache.clear();
  }

  /**
   * Ensures the clip at `queueIndex` is synthesized and returns it immediately
   * if cached, otherwise prioritizes it next in the single-worker synthesis loop.
   */
  ensureAt(queueIndex: number): Promise<SynthesizedClip> {
    const item = this.queue[queueIndex];
    if (!item) {
      return Promise.reject(new Error(`Queue index ${queueIndex} out of range`));
    }
    const key = this.makeKey(item.sentenceId);
    const hit = this.cache.get(key);
    if (hit) {
      return Promise.resolve(hit);
    }

    this.anchorIndex = queueIndex;
    this.priorityKey = key;
    this.running = true;

    const promise = new Promise<SynthesizedClip>((resolve, reject) => {
      const list = this.waiters.get(key) ?? [];
      list.push({ resolve, reject });
      this.waiters.set(key, list);
    });

    this.kickPump();
    return promise;
  }

  private rejectAllWaiters(err: Error): void {
    for (const [, list] of this.waiters) {
      for (const w of list) w.reject(err);
    }
    this.waiters.clear();
  }

  private kickPump(): void {
    if (this.activePumpPromise) return;
    this.activePumpPromise = this.pumpLoop().finally(() => {
      this.activePumpPromise = null;
      if (this.running && this.pickNextIndex() !== -1) {
        this.kickPump();
      }
    });
  }

  private pickNextIndex(): number {
    if (this.queue.length === 0) return -1;

    // 1. Honor explicit waiting item first.
    if (this.priorityKey) {
      for (let i = 0; i < this.queue.length; i++) {
        const it = this.queue[i]!;
        if (this.makeKey(it.sentenceId) === this.priorityKey) {
          if (!this.cache.has(this.priorityKey)) return i;
          this.priorityKey = null;
          break;
        }
      }
    }

    // 2. Scan forward from anchorIndex until we have >= lookaheadSec buffered ahead.
    let bufferedAhead = 0;
    for (let i = this.anchorIndex; i < this.queue.length; i++) {
      const item = this.queue[i]!;
      const key = this.makeKey(item.sentenceId);
      const cached = this.cache.get(key);
      if (cached) {
        bufferedAhead += cached.durationSec;
        if (bufferedAhead >= this.lookaheadSec) return -1;
      } else {
        return i;
      }
    }
    return -1;
  }

  private evictStaleIfNeeded(): void {
    if (this.cache.size <= MAX_CACHED_CLIPS) return;
    // Protect items near [anchorIndex - 3 .. anchorIndex + 30].
    const protectedKeys = new Set<string>();
    const start = Math.max(0, this.anchorIndex - 3);
    const end = Math.min(this.queue.length - 1, this.anchorIndex + 30);
    for (let i = start; i <= end; i++) {
      protectedKeys.add(this.makeKey(this.queue[i]!.sentenceId));
    }

    for (const key of this.cache.keys()) {
      if (this.cache.size <= MAX_CACHED_CLIPS) break;
      if (protectedKeys.has(key)) continue;
      this.cache.delete(key);
      this.callbacks.onEvict?.(key);
    }
  }

  private async pumpLoop(): Promise<void> {
    while (this.running) {
      const targetIdx = this.pickNextIndex();
      if (targetIdx === -1) return;

      const item = this.queue[targetIdx]!;
      const lang = this.lang;
      const voice = this.voice;
      const key = this.makeKey(item.sentenceId, lang, voice);
      const genAtStart = this.generation;

      try {
        const result = await this.engine.synthesize(item.spokenText, {
          lang,
          voice,
          numInferenceSteps: 5,
        });

        const bounds = detectSpeechBounds(result.pcm, result.sampleRate);
        const hasNativeTimings = Boolean(result.wordTimings && result.wordTimings.length > 0);
        const timedWords = hasNativeTimings
          ? applyNativeWordTimings(item.displayWords, result.wordTimings!)
          : estimateWordTimings(
              item.displayText,
              item.displayWords,
              bounds.speechStartSec,
              bounds.speechEndSec,
              item.spokenText,
            );

        const wavBuffer = encodeMonoWav(result.pcm, result.sampleRate);
        const clip: SynthesizedClip = {
          cacheKey: key,
          sentenceId: item.sentenceId,
          wavBuffer,
          sampleRate: result.sampleRate,
          durationSec: result.durationSec,
          speechStartSec: bounds.speechStartSec,
          speechEndSec: bounds.speechEndSec,
          words: timedWords,
          timingSource: hasNativeTimings ? 'native' : 'estimated',
        };

        this.cache.set(key, clip);
        this.evictStaleIfNeeded();

        const waiting = this.waiters.get(key);
        if (waiting) {
          this.waiters.delete(key);
          for (const w of waiting) w.resolve(clip);
        }

        if (this.priorityKey === key) {
          this.priorityKey = null;
        }

        // Notify listeners only if still relevant to current queue/voice.
        if (lang === this.lang && voice === this.voice) {
          this.callbacks.onClipReady?.(clip, targetIdx);
        }

        // If generation changed while synthesizing (user jumped), loop immediately picks new anchor.
        if (genAtStart !== this.generation && !this.running) {
          return;
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const waiting = this.waiters.get(key);
        if (waiting) {
          this.waiters.delete(key);
          for (const w of waiting) w.reject(error);
        }
        this.callbacks.onError?.(error);
        return;
      }
    }
  }
}
