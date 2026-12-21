/**
 * Rápido TTS (`edwixx/rapido-tts` / `OpenVoiceOS-Model-Exports/rapido-pt_br-edwixx-graphemes`, Apache-2.0)
 * implementation of `TtsEngine` for native 48 kHz Brazilian Portuguese (`pt-BR`).
 *
 * Both Brazilian Portuguese speakers share a single cached ONNX model,
 * so switching voices between female and male Brazilian narrators requires zero
 * extra download and produces native frame-exact word timestamps.
 */

import { RAPIDO_MODEL } from '../config.ts';
import type { ExecutionBackend } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';


export interface RapidoVoiceSpec extends TtsVoiceInfo {
  speakerId: number;
}

export const RAPIDO_PT_VOICES: readonly RapidoVoiceSpec[] = [
  { id: 'rapido:1', speakerId: 1, label: 'Marina', gender: 'female', langs: ['pt'] },
  { id: 'rapido:2', speakerId: 2, label: 'Bruno', gender: 'male', langs: ['pt'] },
] as const;

export function resolveRapidoVoiceSpec(voiceId?: string): RapidoVoiceSpec {
  const exact = RAPIDO_PT_VOICES.find((v) => v.id === voiceId);
  if (exact) return exact;
  return RAPIDO_PT_VOICES[0]!;
}

export interface RapidoWorkerAdapter {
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

// iOS does not report deviceMemory. Never infer ample RAM from core count alone.
export function isCompactDevice(): boolean {
  if (typeof navigator === 'undefined') return true;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return (memory !== undefined && memory < 6)
    || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
}

function detectDefaultRapidoWorkers(): number {
  if (isCompactDevice()) return 1;
  return navigator.hardwareConcurrency >= 4 ? 2 : 1;
}

export class RapidoTtsEngine implements TtsEngine {
  readonly id = 'rapido-pt-br';
  private readonly createAdapter: () => RapidoWorkerAdapter;
  private adapter: RapidoWorkerAdapter | null = null;
  private helperAdapter: RapidoWorkerAdapter | null = null;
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
  actualBackend: ExecutionBackend;

  constructor(
    createAdapter: () => RapidoWorkerAdapter,
    backend: ExecutionBackend,
    maxWorkers = detectDefaultRapidoWorkers(),
  ) {
    this.createAdapter = createAdapter;
    this.backend = backend;
    this.actualBackend = backend;
    this.maxWorkers = Math.max(1, Math.min(2, maxWorkers));
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getConcurrency(): number {
    if (!this.loaded || this.maxWorkers <= 1 || this.helperFailed) return 1;
    return this.helperLoaded || this.helperLoadPromise ? this.maxWorkers : 1;
  }

  displayNameForVoice(): string {
    return 'Rápido PT-BR';
  }

  sampleRateForVoice(): number {
    return RAPIDO_MODEL.sampleRate;
  }

  private ensureHelperWarmup(): void {
    if (this.maxWorkers <= 1 || this.helperLoaded || this.helperFailed || this.helperLoadPromise) {
      return;
    }
    const epoch = this.lifecycleEpoch;
    const helper = this.createAdapter();
    this.helperAdapter = helper;
    // Always run the helper on single-threaded WASM so it runs in parallel with zero
    // GPU contention against the primary WebGPU decoder worker (and reads from Cache Storage).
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
            primary.terminate();
            return;
          }
          this.actualBackend = info.actualBackend;
          this.loaded = true;
          // Weights are now cached locally in Browser Cache Storage; warm helper silently.
          this.ensureHelperWarmup();
        })
        .catch((err) => {
          primary.terminate();
          if (epoch === this.lifecycleEpoch) {
            this.adapter = null;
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

  voices(lang: string): TtsVoiceInfo[] {
    return lang === 'pt' ? [...RAPIDO_PT_VOICES] : [];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    if (!this.loaded) {
      await this.load();
    }
    // The first sentence starts on the primary immediately. Dispatch the next
    // one as soon as the helper initializes, even while the first is in flight.
    if (this.primaryInFlight && this.helperLoadPromise) await this.helperLoadPromise;
    if (!this.adapter) {
      throw new Error('Rápido PT-BR worker adapter not initialized');
    }

    const spec = resolveRapidoVoiceSpec(options.voice);
    const steps = options.numInferenceSteps ?? 4;

    // Route priority utterances to the faster primary (WebGPU) slot whenever idle.
    // Dispatch concurrent lookahead to the CPU helper ONLY once it is already warm
    // so synthesis never blocks waiting on cold helper startup.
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
      const res = await chosen.synthesize(text, 'pt', String(spec.speakerId), steps);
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
