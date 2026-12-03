/**
 * Double-buffered HTMLAudioElement player synchronized with the lookahead
 * `SynthesisQueue` and `ReaderHighlighter` (`requestAnimationFrame` loop).
 *
 * Guarantees:
 * - Each sentence plays as its own WAV blob -> exact sentence boundaries.
 * - Next sentence is preloaded in a standby `HTMLAudioElement` -> seamless seam.
 * - Speed changes (0.5x..4.0x) apply immediately (<10ms) with `preservesPitch = true`
 *   without restarting or re-synthesizing.
 * - All object URLs are revoked cleanly on eviction, document close, or dispose.
 */

import {
  AdaptiveBufferAdvisor,
  DownloadSpeedTracker,
  formatDurationHuman,
} from '../core/tts/adaptive-buffer.ts';
import { computePlaybackProgressTimes } from '../core/tts/reading-queue.ts';
import { SynthesisQueue, type SynthesizedClip } from '../core/tts/synthesis-queue.ts';
import type { ReadingQueueItem, TtsEngine } from '../core/tts/types.ts';
import { findActiveWordAtTime } from '../core/tts/word-timing.ts';
import { encodeMonoWav } from '../core/wav.ts';
import type { ProgressPayload } from '../core/worker-protocol.ts';
import { ReaderHighlighter } from './highlight.ts';

export type PlaybackStatus =
  | 'idle'
  | 'preparing'
  | 'loading-model'
  | 'buffering'
  | 'playing'
  | 'paused';

export interface PlayerSnapshot {
  status: PlaybackStatus;
  currentIndex: number;
  totalSentences: number;
  activeSentenceId: string | null;
  activeWord: string | null;
  activeTimingSource: 'native' | 'estimated' | null;
  speed: number;
  elapsedSec: number;
  remainingSec: number;
  totalSec: number;
  bufferedCount: number;
  bufferedSec: number;
  rebufferReadySec: number;
  rebufferTargetSec: number;
  effectiveGenSpeedX: number | null;
  measuredSingleWorkerRtf: number | null;
  prebufferCurrent: number;
  prebufferTotal: number;
  modelProgressText: string | null;
  modelDownloadPercent: number | null;
  error: string | null;
}

export interface AudioPlayerCallbacks {
  onStateChange: (snapshot: PlayerSnapshot) => void;
  onAutoScrollSentence?: (sentenceId: string) => void;
}

function applyPlaybackRate(audio: HTMLAudioElement, speed: number): void {
  const clamped = Math.max(0.5, Math.min(4.0, speed));
  audio.muted = false;
  audio.volume = 1.0;
  audio.defaultPlaybackRate = clamped;
  audio.playbackRate = clamped;
  // Standard + vendor-prefixed pitch preservation flags.
  const pitchAudio = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  pitchAudio.preservesPitch = true;
  if ('mozPreservesPitch' in pitchAudio) pitchAudio.mozPreservesPitch = true;
  if ('webkitPreservesPitch' in pitchAudio) pitchAudio.webkitPreservesPitch = true;
}

export class SynchronizedAudioPlayer {
  private readonly engine: TtsEngine;
  private readonly synthQueue: SynthesisQueue;
  private readonly highlighter: ReaderHighlighter;
  private readonly callbacks: AudioPlayerCallbacks;
  private readonly bufferAdvisor = new AdaptiveBufferAdvisor();
  private readonly downloadTracker = new DownloadSpeedTracker();

  private audioA: HTMLAudioElement;
  private audioB: HTMLAudioElement;
  private activeSlot: 'A' | 'B' = 'A';
  private standbyKey: string | null = null;
  private standbyIndex: number = -1;

  private queue: ReadingQueueItem[] = [];
  private lang = 'en';
  private voice = 'rapido:1';
  private speed = 1.0;
  private status: PlaybackStatus = 'idle';
  private currentIndex = 0;
  private resumeOffsetSec = 0;
  private activeClip: SynthesizedClip | null = null;
  private activeWord: string | null = null;
  private playToken = 0;
  private rafId: number | null = null;
  private lastUiTimeUpdate = 0;
  private lastPlayAdvanceTs = 0;
  private lastPlayAdvanceTime = -1;
  private stalledNudgeCount = 0;
  private handlingSentenceEnded = false;
  private autoScrollEnabled = true;

  private modelProgressText: string | null = null;
  private modelDownloadPercent: number | null = null;
  private prebufferCurrent = 0;
  private prebufferTotal = 0;
  private rebufferReadySec = 0;
  private rebufferTargetSec = 0;
  private error: string | null = null;

  private blobUrls = new Map<string, string>();
  private unlockBlobUrl: string | null = null;
  private modelLoaded = false;
  private gestureUnlocked = false;

  constructor(engine: TtsEngine, callbacks: AudioPlayerCallbacks) {
    this.engine = engine;
    this.callbacks = callbacks;
    this.highlighter = new ReaderHighlighter();
    this.synthQueue = new SynthesisQueue(engine, {
      onClipReady: (_clip, idx) => {
        if (idx === this.currentIndex + 1 && (this.status === 'playing' || this.status === 'paused')) {
          this.preloadStandby(idx);
        }
        this.emitState();
      },
      onSynthMetric: (synthMs, durationSec, concurrency) => {
        this.bufferAdvisor.recordSample(synthMs, durationSec, concurrency);
        const plan = this.bufferAdvisor.computePlan({
          playbackSpeed: this.speed,
          remainingAudioSec: this.computeRemaining1xSec(this.currentIndex),
        });
        this.synthQueue.setLookaheadSec(plan.lookaheadSec);
      },
      onEvict: (cacheKey) => {
        const url = this.blobUrls.get(cacheKey);
        if (url) {
          URL.revokeObjectURL(url);
          this.blobUrls.delete(cacheKey);
        }
      },
      onError: (err) => {
        this.error = err.message;
        if (this.status === 'buffering' || this.status === 'loading-model') {
          this.status = 'paused';
        }
        this.emitState();
      },
    });

    this.audioA = new Audio();
    this.audioB = new Audio();
    this.audioA.preload = 'auto';
    this.audioB.preload = 'auto';
    applyPlaybackRate(this.audioA, this.speed);
    applyPlaybackRate(this.audioB, this.speed);

    this.audioA.addEventListener('ended', () => {
      if (
        this.activeSlot === 'A' &&
        this.status === 'playing' &&
        this.activeClip !== null &&
        this.audioA.src !== this.unlockBlobUrl
      ) {
        void this.handleSentenceEnded();
      }
    });
    this.audioB.addEventListener('ended', () => {
      if (
        this.activeSlot === 'B' &&
        this.status === 'playing' &&
        this.activeClip !== null &&
        this.audioB.src !== this.unlockBlobUrl
      ) {
        void this.handleSentenceEnded();
      }
    });
  }

  private get activeAudio(): HTMLAudioElement {
    return this.activeSlot === 'A' ? this.audioA : this.audioB;
  }

  private get standbyAudio(): HTMLAudioElement {
    return this.activeSlot === 'A' ? this.audioB : this.audioA;
  }

  private unlockAudioElementsSync(): void {
    if (this.gestureUnlocked) return;
    this.gestureUnlocked = true;
    try {
      if (!this.unlockBlobUrl) {
        // 100 ms of 24 kHz silence (local blob for the initial playback gesture).
        const silentWav = encodeMonoWav(new Float32Array(2400), 24_000);
        this.unlockBlobUrl = URL.createObjectURL(new Blob([silentWav], { type: 'audio/wav' }));
      }
      const unlockUrl = this.unlockBlobUrl;
      for (const el of [this.audioA, this.audioB]) {
        if (!el.src) {
          el.muted = true;
          el.src = unlockUrl;
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (el.src === unlockUrl) {
                el.pause();
                el.currentTime = 0;
              }
              el.muted = false;
              el.volume = 1.0;
            }).catch(() => {
              el.muted = false;
              el.volume = 1.0;
            });
          }
        } else {
          el.muted = false;
          el.volume = 1.0;
        }
      }
    } catch {
      // ignore headless / non-browser audio unlock errors
    }
  }

  getEngine(): TtsEngine {
    return this.engine;
  }

  getBufferAdvisor(): AdaptiveBufferAdvisor {
    return this.bufferAdvisor;
  }

  isPlayingOrBuffering(): boolean {
    return this.status === 'playing' || this.status === 'buffering' || this.status === 'loading-model';
  }

  private computeRemaining1xSec(fromIndex: number): number {
    const realDurations = this.synthQueue.getRealDurationsMap();
    let total = 0;
    for (let i = Math.max(0, fromIndex); i < this.queue.length; i++) {
      const item = this.queue[i]!;
      total += realDurations.get(item.sentenceId) ?? item.estimatedDurationSec;
    }
    return total;
  }

  private initialBufferTarget(index: number): number {
    const plan = this.bufferAdvisor.computePlan({
      playbackSpeed: this.speed,
      remainingAudioSec: this.computeRemaining1xSec(index),
    });
    // A short title and heading may both finish playing before a worker can
    // synthesize the following paragraph, even when aggregate throughput is high.
    const nextItems = this.queue.slice(index + 1, index + 4);
    const longestSec = Math.max(0, ...nextItems.map(item => item.estimatedDurationSec));
    const sentenceRunway = longestSec * this.bufferAdvisor.getSingleWorkerRtf() * this.speed;
    return Math.max(plan.prebufferTargetSec, Math.min(30, sentenceRunway));
  }

  private async bufferForPlayback(index: number, targetSec: number, maxClips: number, token: number) {
    try {
      return await this.synthQueue.waitForBufferCushion(
        index, targetSec, maxClips,
        (ready, target) => {
          if (token !== this.playToken) return;
          this.rebufferReadySec = ready;
          this.rebufferTargetSec = target;
          this.emitState();
        },
        () => token !== this.playToken,
      );
    } finally {
      if (token === this.playToken) {
        this.rebufferReadySec = 0;
        this.rebufferTargetSec = 0;
      }
    }
  }

  private formatDownloadProgress(engineLabel: string, loadedBytes: number, totalBytes: number): {
    percent: number;
    text: string;
  } {
    const snap = this.downloadTracker.update(loadedBytes, totalBytes);
    const mbLoaded = (loadedBytes / 1_048_576).toFixed(1);
    const mbTotal = (totalBytes / 1_048_576).toFixed(1);
    const parts = [`${snap.percent}%`];
    if (snap.mbPerSec !== null && snap.mbPerSec > 0) {
      parts.push(`${snap.mbPerSec.toFixed(1)} MB/s`);
      if (snap.etaSec !== null && snap.etaSec > 0) {
        parts.push(`~${formatDurationHuman(snap.etaSec)}`);
      }
    }
    return {
      percent: snap.percent,
      text: `${engineLabel}: ${mbLoaded} / ${mbTotal} MB (${parts.join(' · ')})`,
    };
  }

  getCachedClip(sentenceId: string, spokenText?: string): SynthesizedClip | undefined {
    return this.synthQueue.getCached(sentenceId, spokenText);
  }

  setAutoScroll(enabled: boolean): void {
    this.autoScrollEnabled = enabled;
    if (enabled && this.activeClip) {
      this.highlighter.setActiveSentence(this.activeClip.sentenceId, true);
    }
  }

  scrollToCurrentSentence(): void {
    const item = this.queue[this.currentIndex];
    if (item) {
      this.highlighter.setActiveSentence(item.sentenceId, true);
    }
  }

  /**
   * Restores a saved reading cursor position without auto-playing, highlighting
   * and scrolling smoothly to the restored sentence.
   */
  getPosition() {
    return { sentenceIndex: this.currentIndex, offsetSec: this.activeClip ? this.activeAudio.currentTime : this.resumeOffsetSec };
  }

  restoreIndex(index: number, offsetSec = 0, scrollToSentence = true): void {
    if (this.queue.length === 0) return;
    const clamped = Math.max(0, Math.min(this.queue.length - 1, index));
    this.currentIndex = clamped;
    this.resumeOffsetSec = offsetSec;
    const item = this.queue[clamped];
    if (item) {
      this.highlighter.setActiveSentence(item.sentenceId, scrollToSentence);
      this.callbacks.onAutoScrollSentence?.(item.sentenceId);
    }
    if (this.engine.isLoaded?.(this.voice) && this.status === 'idle') {
      this.synthQueue.startInitialPrebuffer(clamped);
    }
    this.emitState();
  }

  setQueue(queue: ReadingQueueItem[], lang: string, voice: string): void {
    if (this.queue === queue && lang === this.lang && voice === this.voice) return;
    const prevItem = this.queue[this.currentIndex];
    const prevSentenceId = prevItem?.sentenceId ?? null;
    const prevSpokenText = prevItem?.spokenText ?? null;
    const voiceOrLangChanged = lang !== this.lang || voice !== this.voice;
    const wasPlaying = this.isPlayingOrBuffering();

    this.queue = queue;
    this.lang = lang;
    this.voice = voice;
    this.synthQueue.setQueue(queue, lang, voice);

    if (queue.length === 0) {
      this.stopAndResetPosition();
      return;
    }

    // Preserve reading position by sentenceId (or spokenText if a cross-page paragraph merged).
    if (prevSentenceId) {
      const sameIdx = queue.findIndex((q) => q.sentenceId === prevSentenceId);
      if (sameIdx >= 0) {
        this.currentIndex = sameIdx;
      } else if (prevSpokenText) {
        const textIdx = queue.findIndex((q) => q.spokenText === prevSpokenText);
        this.currentIndex = textIdx >= 0 ? textIdx : Math.min(this.currentIndex, queue.length - 1);
      } else {
        this.currentIndex = Math.min(this.currentIndex, queue.length - 1);
      }
    } else {
      this.currentIndex = 0;
    }

    const speechChanged = prevItem && prevSpokenText !== queue[this.currentIndex]?.spokenText;
    if (voiceOrLangChanged || speechChanged) {
      this.resumeOffsetSec = 0;
      this.playToken++;
      this.handlingSentenceEnded = false;
      this.stopRafLoop();
      this.activeAudio.pause();
      this.standbyAudio.pause();
      this.activeClip = null;
      this.activeWord = null;
      this.standbyKey = null;
      this.standbyIndex = -1;
      this.rebufferReadySec = 0;
      this.rebufferTargetSec = 0;
      this.bufferAdvisor.reset();
      this.error = null;
      this.modelProgressText = null;
      this.modelDownloadPercent = null;

      if (wasPlaying) {
        void this.playFromIndex(this.currentIndex);
        return;
      }

      this.status = 'idle';
      this.emitState();
      // If the newly selected voice shares an already-loaded engine (e.g. switching
      // between Marina and Bruno), start prebuffering immediately!
      if (this.engine.isLoaded?.(voice)) {
        this.synthQueue.startInitialPrebuffer(this.currentIndex);
      }
      return;
    }

    if (this.status === 'playing') {
      this.synthQueue.focusAt(this.currentIndex);
      this.preloadStandby(this.currentIndex + 1);
    }
    this.emitState();
  }

  /**
   * Immediately updates playback speed (0.5x..4.0x) without restarting or re-synthesizing.
   */
  setSpeed(nextSpeed: number): void {
    const clamped = Math.round(Math.max(0.5, Math.min(4.0, nextSpeed)) * 10) / 10;
    this.speed = clamped;
    applyPlaybackRate(this.audioA, clamped);
    applyPlaybackRate(this.audioB, clamped);
    const plan = this.bufferAdvisor.computePlan({
      playbackSpeed: clamped,
      remainingAudioSec: this.computeRemaining1xSec(this.currentIndex),
    });
    this.synthQueue.setLookaheadSec(plan.lookaheadSec);
    this.emitState();
  }

  async togglePlayPause(): Promise<void> {
    if (this.queue.length === 0) return;

    if (
      this.status === 'playing' ||
      this.status === 'buffering' ||
      this.status === 'loading-model'
    ) {
      this.pause();
      return;
    }

    this.unlockAudioElementsSync();

    if (
      this.status === 'paused' &&
      this.activeClip &&
      this.activeAudio.src &&
      !this.activeAudio.ended
    ) {
      this.error = null;
      const token = ++this.playToken;
      applyPlaybackRate(this.activeAudio, this.speed);
      try {
        await this.activeAudio.play();
        if (token !== this.playToken) return;
        applyPlaybackRate(this.activeAudio, this.speed);
        this.handlingSentenceEnded = false;
        this.lastPlayAdvanceTs = performance.now();
        this.lastPlayAdvanceTime = this.activeAudio.currentTime;
        this.stalledNudgeCount = 0;
        this.status = 'playing';
        this.synthQueue.focusAt(this.currentIndex);
        this.startRafLoop();
        this.emitState();
      } catch (err) {
        if (token !== this.playToken) return;
        this.error = err instanceof Error ? err.message : String(err);
        this.status = 'paused';
        this.emitState();
      }
      return;
    }

    await this.playFromIndex(this.currentIndex, this.resumeOffsetSec);
  }

  /**
   * Silently loads the active voice model and pre-synthesizes the first sentence
   * in the background right after a document opens, so clicking Play starts audio
   * immediately with no second loading screen.
   */
  async prewarm(): Promise<void> {
    if (this.queue.length === 0) return;
    if (
      this.status === 'playing' ||
      this.status === 'buffering' ||
      this.status === 'loading-model' ||
      this.status === 'preparing'
    ) {
      return;
    }
    const targetIdx = this.currentIndex;
    const item = this.queue[targetIdx];
    if (!item) return;

    const engineLoaded = this.engine.isLoaded ? this.engine.isLoaded(this.voice) : this.modelLoaded;
    if (engineLoaded && this.synthQueue.getCached(item.sentenceId)) {
      return;
    }

    const token = this.playToken;
    const targetVoice = this.voice;
    this.status = 'preparing';
    this.error = null;
    this.emitState();

    try {
      if (!engineLoaded) {
        const engineLabel = this.engine.displayNameForVoice?.(targetVoice) ?? 'Rápido PT-BR';
        this.downloadTracker.reset();
        await this.engine.load((p: ProgressPayload) => {
          if (token !== this.playToken) return;
          if (p.loadedBytes && p.totalBytes) {
            const fmt = this.formatDownloadProgress(engineLabel, p.loadedBytes, p.totalBytes);
            this.modelDownloadPercent = fmt.percent;
            this.modelProgressText = fmt.text;
          } else if (p.stage === 'session') {
            this.modelDownloadPercent = null;
            this.modelProgressText = p.detail || `${engineLabel}: initializing…`;
          } else if (p.detail) {
            this.modelDownloadPercent = null;
            this.modelProgressText = `${engineLabel}: ${p.detail}`;
          }
          this.emitState();
        }, targetVoice);
        if (token !== this.playToken) return;
        this.modelLoaded = true;
        this.modelProgressText = null;
        this.modelDownloadPercent = null;
        this.emitState();
      }

      if (token !== this.playToken) return;
      // Measure the selected voice on this device before deciding how long to wait.
      this.prebufferCurrent = 0;
      this.prebufferTotal = 1;
      this.synthQueue.startInitialPrebuffer(targetIdx);
      this.emitState();
      const firstClip = await this.synthQueue.ensureAt(targetIdx);
      if (token !== this.playToken) return;
      const targetSec = this.initialBufferTarget(targetIdx);
      this.prebufferCurrent = 1;
      if (firstClip.durationSec < targetSec) {
        await this.synthQueue.prebufferRange(
          targetIdx, 6, targetSec,
          (doneCount, plannedCount) => {
            if (token !== this.playToken) return;
            this.prebufferCurrent = doneCount;
            this.prebufferTotal = plannedCount;
            this.emitState();
          },
          () => token !== this.playToken,
        );
        if (token !== this.playToken) return;
      }
      this.getOrCreateBlobUrl(firstClip);
      // Continue gently buffering up to 45s in the background now that PDF scanning is done!
      this.synthQueue.startInitialPrebuffer(targetIdx);
      this.status = 'idle';
      this.modelProgressText = null;
      this.modelDownloadPercent = null;
      this.emitState();
    } catch (err) {
      if (token !== this.playToken) return;
      console.warn('Background voice prewarm failed:', err);
      // Silent prewarm failure should never interrupt reading; Play will retry with visible error.
      this.status = 'idle';
      this.modelProgressText = null;
      this.modelDownloadPercent = null;
      this.emitState();
    }
  }

  pause(): void {
    this.playToken++;
    this.handlingSentenceEnded = false;
    this.activeAudio.pause();
    this.stopRafLoop();
    this.synthQueue.pauseLookahead();
    this.modelProgressText = null;
    this.modelDownloadPercent = null;
    this.rebufferReadySec = 0;
    this.rebufferTargetSec = 0;
    if (this.status === 'preparing' || this.status === 'loading-model') {
      this.status = this.activeClip ? 'paused' : 'idle';
    } else if (this.status !== 'idle') {
      this.status = 'paused';
    }
    this.emitState();
  }

  async playSentenceById(sentenceId: string): Promise<void> {
    const idx = this.queue.findIndex((item) => item.sentenceId === sentenceId);
    if (idx >= 0) {
      await this.playFromIndex(idx);
    }
  }

  async nextSentence(): Promise<void> {
    if (this.currentIndex + 1 < this.queue.length) {
      await this.playFromIndex(this.currentIndex + 1);
    }
  }

  async prevSentence(): Promise<void> {
    if (this.queue.length === 0) return;
    // If more than 2 seconds into a sentence, restart it; otherwise jump to previous sentence.
    if (this.activeAudio.currentTime > 2.0 && this.status === 'playing') {
      this.activeAudio.currentTime = 0;
      this.emitState();
      return;
    }
    await this.playFromIndex(Math.max(0, this.currentIndex - 1));
  }

  async playFromIndex(index: number, offsetSec = 0): Promise<void> {
    if (this.queue.length === 0) return;
    this.unlockAudioElementsSync();
    const clamped = Math.max(0, Math.min(this.queue.length - 1, index));
    const token = ++this.playToken;

    this.activeAudio.pause();
    this.handlingSentenceEnded = false;
    this.stopRafLoop();
    this.currentIndex = clamped;
    this.resumeOffsetSec = offsetSec;
    this.activeClip = null;
    this.activeWord = null;
    this.error = null;
    this.rebufferReadySec = 0;
    this.rebufferTargetSec = 0;
    this.standbyKey = null;
    this.standbyIndex = -1;

    const item = this.queue[clamped]!;
    this.highlighter.setActiveSentence(item.sentenceId, this.autoScrollEnabled);
    if (this.autoScrollEnabled) {
      this.callbacks.onAutoScrollSentence?.(item.sentenceId);
    }

    const engineLoaded = this.engine.isLoaded ? this.engine.isLoaded(this.voice) : this.modelLoaded;
    if (!engineLoaded) {
      const engineLabel = this.engine.displayNameForVoice?.(this.voice) ?? 'Rápido PT-BR';
      this.downloadTracker.reset();
      this.status = 'loading-model';
      this.emitState();
      try {
        await this.engine.load((p: ProgressPayload) => {
          if (token !== this.playToken) return;
          if (p.loadedBytes && p.totalBytes) {
            const fmt = this.formatDownloadProgress(engineLabel, p.loadedBytes, p.totalBytes);
            this.modelDownloadPercent = fmt.percent;
            this.modelProgressText = fmt.text;
          } else if (p.stage === 'session') {
            this.modelDownloadPercent = null;
            this.modelProgressText = p.detail || `${engineLabel}: initializing…`;
          } else if (p.detail) {
            this.modelDownloadPercent = null;
            this.modelProgressText = `${engineLabel}: ${p.detail}`;
          }
          this.emitState();
        }, this.voice);
        if (token !== this.playToken) return;
        this.modelLoaded = true;
        this.modelProgressText = null;
        this.modelDownloadPercent = null;
      } catch (err) {
        if (token !== this.playToken) return;
        this.error = err instanceof Error ? err.message : String(err);
        this.status = 'paused';
        this.modelProgressText = null;
        this.modelDownloadPercent = null;
        this.emitState();
        return;
      }
    }

    if (token !== this.playToken) return;

    this.status = 'buffering';
    this.emitState();

    try {
      // Immediately redirect lookahead so clicking any sentence in a long PDF cancels stale
      // distant work and warms both `clamped` and `clamped + 1` in parallel right away.
      this.synthQueue.focusAt(clamped);
      const clip = await this.synthQueue.ensureAt(clamped);
      if (token !== this.playToken) return;
      if (!engineLoaded) {
        const targetSec = this.initialBufferTarget(clamped);
        if (clip.durationSec < targetSec) {
          await this.bufferForPlayback(clamped, targetSec, 6, token);
          if (token !== this.playToken) return;
        }
      }
      await this.startClipOnActive(clip, clamped, token);
    } catch (err) {
      if (token !== this.playToken) return;
      this.error = err instanceof Error ? err.message : String(err);
      this.status = 'paused';
      this.emitState();
    }
  }

  private getOrCreateBlobUrl(clip: SynthesizedClip): string {
    const existing = this.blobUrls.get(clip.cacheKey);
    if (existing) return existing;
    const url = URL.createObjectURL(new Blob([clip.wavBuffer], { type: 'audio/wav' }));
    this.blobUrls.set(clip.cacheKey, url);
    return url;
  }

  private preloadStandby(nextIndex: number): void {
    const nextItem = this.queue[nextIndex];
    if (!nextItem) return;
    const clip = this.synthQueue.getCached(nextItem.sentenceId, nextItem.spokenText);
    if (!clip) return;
    if (this.standbyKey === clip.cacheKey && this.standbyIndex === nextIndex) return;

    const url = this.getOrCreateBlobUrl(clip);
    const audio = this.standbyAudio;
    audio.pause();
    audio.src = url;
    applyPlaybackRate(audio, this.speed);
    audio.load();
    this.standbyKey = clip.cacheKey;
    this.standbyIndex = nextIndex;
  }

  private async startClipOnActive(
    clip: SynthesizedClip,
    index: number,
    token: number,
  ): Promise<void> {
    const url = this.getOrCreateBlobUrl(clip);
    const audio = this.activeAudio;
    audio.pause();
    audio.src = url;
    audio.currentTime = Math.min(this.resumeOffsetSec, Math.max(0, clip.durationSec - 0.05));
    this.resumeOffsetSec = 0;
    applyPlaybackRate(audio, this.speed);

    this.activeClip = clip;
    this.currentIndex = index;
    this.handlingSentenceEnded = false;
    this.highlighter.setActiveSentence(clip.sentenceId, this.autoScrollEnabled);
    if (this.autoScrollEnabled) {
      this.callbacks.onAutoScrollSentence?.(clip.sentenceId);
    }

    // Start lookahead synthesis and preload standby slot if next clip is already ready.
    this.synthQueue.focusAt(index);
    this.preloadStandby(index + 1);

    await audio.play();
    if (token !== this.playToken) return;
    // Re-assert playbackRate after play() resolves so Chromium never silently resets
    // rate to 1.0x when metadata finishes loading on a freshly assigned blob URL.
    applyPlaybackRate(audio, this.speed);

    this.lastPlayAdvanceTs = performance.now();
    this.lastPlayAdvanceTime = audio.currentTime;
    this.stalledNudgeCount = 0;
    this.status = 'playing';
    this.startRafLoop();
    this.emitState();
  }

  private async handleSentenceEnded(): Promise<void> {
    if (this.handlingSentenceEnded) return;
    this.handlingSentenceEnded = true;
    const token = this.playToken;

    const nextIndex = this.currentIndex + 1;
    if (nextIndex >= this.queue.length) {
      this.handlingSentenceEnded = false;
      this.stopRafLoop();
      this.highlighter.setActiveWord(this.activeClip?.sentenceId ?? '', null);
      this.status = 'idle';
      this.activeWord = null;
      this.emitState();
      return;
    }

    const nextItem = this.queue[nextIndex]!;
    const cachedNext = this.synthQueue.getCached(nextItem.sentenceId, nextItem.spokenText);

    // Fast path: standby audio element already preloaded next sentence -> swap seamlessly!
    if (cachedNext) {
      // A clip can finish synthesizing while the previous play() is still pending.
      this.preloadStandby(nextIndex);
      this.activeSlot = this.activeSlot === 'A' ? 'B' : 'A';
      this.standbyKey = null;
      this.standbyIndex = -1;
      this.activeClip = cachedNext;
      this.currentIndex = nextIndex;
      this.activeWord = null;
      this.activeAudio.currentTime = 0;
      applyPlaybackRate(this.activeAudio, this.speed);
      this.highlighter.setActiveSentence(cachedNext.sentenceId, this.autoScrollEnabled);
      if (this.autoScrollEnabled) {
        this.callbacks.onAutoScrollSentence?.(cachedNext.sentenceId);
      }
      this.synthQueue.focusAt(nextIndex);
      this.preloadStandby(nextIndex + 1);

      try {
        await this.activeAudio.play();
        if (token !== this.playToken) return;
        applyPlaybackRate(this.activeAudio, this.speed);
        this.handlingSentenceEnded = false;
        this.lastPlayAdvanceTs = performance.now();
        this.lastPlayAdvanceTime = this.activeAudio.currentTime;
        this.stalledNudgeCount = 0;
        this.status = 'playing';
        this.startRafLoop();
        this.emitState();
      } catch (err) {
        if (token !== this.playToken) return;
        this.handlingSentenceEnded = false;
        this.error = err instanceof Error ? err.message : String(err);
        this.status = 'paused';
        this.emitState();
      }
      return;
    }

    // Slow path (real underrun): accumulate an adaptive buffer cushion computed from
    // measured synthesis speed vs. active playbackSpeed so playback won't stutter again!
    this.stopRafLoop();
    this.status = 'buffering';
    this.activeClip = null;
    this.currentIndex = nextIndex;
    this.highlighter.setActiveSentence(nextItem.sentenceId, this.autoScrollEnabled);
    const plan = this.bufferAdvisor.computePlan({
      playbackSpeed: this.speed,
      remainingAudioSec: this.computeRemaining1xSec(nextIndex),
    });
    try {
      const clip = await this.bufferForPlayback(
        nextIndex, plan.rebufferTargetSec, plan.rebufferMaxClips, token,
      );
      if (token !== this.playToken) return;
      this.handlingSentenceEnded = false;
      await this.startClipOnActive(clip, nextIndex, token);
    } catch (err) {
      if (token !== this.playToken) return;
      this.handlingSentenceEnded = false;
      this.error = err instanceof Error ? err.message : String(err);
      this.status = 'paused';
      this.emitState();
    }
  }

  private startRafLoop(): void {
    this.stopRafLoop();
    const tick = (now: number) => {
      if (this.status !== 'playing' || !this.activeClip) {
        this.rafId = null;
        return;
      }

      const audio = this.activeAudio;
      if (Math.abs(audio.playbackRate - this.speed) > 0.01) {
        applyPlaybackRate(audio, this.speed);
      }

      // Watchdog 1: catch missed `ended` events (can happen in Chromium at 2.5x–4.0x rates).
      const nearEnd =
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        audio.currentTime >= audio.duration - 0.025 &&
        audio.paused;
      if (audio.ended || nearEnd) {
        this.rafId = null;
        void this.handleSentenceEnded();
        return;
      }

      const t = audio.currentTime;
      if (t !== this.lastPlayAdvanceTime) {
        this.lastPlayAdvanceTime = t;
        this.lastPlayAdvanceTs = now;
        this.stalledNudgeCount = 0;
      } else if (now - this.lastPlayAdvanceTs > 1600 && this.stalledNudgeCount < 2) {
        // Watchdog 2: self-heal Chromium audio pipeline hiccup on freshly assigned blob URLs.
        this.stalledNudgeCount++;
        this.lastPlayAdvanceTs = now;
        applyPlaybackRate(audio, this.speed);
        if (audio.readyState === 0 && audio.src) {
          audio.load();
        }
        void audio.play().catch(() => {});
      }

      const word = findActiveWordAtTime(this.activeClip.words, t);
      this.highlighter.setActiveWord(this.activeClip.sentenceId, word);

      const wordText = word?.text ?? null;
      if (wordText !== this.activeWord || now - this.lastUiTimeUpdate >= 250) {
        this.activeWord = wordText;
        this.lastUiTimeUpdate = now;
        this.emitState();
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopRafLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private stopAndResetPosition(): void {
    this.playToken++;
    this.stopRafLoop();
    this.audioA.pause();
    this.audioB.pause();
    this.audioA.removeAttribute('src');
    this.audioB.removeAttribute('src');
    this.audioA.load();
    this.audioB.load();
    this.standbyKey = null;
    this.standbyIndex = -1;
    this.activeClip = null;
    this.activeWord = null;
    this.currentIndex = 0;
    this.resumeOffsetSec = 0;
    this.status = 'idle';
    this.highlighter.clear();
    this.emitState();
  }

  /**
   * Releases all document audio buffers and revokes every object URL when
   * closing a document (while keeping the loaded TTS worker warm if reused).
   */
  clearDocumentAudio(): void {
    this.stopAndResetPosition();
    this.synthQueue.clearAll();
    this.queue = [];
    for (const url of this.blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
    this.prebufferCurrent = 0;
    this.prebufferTotal = 0;
    this.rebufferReadySec = 0;
    this.rebufferTargetSec = 0;
    this.error = null;
    this.emitState();
  }

  dispose(): void {
    this.clearDocumentAudio();
    if (this.unlockBlobUrl) {
      URL.revokeObjectURL(this.unlockBlobUrl);
      this.unlockBlobUrl = null;
    }
    this.engine.dispose();
  }

  private emitState(): void {
    const realDurations = this.synthQueue.getRealDurationsMap();
    const curAudioTime =
      this.getPosition().offsetSec;
    const times = computePlaybackProgressTimes(
      this.queue,
      this.currentIndex,
      curAudioTime,
      realDurations,
      this.speed,
    );

    const bufStats = this.synthQueue.getBufferedAheadStats(
      this.currentIndex,
      this.status !== 'playing',
    );

    this.callbacks.onStateChange({
      status: this.status,
      currentIndex: this.currentIndex,
      totalSentences: this.queue.length,
      activeSentenceId: this.queue[this.currentIndex]?.sentenceId ?? null,
      activeWord: this.activeWord,
      activeTimingSource: this.activeClip?.timingSource ?? null,
      speed: this.speed,
      elapsedSec: times.elapsedSec,
      remainingSec: times.remainingSec,
      totalSec: times.totalSec,
      bufferedCount: bufStats.count,
      bufferedSec: bufStats.durationSec,
      rebufferReadySec: this.rebufferReadySec,
      rebufferTargetSec: this.rebufferTargetSec,
      effectiveGenSpeedX: this.bufferAdvisor.hasMeasurements()
        ? Number((1 / this.bufferAdvisor.getEffectiveRtf()).toFixed(1))
        : null,
      measuredSingleWorkerRtf: this.bufferAdvisor.hasMeasurements()
        ? Number(this.bufferAdvisor.getSingleWorkerRtf().toFixed(2))
        : null,
      prebufferCurrent: this.prebufferCurrent,
      prebufferTotal: this.prebufferTotal,
      modelProgressText: this.modelProgressText,
      modelDownloadPercent: this.modelDownloadPercent,
      error: this.error,
    });
  }
}
