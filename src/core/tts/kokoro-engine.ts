/**
 * Kokoro-82M v1.0 Timestamped implementation of `TtsEngine` (English only).
 *
 * Uses `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (Apache-2.0) with a
 * 100% MIT-licensed pure-JS English G2P (`phonemize/en-g2p`, zero GPL / zero
 * eSpeak NG), returning native per-word timestamps derived directly from the
 * ONNX model's `durations` output tensor.
 */

import { KOKORO_MODEL } from '../config.ts';
import type { ExecutionBackend } from '../types.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import type { SupertonicWorkerAdapter } from './supertonic-engine.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';

export const KOKORO_VOICE_PREFIX = 'kokoro:';

export interface KokoroVoiceSpec extends TtsVoiceInfo {
  /** Raw filename stem under `voices/<stem>.bin` in the HF repo. */
  fileStem: string;
  dialect: 'en-US' | 'en-GB';
}

export const KOKORO_VOICES: readonly KokoroVoiceSpec[] = [
  { id: 'kokoro:af_heart', fileStem: 'af_heart', label: 'Heart (US F)', gender: 'female', langs: ['en'], dialect: 'en-US' },
  { id: 'kokoro:af_bella', fileStem: 'af_bella', label: 'Bella (US F)', gender: 'female', langs: ['en'], dialect: 'en-US' },
  { id: 'kokoro:af_sarah', fileStem: 'af_sarah', label: 'Sarah (US F)', gender: 'female', langs: ['en'], dialect: 'en-US' },
  { id: 'kokoro:am_adam', fileStem: 'am_adam', label: 'Adam (US M)', gender: 'male', langs: ['en'], dialect: 'en-US' },
  { id: 'kokoro:am_michael', fileStem: 'am_michael', label: 'Michael (US M)', gender: 'male', langs: ['en'], dialect: 'en-US' },
  { id: 'kokoro:bf_emma', fileStem: 'bf_emma', label: 'Emma (UK F)', gender: 'female', langs: ['en'], dialect: 'en-GB' },
  { id: 'kokoro:bm_george', fileStem: 'bm_george', label: 'George (UK M)', gender: 'male', langs: ['en'], dialect: 'en-GB' },
] as const;

export function isKokoroVoice(voiceId: string): boolean {
  return voiceId.startsWith(KOKORO_VOICE_PREFIX);
}

export function resolveKokoroVoiceSpec(voiceId: string): KokoroVoiceSpec {
  const clean = voiceId.startsWith(KOKORO_VOICE_PREFIX)
    ? voiceId
    : `${KOKORO_VOICE_PREFIX}${voiceId}`;
  return KOKORO_VOICES.find((v) => v.id === clean) ?? KOKORO_VOICES[0]!;
}

export type KokoroWorkerAdapter = SupertonicWorkerAdapter;

export class KokoroTtsEngine implements TtsEngine {
  readonly id = 'kokoro-82m';
  private readonly createAdapter: () => KokoroWorkerAdapter;
  private adapter: KokoroWorkerAdapter | null = null;
  private readonly backend: ExecutionBackend;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  actualBackend: ExecutionBackend;

  constructor(createAdapter: () => KokoroWorkerAdapter, backend: ExecutionBackend) {
    this.createAdapter = createAdapter;
    this.backend = backend;
    this.actualBackend = backend;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  displayNameForVoice(): string {
    return 'Kokoro 82M';
  }

  sampleRateForVoice(): number {
    return KOKORO_MODEL.sampleRate;
  }

  async load(onProgress?: (progress: ProgressPayload) => void): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      if (!this.adapter) {
        this.adapter = this.createAdapter();
      }
      this.loadPromise = this.adapter
        .init(this.backend, onProgress)
        .then((info) => {
          this.actualBackend = info.actualBackend;
          this.loaded = true;
        })
        .catch((err) => {
          this.loadPromise = null;
          throw err;
        });
    }
    return this.loadPromise;
  }

  voices(lang: string): TtsVoiceInfo[] {
    return lang === 'en' ? [...KOKORO_VOICES] : [];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    if (!this.loaded) {
      await this.load();
    }
    if (!this.adapter) {
      throw new Error('Kokoro worker adapter not initialized');
    }
    const spec = resolveKokoroVoiceSpec(options.voice);
    const res = await this.adapter.synthesize(text, 'en', spec.fileStem, 1);
    return {
      pcm: res.pcm,
      sampleRate: res.sampleRate,
      durationSec: res.audioDurationSec,
      synthMs: res.synthMs,
      rtf: res.rtf,
      wordTimings: res.wordTimings,
    };
  }

  dispose(): void {
    this.loaded = false;
    this.loadPromise = null;
    this.adapter?.terminate();
    this.adapter = null;
  }
}
