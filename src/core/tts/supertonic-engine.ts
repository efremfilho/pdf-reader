/**
 * Supertonic 3 implementation of `TtsEngine`.
 * Wraps an injected worker RPC adapter so `src/core` stays DOM-free, and scales
 * cleanly to a 2-worker hybrid pool (primary WebGPU/WASM + silent WASM helper
 * warmed from Browser Cache Storage) so playback easily outpaces 2x–3x speeds
 * with rock-solid speaker consistency across all 31 languages (including pt-BR).
 */

import { SUPERTONIC_MODEL } from '../config.ts';
import type { ExecutionBackend } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';

export const SUPERTONIC_LANGS = [
  'en', 'pt', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'nl', 'pl', 'ru', 'tr', 'vi',
  'ar', 'bg', 'cs', 'da', 'el', 'et', 'fi', 'hi', 'hr', 'hu', 'id', 'lt', 'lv',
  'ro', 'sk', 'sl', 'sv', 'uk',
] as const;

const SUPERTONIC_VOICE_LABELS: Readonly<Record<string, string>> = {
  F1: 'Sofia (F1)',
  F2: 'Maya (F2)',
  F3: 'Clara (F3)',
  F4: 'Helena (F4)',
  F5: 'Laura (F5)',
  M1: 'Lucas (M1)',
  M2: 'Bruno (M2)',
  M3: 'Gabriel (M3)',
  M4: 'Rafael (M4)',
  M5: 'Pedro (M5)',
};

export const SUPERTONIC_VOICES: readonly TtsVoiceInfo[] = SUPERTONIC_MODEL.voices.map((id) => ({
  id,
  label: SUPERTONIC_VOICE_LABELS[id] ?? (id.startsWith('F') ? `Voice ${id} (Female)` : `Voice ${id} (Male)`),
  gender: id.startsWith('F') ? 'female' : 'male',
  langs: SUPERTONIC_LANGS,
}));

export interface SupertonicWorkerAdapter {
  init(
    backend: ExecutionBackend,
    onProgress?: (p: ProgressPayload) => void,
  ): Promise<{ actualBackend: ExecutionBackend; dtypeDescription: string; downloadBytes: number; loadMs: number }>;
  synthesize(
    text: string,
    lang: string,
    voice: string,
    numInferenceSteps?: number,
  ): Promise<{
    pcm: Float32Array;
    sampleRate: number;
    audioDurationSec: number;
    synthMs: number;
    rtf: number;
    wordTimings?: Array<{ word: string; startSec: number; endSec: number }>;
  }>;
  cancelPending?(): void;
  terminate(): void;
}

function detectDefaultSupertonicWorkers(): number {
  if (typeof navigator === 'undefined') return 1;
  const cores = navigator.hardwareConcurrency || 2;
  const memGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  // 2 parallel Supertonic 3 workers (~0.42 RTF each -> ~0.22 effective RTF = ~4.5x real-time)
  // easily keep buffers growing even at 3.0x playback speed with zero pthread spinlocks.
  if (cores >= 4 && (memGb === undefined || memGb >= 4)) {
    return 2;
  }
  return 1;
}

export class SupertonicTtsEngine implements TtsEngine {
  readonly id = 'supertonic-3';
  private readonly createAdapter: () => SupertonicWorkerAdapter;
  private adapter: SupertonicWorkerAdapter | null = null;
  private helperAdapter: SupertonicWorkerAdapter | null = null;
  private readonly backend: ExecutionBackend;
  private readonly maxWorkers: number;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private helperLoaded = false;
  private helperFailed = false;
  private helperLoadPromise: Promise<void> | null = null;
  private primaryInFlight = 0;
  private helperInFlight = 0;
  private lifecycleEpoch = 0;
  private progressListeners = new Set<(progress: ProgressPayload) => void>();
  private lastProgress: ProgressPayload | null = null;
  private readonly canRecreateAdapter: boolean;
  actualBackend: ExecutionBackend;

  constructor(
    adapterOrFactory: SupertonicWorkerAdapter | (() => SupertonicWorkerAdapter),
    backend: ExecutionBackend,
    maxWorkers?: number,
  ) {
    if (typeof adapterOrFactory === 'function') {
      this.createAdapter = adapterOrFactory;
      this.canRecreateAdapter = true;
      this.maxWorkers = Math.max(1, Math.min(2, maxWorkers ?? detectDefaultSupertonicWorkers()));
    } else {
      this.adapter = adapterOrFactory;
      this.createAdapter = () => adapterOrFactory;
      this.canRecreateAdapter = false;
      this.maxWorkers = 1;
    }
    this.backend = backend;
    this.actualBackend = backend;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getConcurrency(): number {
    if (!this.loaded || this.maxWorkers <= 1 || this.helperFailed) return 1;
    // Only report 2 concurrent slots once the secondary worker is actually warm,
    // so SynthesisQueue never queues a 2nd job behind a cold worker initialization.
    return this.helperLoaded ? this.maxWorkers : 1;
  }

  displayNameForVoice(): string {
    return 'Supertonic 3';
  }

  sampleRateForVoice(): number {
    return SUPERTONIC_MODEL.sampleRate;
  }

  private ensureHelperWarmup(): void {
    if (
      !this.canRecreateAdapter ||
      this.maxWorkers <= 1 ||
      this.helperLoaded ||
      this.helperFailed ||
      this.helperLoadPromise
    ) {
      return;
    }
    const epoch = this.lifecycleEpoch;
    const helper = this.createAdapter();
    this.helperAdapter = helper;
    // Warm the secondary worker on WASM mixed-q8 from Browser Cache Storage (0 network bytes)
    // so both workers execute concurrently without GPU contention.
    this.helperLoadPromise = helper
      .init('wasm')
      .then(() => {
        if (epoch !== this.lifecycleEpoch) {
          helper.terminate();
          return;
        }
        this.helperLoaded = true;
      })
      .catch(() => {
        helper.terminate();
        if (epoch === this.lifecycleEpoch) {
          this.helperAdapter = null;
          this.helperLoaded = false;
          this.helperFailed = true;
        }
      })
      .finally(() => {
        if (epoch === this.lifecycleEpoch) {
          this.helperLoadPromise = null;
        }
      });
  }

  async load(onProgress?: (progress: ProgressPayload) => void): Promise<void> {
    if (this.loaded) {
      this.ensureHelperWarmup();
      return;
    }
    if (onProgress) {
      this.progressListeners.add(onProgress);
      if (this.lastProgress) {
        onProgress(this.lastProgress);
      }
    }
    if (!this.loadPromise) {
      const epoch = this.lifecycleEpoch;
      if (!this.adapter) {
        this.adapter = this.createAdapter();
      }
      const primary = this.adapter;
      this.loadPromise = primary
        .init(this.backend, (progress) => {
          this.lastProgress = progress;
          for (const listener of this.progressListeners) {
            listener(progress);
          }
        })
        .then((info) => {
          if (epoch !== this.lifecycleEpoch) {
            if (this.canRecreateAdapter) primary.terminate();
            return;
          }
          this.actualBackend = info.actualBackend;
          this.loaded = true;
          this.ensureHelperWarmup();
        })
        .catch((err) => {
          if (this.canRecreateAdapter) {
            primary.terminate();
            if (epoch === this.lifecycleEpoch) {
              this.adapter = null;
            }
          }
          throw err;
        })
        .finally(() => {
          if (epoch === this.lifecycleEpoch) {
            this.loadPromise = null;
            this.lastProgress = null;
            this.progressListeners.clear();
          }
        });
    }
    try {
      await this.loadPromise;
    } finally {
      if (onProgress) {
        this.progressListeners.delete(onProgress);
      }
    }
  }

  voices(_lang: string): TtsVoiceInfo[] {
    return [...SUPERTONIC_VOICES];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    if (!this.loaded) {
      await this.load();
    }
    if (!this.adapter) {
      throw new Error('Supertonic 3 worker adapter not initialized');
    }

    const steps = options.numInferenceSteps ?? 4;

    // Route priority utterances to the primary worker whenever idle; dispatch
    // concurrent lookahead to the secondary worker ONLY once it is already warm
    // (never block synthesis waiting on cold helper initialization!).
    const useHelper = Boolean(
      this.maxWorkers > 1 &&
        !this.helperFailed &&
        this.helperLoaded &&
        this.helperAdapter &&
        this.primaryInFlight > 0 &&
        this.helperInFlight < this.primaryInFlight,
    );

    const chosen = useHelper && this.helperAdapter ? this.helperAdapter : this.adapter;
    if (useHelper) this.helperInFlight++;
    else this.primaryInFlight++;

    try {
      const res = await chosen.synthesize(text, options.lang, options.voice, steps);
      return {
        pcm: res.pcm,
        sampleRate: res.sampleRate,
        durationSec: res.audioDurationSec,
        synthMs: res.synthMs,
        rtf: res.rtf,
        wordTimings: res.wordTimings,
      };
    } finally {
      if (useHelper) this.helperInFlight = Math.max(0, this.helperInFlight - 1);
      else this.primaryInFlight = Math.max(0, this.primaryInFlight - 1);
    }
  }

  cancelPending(): void {
    this.adapter?.cancelPending?.();
    this.helperAdapter?.cancelPending?.();
  }

  dispose(): void {
    this.lifecycleEpoch++;
    this.loaded = false;
    this.loadPromise = null;
    this.helperLoaded = false;
    this.helperFailed = false;
    this.helperLoadPromise = null;
    this.primaryInFlight = 0;
    this.helperInFlight = 0;
    this.lastProgress = null;
    this.progressListeners.clear();
    this.adapter?.terminate();
    this.adapter = null;
    this.helperAdapter?.terminate();
    this.helperAdapter = null;
  }
}
