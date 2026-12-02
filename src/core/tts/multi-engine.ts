/**
 * Composite `TtsEngine` that routes lazily between:
 * - Rápido PT-BR (default for Brazilian Portuguese, Apache-2.0, 48 kHz, 4 native speakers)
 * - Supertonic 3 (default for English & multilingual, 44.1 kHz, 10 voices)
 * - Kokoro-82M Timestamped (compact 82 MB English & Portuguese voices with native timestamps)
 *
 * No worker downloads weights until a voice belonging to that engine is actually
 * loaded, synthesized, or exported.
 */

import { SUPERTONIC_MODEL } from '../config.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import { KOKORO_EN_VOICES, KOKORO_PT_VOICES, isKokoroVoice } from './kokoro-engine.ts';
import { RAPIDO_PT_VOICES, isRapidoVoice } from './rapido-engine.ts';
import { SUPERTONIC_VOICES } from './supertonic-engine.ts';
import type { TtsEngine, TtsSynthesisResult, TtsSynthesizeOptions, TtsVoiceInfo } from './types.ts';

export class MultiTtsEngine implements TtsEngine {
  readonly id = 'multi-tts';
  private readonly supertonic: TtsEngine;
  private readonly kokoro: TtsEngine;
  private readonly rapido?: TtsEngine;

  constructor(supertonic: TtsEngine, kokoro: TtsEngine, rapido?: TtsEngine) {
    this.supertonic = supertonic;
    this.kokoro = kokoro;
    this.rapido = rapido;
  }

  private pickEngine(voice?: string): TtsEngine {
    if (voice && isRapidoVoice(voice) && this.rapido) return this.rapido;
    if (voice && isKokoroVoice(voice)) return this.kokoro;
    return this.supertonic;
  }

  isLoaded(voice?: string): boolean {
    const target = this.pickEngine(voice);
    return target.isLoaded ? target.isLoaded(voice) : false;
  }

  getConcurrency(voice?: string): number {
    const target = this.pickEngine(voice);
    return target.getConcurrency ? target.getConcurrency(voice) : 1;
  }

  displayNameForVoice(voice?: string): string {
    if (voice && isRapidoVoice(voice) && this.rapido) return 'Rápido PT-BR';
    if (voice && isKokoroVoice(voice)) return 'Kokoro 82M';
    return 'Supertonic 3';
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
      return [
        ...SUPERTONIC_VOICES,
        ...KOKORO_PT_VOICES,
        ...(this.rapido ? RAPIDO_PT_VOICES : []),
      ];
    }
    if (lang === 'en') {
      return [...SUPERTONIC_VOICES, ...KOKORO_EN_VOICES];
    }
    return [...SUPERTONIC_VOICES];
  }

  async synthesize(text: string, options: TtsSynthesizeOptions): Promise<TtsSynthesisResult> {
    return this.pickEngine(options.voice).synthesize(text, options);
  }

  cancelPending(): void {
    this.rapido?.cancelPending?.();
    this.kokoro.cancelPending?.();
    this.supertonic.cancelPending?.();
  }

  dispose(): void {
    this.rapido?.dispose();
    this.supertonic.dispose();
    this.kokoro.dispose();
  }
}
