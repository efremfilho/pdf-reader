/**
 * DOM-free streaming lookahead synthesis queue.
 * Synthesizes sentences ahead of the cursor at 1x speed in the background worker,
 * computes native or silence-trimmed word timings, keys cache by spoken content
 * (so incremental page streaming never invalidates or misaligns cached audio),
 * and re-prioritizes immediately whenever the user jumps or changes voice/lang.
 */

import type { WordSpan } from '../types.ts';
import { encodeMonoWav } from '../wav.ts';
import type { ReadingQueueItem, TtsEngine, WordTiming } from './types.ts';
import {
  applyNativeWordTimings,
  detectSpeechBounds,
  estimateWordTimings,
} from './word-timing.ts';

export interface SynthesizedClip {
  cacheKey: string;
  sentenceId: string;
  spokenText: string;
  wavBuffer: ArrayBuffer;
  sampleRate: number;
  durationSec: number;
  speechStartSec: number;
  speechEndSec: number;
  words: WordSpan[];
  sourceWords?: WordSpan[];
  nativeTimings?: WordTiming[];
  timingSource: 'native' | 'estimated';
}

export interface SynthesisQueueCallbacks {
  onClipReady?: (clip: SynthesizedClip, queueIndex: number) => void;
  onSynthMetric?: (synthMs: number, durationSec: number, concurrency: number) => void;
  onEvict?: (cacheKey: string) => void;
  onError?: (err: Error) => void;
}

const DEFAULT_LOOKAHEAD_SEC = 90;
const INITIAL_PREBUFFER_SEC = 45;
const MAX_CACHED_CLIPS = 250;
const MAX_CACHED_BYTES = 48 * 1024 * 1024;

function hashTextFnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}_${str.length}`;
}

export class SynthesisQueue {
  private readonly engine: TtsEngine;
  private lookaheadSec: number;
  private activeLookaheadSec: number;
  private readonly callbacks: SynthesisQueueCallbacks;

  private queue: ReadingQueueItem[] = [];
  private sentenceById = new Map<string, ReadingQueueItem>();
  private queueKeys: string[] = [];
  private durations: Map<string, number> | null = null;
  private cacheBytes = 0;
  private documentEpoch = 0;
  private lang = 'en';
  private voice = 'rapido:1';
  private anchorIndex = 0;
  private maxIndexLimit: number | null = null;
  private generation = 0;
  private running = false;

  private cache = new Map<string, SynthesizedClip>();
  private inFlightKeys = new Set<string>();
  private waiters = new Map<string, Array<{ resolve: (c: SynthesizedClip) => void; reject: (e: Error) => void }>>();
  private activeWorkers = 0;
  private priorityKey: string | null = null;

  constructor(
    engine: TtsEngine,
    callbacks: SynthesisQueueCallbacks = {},
    lookaheadSec = DEFAULT_LOOKAHEAD_SEC,
  ) {
    this.engine = engine;
    this.callbacks = callbacks;
    this.lookaheadSec = lookaheadSec;
    this.activeLookaheadSec = lookaheadSec;
  }

  makeContentKey(spokenText: string, lang = this.lang, voice = this.voice): string {
    return `${lang}|${voice}|${hashTextFnv1a(spokenText)}`;
  }

  private bindClipToItem(cached: SynthesizedClip, item: ReadingQueueItem): SynthesizedClip {
    if (cached.sentenceId === item.sentenceId && cached.sourceWords === item.displayWords) return cached;
    // Identical speech can appear beside different skipped text. Reuse the
    // waveform and align its timings to this occurrence in the document.
    const words = cached.nativeTimings
      ? applyNativeWordTimings(item.displayWords, cached.nativeTimings)
      : estimateWordTimings(item.displayText, item.displayWords, cached.speechStartSec, cached.speechEndSec, item.spokenText);
    return { ...cached, sentenceId: item.sentenceId, sourceWords: item.displayWords, words };
  }

  getCached(sentenceId: string, spokenText?: string): SynthesizedClip | undefined {
    const item = this.sentenceById.get(sentenceId);
    const text = spokenText ?? item?.spokenText;
    if (!text) return undefined;
    const hit = this.cache.get(this.makeContentKey(text));
    if (!hit) return undefined;
    return item ? this.bindClipToItem(hit, item) : { ...hit, sentenceId };
  }

  getRealDurationsMap(): Map<string, number> {
    if (this.durations) return this.durations;
    const out = new Map<string, number>();
    for (const [i, item] of this.queue.entries()) {
      const hit = this.cache.get(this.queueKeys[i]!);
      if (hit) {
        out.set(item.sentenceId, hit.durationSec);
      }
    }
    this.durations = out;
    return out;
  }

  getBufferedAheadStats(
    fromIndex: number,
    includeCurrent: boolean,
  ): { count: number; durationSec: number } {
    const start = includeCurrent ? fromIndex : fromIndex + 1;
    let count = 0;
    let durationSec = 0;
    for (let i = Math.max(0, start); i < this.queue.length; i++) {
      const hit = this.cache.get(this.queueKeys[i]!);
      if (!hit) break;
      count++;
      durationSec += hit.durationSec;
    }
    return { count, durationSec };
  }

  setQueue(queue: ReadingQueueItem[], lang: string, voice: string): void {
    if (this.queue === queue && this.voice === voice && this.lang === lang) return;
    this.queueKeys = queue.map(item => this.makeContentKey(item.spokenText, lang, voice));
    this.durations = null;
    this.queue = queue;
    this.sentenceById.clear();
    for (const item of queue) {
      this.sentenceById.set(item.sentenceId, item);
    }
    const voiceOrLangChanged = lang !== this.lang || voice !== this.voice;
    this.lang = lang;
    this.voice = voice;
    if (voiceOrLangChanged) {
      this.running = false;
      this.maxIndexLimit = null;
      this.generation++;
      this.priorityKey = null;
      this.engine.cancelPending?.();
      this.rejectAllWaiters(new Error('Voice or language changed'));
      return;
    }
    if (this.running) {
      this.kickPump();
    }
  }

  /**
   * Dynamically adjusts background lookahead horizon (e.g. deeper runway at 2x–3x speed).
   */
  setLookaheadSec(nextSec: number): void {
    const clamped = Math.max(30, Math.min(240, Math.round(nextSec)));
    this.lookaheadSec = clamped;
    if (this.running && this.activeLookaheadSec > 0 && this.maxIndexLimit === null) {
      this.activeLookaheadSec = clamped;
      this.kickPump();
    }
  }

  /**
   * Moves the lookahead anchor to `index` with full playback lookahead.
   * When jumping far away from the current lookahead cursor, cancels stale queued
   * background jobs so the new target & following clause start immediately.
   */
  focusAt(index: number): void {
    this.maxIndexLimit = null;
    const clamped = Math.max(0, Math.min(Math.max(0, this.queue.length - 1), index));
    const jumpedFar = Math.abs(clamped - this.anchorIndex) > 3;
    if (clamped !== this.anchorIndex) {
      this.anchorIndex = clamped;
      this.generation++;
      if (jumpedFar) {
        this.engine.cancelPending?.();
      }
    }
    this.activeLookaheadSec = this.lookaheadSec;
    this.running = true;
    this.kickPump();
  }

  /**
   * Accumulates an adaptive buffer cushion (`minAudioSec` of 1x audio or `maxClips`,
   * whichever comes first) starting at `startIndex` after a mid-playback underrun,
   * reporting live progress as each parallel clip completes.
   */
  async waitForBufferCushion(
    startIndex: number,
    minAudioSec: number,
    maxClips: number,
    onProgress?: (readySec: number, targetSec: number) => void,
    shouldAbort?: () => boolean,
    maxWaitMs = 9500,
  ): Promise<SynthesizedClip> {
    const start = Math.max(0, Math.min(this.queue.length - 1, startIndex));
    const tStart = performance.now();
    this.anchorIndex = start;
    this.activeLookaheadSec = Math.max(this.lookaheadSec, minAudioSec + 20);
    this.running = true;
    this.kickPump();

    onProgress?.(0, minAudioSec);
    const firstClip = await this.ensureAt(start);
    if (shouldAbort?.()) return firstClip;

    let stats = this.getBufferedAheadStats(start, true);
    onProgress?.(stats.durationSec, minAudioSec);

    // Resume as soon as >= 82% of target cushion is buffered (avoids waiting an extra
    // 8s sentence just to close 17s -> 18s!) or when the wall-clock cap is reached.
    const resumeThresholdSec = minAudioSec * 0.82;
    const remainingMs = maxWaitMs - (performance.now() - tStart);
    if (remainingMs <= 0) return firstClip;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), remainingMs);
    });
    try {
      while (
        !shouldAbort?.() &&
        stats.durationSec < resumeThresholdSec &&
        stats.count < maxClips &&
        start + stats.count < this.queue.length
      ) {
        const next = await Promise.race([this.ensureAt(start + stats.count), deadline]);
        if (!next || shouldAbort?.()) break;
        stats = this.getBufferedAheadStats(start, true);
        onProgress?.(stats.durationSec, minAudioSec);
      }
    } finally {
      clearTimeout(timer!);
    }

    return firstClip;
  }

  /**
   * Gently streams up to ~45 seconds of audio in the background once the document
   * is ready so playback starts smoothly and has real buffer runway.
   */
  startInitialPrebuffer(index = 0): void {
    this.maxIndexLimit = null;
    const clamped = Math.max(0, Math.min(Math.max(0, this.queue.length - 1), index));
    this.anchorIndex = clamped;
    this.activeLookaheadSec = Math.min(this.lookaheadSec, INITIAL_PREBUFFER_SEC);
    this.running = true;
    this.kickPump();
  }

  /**
   * Deterministically pre-synthesizes the first `maxClips` sentences (or until
   * `targetSec` seconds of real speech are buffered in RAM) during upfront
   * loading, reporting exact progress after each clip.
   */
  async prebufferRange(
    startIndex: number,
    maxClips: number,
    targetSec: number,
    onStep?: (doneCount: number, plannedCount: number, bufferedSec: number) => void,
    shouldAbort?: () => boolean,
  ): Promise<SynthesizedClip | null> {
    if (this.queue.length === 0) return null;
    const start = Math.max(0, Math.min(this.queue.length - 1, startIndex));
    const planned = Math.min(maxClips, this.queue.length - start);
    const prevLookahead = this.activeLookaheadSec;
    const prevMaxLimit = this.maxIndexLimit;
    this.activeLookaheadSec = Math.max(1, targetSec);
    this.maxIndexLimit = start + planned;
    let firstClip: SynthesizedClip | null = null;
    let totalSec = 0;

    try {
      for (let offset = 0; offset < planned; offset++) {
        if (shouldAbort?.()) break;
        const idx = start + offset;
        onStep?.(offset, planned, totalSec);
        const clip = await this.ensureAt(idx);
        if (offset === 0) firstClip = clip;
        totalSec += clip.durationSec;
        onStep?.(offset + 1, planned, totalSec);
        if (totalSec >= targetSec) {
          break;
        }
      }
    } finally {
      // A voice change or seek may already have started a new playback queue.
      if (!shouldAbort?.()) {
        this.running = false;
        this.activeLookaheadSec = prevLookahead;
        this.maxIndexLimit = prevMaxLimit;
      }
    }
    return firstClip;
  }

  pauseLookahead(): void {
    this.running = false;
    this.generation++;
    this.priorityKey = null;
    this.engine.cancelPending?.();
  }

  clearAll(): void {
    this.running = false;
    this.maxIndexLimit = null;
    this.generation++;
    this.priorityKey = null;
    this.engine.cancelPending?.();
    this.sentenceById.clear();
    this.rejectAllWaiters(new Error('Synthesis queue cleared'));
    for (const key of this.cache.keys()) {
      this.callbacks.onEvict?.(key);
    }
    this.cache.clear();
    this.queue = [];
    this.queueKeys = [];
    this.cacheBytes = 0;
    this.durations = null;
    this.documentEpoch++;
  }

  ensureAt(queueIndex: number): Promise<SynthesizedClip> {
    const item = this.queue[queueIndex];
    if (!item) {
      return Promise.reject(new Error(`Queue index ${queueIndex} out of range`));
    }
    const key = this.makeContentKey(item.spokenText);
    const hit = this.cache.get(key);
    if (hit) {
      return Promise.resolve(this.bindClipToItem(hit, item));
    }

    this.anchorIndex = queueIndex;
    this.priorityKey = key;
    this.running = true;

    const promise = new Promise<SynthesizedClip>((resolve, reject) => {
      const list = this.waiters.get(key) ?? [];
      list.push({
        resolve: (clip) => resolve(this.bindClipToItem(clip, item)),
        reject,
      });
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

  private getTargetConcurrency(): number {
    return Math.max(1, this.engine.getConcurrency?.(this.voice) ?? 1);
  }

  private kickPump(): void {
    const maxWorkers = this.getTargetConcurrency();
    while (this.running && this.activeWorkers < maxWorkers) {
      if (this.pickNextIndex() === -1) break;
      this.activeWorkers++;
      void this.pumpWorker().finally(() => {
        this.activeWorkers--;
        if (this.running && this.pickNextIndex() !== -1) {
          this.kickPump();
        }
      });
    }
  }

  private pickNextIndex(): number {
    if (this.queue.length === 0) return -1;

    if (this.priorityKey) {
      const i = this.anchorIndex;
      if (this.queueKeys[i] === this.priorityKey && !this.inFlightKeys.has(this.priorityKey) && !this.cache.has(this.priorityKey)) return i;
      // Other requested clips can still have waiters after the anchor moves.
      for (const key of this.waiters.keys()) {
        if (this.inFlightKeys.has(key)) continue;
        const requested = this.queueKeys.indexOf(key);
        if (requested >= 0) return requested;
      }
    }

    let bufferedAhead = 0;
    const upperBound =
      this.maxIndexLimit !== null
        ? Math.min(this.queue.length, this.maxIndexLimit)
        : this.queue.length;
    for (let i = this.anchorIndex; i < upperBound; i++) {
      const item = this.queue[i]!;
      const key = this.queueKeys[i]!;
      const cached = this.cache.get(key);
      if (cached) {
        bufferedAhead += cached.durationSec;
        if (bufferedAhead >= this.activeLookaheadSec) return -1;
      } else if (this.inFlightKeys.has(key)) {
        bufferedAhead += item.estimatedDurationSec;
        if (bufferedAhead >= this.activeLookaheadSec) return -1;
      } else {
        return i;
      }
    }
    return -1;
  }

  private evictStaleIfNeeded(): void {
    if (this.cacheBytes <= MAX_CACHED_BYTES && this.cache.size <= MAX_CACHED_CLIPS) return;
    const protectedKeys = new Set<string>();
    const start = Math.max(0, this.anchorIndex - 5);
    let aheadSec = 0;
    for (let i = start; i < this.queue.length && aheadSec < this.activeLookaheadSec; i++) {
      const key = this.queueKeys[i]!;
      protectedKeys.add(key);
      if (i >= this.anchorIndex) aheadSec += this.cache.get(key)?.durationSec ?? this.queue[i]!.estimatedDurationSec;
    }

    for (const key of this.cache.keys()) {
      if (this.cacheBytes <= MAX_CACHED_BYTES && this.cache.size <= MAX_CACHED_CLIPS) break;
      if (protectedKeys.has(key)) continue;
      this.cacheBytes -= this.cache.get(key)!.wavBuffer.byteLength;
      this.cache.delete(key);
      this.callbacks.onEvict?.(key);
    }
  }

  private async pumpWorker(): Promise<void> {
    while (this.running) {
      const targetIdx = this.pickNextIndex();
      if (targetIdx === -1) return;

      const item = this.queue[targetIdx]!;
      const lang = this.lang;
      const voice = this.voice;
      const key = this.makeContentKey(item.spokenText, lang, voice);
      if (this.inFlightKeys.has(key) || this.cache.has(key)) continue;

      const genAtStart = this.generation;
      const documentEpoch = this.documentEpoch;
      const isPriority = key === this.priorityKey || targetIdx === this.anchorIndex;
      this.inFlightKeys.add(key);

      try {
        const result = await this.engine.synthesize(item.spokenText, {
          lang,
          voice,
          priority: isPriority,
        });

        if (documentEpoch !== this.documentEpoch) continue;
        if (lang === this.lang && voice === this.voice) {
          this.callbacks.onSynthMetric?.(
            result.synthMs,
            result.durationSec,
            this.getTargetConcurrency(),
          );
        }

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
          spokenText: item.spokenText,
          wavBuffer,
          sampleRate: result.sampleRate,
          durationSec: result.durationSec,
          speechStartSec: bounds.speechStartSec,
          speechEndSec: bounds.speechEndSec,
          words: timedWords,
          sourceWords: item.displayWords,
          nativeTimings: hasNativeTimings ? result.wordTimings : undefined,
          timingSource: hasNativeTimings ? 'native' : 'estimated',
        };

        this.cache.set(key, clip);
        this.cacheBytes += wavBuffer.byteLength;
        this.durations = null;
        this.evictStaleIfNeeded();

        const waiting = this.waiters.get(key);
        if (waiting) {
          this.waiters.delete(key);
          for (const w of waiting) w.resolve(clip);
        }

        if (this.priorityKey === key) {
          this.priorityKey = null;
        }

        if (lang === this.lang && voice === this.voice) {
          this.callbacks.onClipReady?.(clip, targetIdx);
        }

        if (genAtStart !== this.generation && !this.running) {
          return;
        }
      } catch (err) {
        if (documentEpoch !== this.documentEpoch) continue;
        const error = err instanceof Error ? err : new Error(String(err));
        const isStaleOrCancelled =
          error.message === 'Synthesis cancelled' ||
          genAtStart !== this.generation ||
          lang !== this.lang ||
          voice !== this.voice;
        const waiting = this.waiters.get(key);
        if (waiting) {
          this.waiters.delete(key);
          for (const w of waiting) w.reject(error);
        }
        if (isStaleOrCancelled) {
          if (this.running) continue;
          return;
        }
        // A failed model or clip can be retried on Play. Stop the pump until then.
        this.running = false;
        this.rejectAllWaiters(error);
        this.callbacks.onError?.(error);
        return;
      } finally {
        this.inFlightKeys.delete(key);
      }
    }
  }
}
