/**
 * Composite `TtsEngine` that routes lazily between Supertonic 3 (default, 31
 * languages incl. PT & EN) and Kokoro-82M Timestamped (opt-in English voices
 * with native per-word duration timestamps).
 *
 * Neither worker downloads weights until a voice belonging to that engine is
 * actually synthesized or exported.
 */

import { SUPERTONIC_MODEL } from '../config.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import { KOKORO_EN_VOICES, KOKORO_PT_VOICES, isKokoroVoice } from './kokoro-engine.ts';
import { SUPERTONIC_VOICES } from './supertonic-engine.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';

export class MultiTtsEngine implements TtsEngine {
  readonly id = 'multi-tts';
  private readonly supertonic: TtsEngine;
  private readonly kokoro: TtsEngine;

  constructor(supertonic: TtsEngine, kokoro: TtsEngine) {
    this.supertonic = supertonic;
    this.kokoro = kokoro;
  }

  private pickEngine(voice?: string): TtsEngine {
    return voice && isKokoroVoice(voice) ? this.kokoro : this.supertonic;
  }

  isLoaded(voice?: string): boolean {
    const target = this.pickEngine(voice);
    return target.isLoaded ? target.isLoaded(voice) : false;
  }

  displayNameForVoice(voice?: string): string {
    return voice && isKokoroVoice(voice) ? 'Kokoro 82M' : 'Supertonic 3';
  }

  sampleRateForVoice(voice?: string): number {
    const target = this.pickEngine(voice);
    return target.sampleRateForVoice?.(voice) ?? SUPERTONIC_MODEL.sampleRate;
  }

  async load(onProgress?: (progress: ProgressPayload) => void, voice?: string): Promise<void> {
    await this.pickEngine(voice).load(onProgress, voice);
  }

  voices(lang: string): TtsVoiceInfo[] {
    if (lang === 'pt') {
      return [...KOKORO_PT_VOICES, ...SUPERTONIC_VOICES];
    }
    if (lang === 'en') {
      return [...SUPERTONIC_VOICES, ...KOKORO_EN_VOICES];
    }
    return [...SUPERTONIC_VOICES];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    return this.pickEngine(options.voice).synthesize(text, options);
  }

  dispose(): void {
    this.supertonic.dispose();
    this.kokoro.dispose();
  }
}
