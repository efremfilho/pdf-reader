/**
 * Rápido TTS (`edwixx/rapido-tts` / `Phoonnx/phoonnx-rapido`, Apache-2.0)
 * implementation of `TtsEngine` for native 48 kHz Brazilian Portuguese (`pt-BR`).
 *
 * All 4 curated Brazilian Portuguese speakers share a single cached ONNX model,
 * so switching voices between female and male Brazilian narrators requires zero
 * extra download and produces native frame-exact word timestamps.
 */

import { RAPIDO_MODEL } from '../config.ts';
import type { ExecutionBackend } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import type { SupertonicWorkerAdapter } from './supertonic-engine.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';

export const RAPIDO_VOICE_PREFIX = 'rapido:';

export interface RapidoVoiceSpec extends TtsVoiceInfo {
  speakerId: number;
}

export const RAPIDO_PT_VOICES: readonly RapidoVoiceSpec[] = [
  { id: 'rapido:0', speakerId: 0, label: 'Clara (BR F)', gender: 'female', langs: ['pt'] },
  { id: 'rapido:1', speakerId: 1, label: 'Marina (BR F)', gender: 'female', langs: ['pt'] },
  { id: 'rapido:2', speakerId: 2, label: 'Bruno (BR M)', gender: 'male', langs: ['pt'] },
  { id: 'rapido:5', speakerId: 5, label: 'Lucas (BR M)', gender: 'male', langs: ['pt'] },
] as const;

export function isRapidoVoice(voiceId: string): boolean {
  return voiceId.startsWith(RAPIDO_VOICE_PREFIX);
}

export function resolveRapidoVoiceSpec(voiceId: string): RapidoVoiceSpec {
  const exact = RAPIDO_PT_VOICES.find((v) => v.id === voiceId);
  if (exact) return exact;
  return RAPIDO_PT_VOICES[0]!;
}

export interface RapidoWorkerAdapter extends SupertonicWorkerAdapter {
  cancelPending?(): void;
}

export class RapidoTtsEngine implements TtsEngine {
  readonly id = 'rapido-pt-br';
  private readonly createAdapter: () => RapidoWorkerAdapter;
  private adapter: RapidoWorkerAdapter | null = null;
  private readonly backend: ExecutionBackend;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private progressListeners = new Set<(progress: ProgressPayload) => void>();
  private lastProgress: ProgressPayload | null = null;
  actualBackend: ExecutionBackend;

  constructor(createAdapter: () => RapidoWorkerAdapter, backend: ExecutionBackend) {
    this.createAdapter = createAdapter;
    this.backend = backend;
    this.actualBackend = backend;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  displayNameForVoice(): string {
    return 'Rápido PT-BR';
  }

  sampleRateForVoice(): number {
    return RAPIDO_MODEL.sampleRate;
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
          this.adapter?.terminate();
          this.adapter = null;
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

  voices(lang: string): TtsVoiceInfo[] {
    return lang === 'pt' ? [...RAPIDO_PT_VOICES] : [];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    if (!this.loaded) {
      await this.load();
    }
    if (!this.adapter) {
      throw new Error('Rápido PT-BR worker adapter not initialized');
    }
    const spec = resolveRapidoVoiceSpec(options.voice);
    const res = await this.adapter.synthesize(
      text,
      'pt',
      String(spec.speakerId),
      options.numInferenceSteps ?? 4,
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
