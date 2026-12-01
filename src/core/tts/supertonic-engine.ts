/**
 * Supertonic 3 implementation of `TtsEngine`.
 * Wraps an injected worker RPC adapter so `src/core` stays DOM-free.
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

export const SUPERTONIC_VOICES: readonly TtsVoiceInfo[] = SUPERTONIC_MODEL.voices.map((id) => ({
  id,
  label: id.startsWith('F') ? `Voice ${id} (Female)` : `Voice ${id} (Male)`,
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

export class SupertonicTtsEngine implements TtsEngine {
  readonly id = 'supertonic-3';
  private readonly createAdapter: () => SupertonicWorkerAdapter;
  private adapter: SupertonicWorkerAdapter | null = null;
  private readonly backend: ExecutionBackend;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private progressListeners = new Set<(progress: ProgressPayload) => void>();
  private lastProgress: ProgressPayload | null = null;
  private readonly canRecreateAdapter: boolean;
  actualBackend: ExecutionBackend;

  constructor(
    adapterOrFactory: SupertonicWorkerAdapter | (() => SupertonicWorkerAdapter),
    backend: ExecutionBackend,
  ) {
    if (typeof adapterOrFactory === 'function') {
      this.createAdapter = adapterOrFactory;
      this.canRecreateAdapter = true;
    } else {
      this.adapter = adapterOrFactory;
      this.createAdapter = () => adapterOrFactory;
      this.canRecreateAdapter = false;
    }
    this.backend = backend;
    this.actualBackend = backend;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  displayNameForVoice(): string {
    return 'Supertonic 3';
  }

  sampleRateForVoice(): number {
    return SUPERTONIC_MODEL.sampleRate;
  }

  async load(onProgress?: (progress: ProgressPayload) => void): Promise<void> {
    if (this.loaded) return;
    if (onProgress) {
      this.progressListeners.add(onProgress);
      if (this.lastProgress) {
        onProgress(this.lastProgress);
      }
    }
    if (!this.loadPromise) {
      if (!this.adapter) {
        this.adapter = this.createAdapter();
      }
      this.loadPromise = this.adapter
        .init(this.backend, (progress) => {
          this.lastProgress = progress;
          for (const listener of this.progressListeners) {
            listener(progress);
          }
        })
        .then((info) => {
          this.actualBackend = info.actualBackend;
          this.loaded = true;
        })
        .catch((err) => {
          if (this.canRecreateAdapter) {
            this.adapter?.terminate();
            this.adapter = null;
          }
          throw err;
        })
        .finally(() => {
          this.loadPromise = null;
          this.lastProgress = null;
          this.progressListeners.clear();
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
    const res = await this.adapter.synthesize(
      text,
      options.lang,
      options.voice,
      options.numInferenceSteps ?? 5,
    );
    return {
      pcm: res.pcm,
      sampleRate: res.sampleRate,
      durationSec: res.audioDurationSec,
      synthMs: res.synthMs,
      rtf: res.rtf,
      wordTimings: res.wordTimings,
    };
  }

  cancelPending(): void {
    this.adapter?.cancelPending?.();
  }

  dispose(): void {
    this.loaded = false;
    this.loadPromise = null;
    this.lastProgress = null;
    this.progressListeners.clear();
    this.adapter?.terminate();
    this.adapter = null;
  }
}
