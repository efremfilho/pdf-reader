import { describe, expect, it } from 'vitest';
import {
  KOKORO_EN_VOICES,
  KOKORO_PT_VOICES,
  KokoroTtsEngine,
  isKokoroVoice,
  resolveKokoroVoiceSpec,
} from '../../src/core/tts/kokoro-engine.ts';
import {
  KOKORO_MAX_TOKENS,
  KOKORO_VOCAB,
  durationsToWordTimings,
  normalizeIpaForKokoro,
  tokenizeEnglishForKokoro,
} from '../../src/core/tts/kokoro-phonemize.ts';
import { ptBrWordToIpa, ptNumberToWords, tokenizePtBrForKokoro } from '../../src/core/tts/kokoro-pt-br-g2p.ts';
import { MultiTtsEngine } from '../../src/core/tts/multi-engine.ts';
import { SupertonicTtsEngine } from '../../src/core/tts/supertonic-engine.ts';

describe('kokoro-phonemize (MIT pure-JS English G2P)', () => {
  it('normalizes dark-L, rhotic schwa, and ASCII g/r strictly into Kokoro vocab', () => {
    const norm = normalizeIpaForKokoro('həˈɫoʊ wɝɫd gr');
    expect(norm).toBe('həˈloʊ wɜɹld ɡɹ');
    for (const ch of norm) {
      expect(KOKORO_VOCAB[ch]).toBeDefined();
    }
  });

  it('tokenizes English sentences with valid IDs, expanded numbers, and exact per-word token spans', () => {
    const chunks = tokenizeEnglishForKokoro(
      'Modern browsers run neural PDF readers locally at 2.1 seconds.',
      'en-US',
    );
    expect(chunks).toHaveLength(1);
    const chunk = chunks[0]!;
    expect(chunk.tokenIds.length).toBeGreaterThan(20);
    expect(chunk.tokenIds.length).toBeLessThanOrEqual(KOKORO_MAX_TOKENS);
    for (const id of chunk.tokenIds) {
      expect(id).toBeGreaterThan(0);
    }

    const words = chunk.wordSpans.map((w) => w.word);
    expect(words).toContain('Modern');
    expect(words).toContain('browsers');
    expect(words).toContain('PDF');
    expect(words).toContain('seconds');

    // Token spans must be strictly non-overlapping and inside padded [1 .. tokenIds.length].
    for (let i = 0; i < chunk.wordSpans.length; i++) {
      const span = chunk.wordSpans[i]!;
      expect(span.paddedStart).toBeGreaterThanOrEqual(1);
      expect(span.paddedEnd).toBeGreaterThan(span.paddedStart);
      expect(span.paddedEnd).toBeLessThanOrEqual(chunk.tokenIds.length + 1);
      if (i > 0) {
        expect(span.paddedStart).toBeGreaterThanOrEqual(chunk.wordSpans[i - 1]!.paddedEnd);
      }
    }
  });

  it('supports British RP dialect without errors', () => {
    const chunks = tokenizeEnglishForKokoro('Better schedule and water.', 'en-GB');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.tokenIds.length).toBeGreaterThan(10);
  });

  it('splits very long utterances safely below Kokoro 510-token limit', () => {
    const longSentence = Array.from(
      { length: 45 },
      () => 'Synchronized neural synthesis operates completely inside the local browser.',
    ).join(' ');
    const chunks = tokenizeEnglishForKokoro(longSentence, 'en-US');
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.tokenIds.length).toBeLessThanOrEqual(KOKORO_MAX_TOKENS);
      expect(c.wordSpans.length).toBeGreaterThan(0);
    }
  });

  it('maps Kokoro per-token durations accurately into word timestamps in seconds', () => {
    // Padded sequence: [0(pad), w1(2 tokens), space(1), w2(3 tokens), 0(pad)] -> length 8
    const spans = [
      { word: 'Hello', paddedStart: 1, paddedEnd: 3 },
      { word: 'world', paddedStart: 4, paddedEnd: 7 },
    ];
    // Total duration units = 2 + 4 + 4 + 2 + 3 + 5 + 4 + 1 = 25 units
    // Audio = 24000 samples @ 24000 Hz = 1.000 s -> 0.04 s per unit
    const durations = [2, 4, 4, 2, 3, 5, 4, 1];
    const timings = durationsToWordTimings(spans, durations, 24000, 24000, 0.5);

    expect(timings).toHaveLength(2);
    // Hello: units [2..10] -> [0.08..0.40] + 0.50 offset = [0.58..0.90]
    expect(timings[0]!.word).toBe('Hello');
    expect(timings[0]!.startSec).toBeCloseTo(0.58, 4);
    expect(timings[0]!.endSec).toBeCloseTo(0.9, 4);
    // world: units [12..24] -> [0.48..0.96] + 0.50 offset = [0.98..1.46]
    expect(timings[1]!.word).toBe('world');
    expect(timings[1]!.startSec).toBeCloseTo(0.98, 4);
    expect(timings[1]!.endSec).toBeCloseTo(1.46, 4);
  });

  it('routes lazily between Supertonic 3 (44.1 kHz) and Kokoro 82M (24 kHz) in MultiTtsEngine', async () => {
    let supertonicInits = 0;
    let kokoroInits = 0;

    const supertonic = new SupertonicTtsEngine(
      () => ({
        async init() {
          supertonicInits++;
          return { actualBackend: 'wasm', dtypeDescription: 'q8', downloadBytes: 0, loadMs: 1 };
        },
        async synthesize() {
          return { pcm: new Float32Array(4410), sampleRate: 44_100, audioDurationSec: 0.1, synthMs: 1, rtf: 0.01 };
        },
        terminate() {},
      }),
      'wasm',
    );
    const kokoro = new KokoroTtsEngine(
      () => ({
        async init() {
          kokoroInits++;
          return { actualBackend: 'wasm', dtypeDescription: 'q8f16', downloadBytes: 0, loadMs: 1 };
        },
        async synthesize(_text, _lang, voice) {
          return {
            pcm: new Float32Array(2400),
            sampleRate: 24_000,
            audioDurationSec: 0.1,
            synthMs: 1,
            rtf: 0.01,
            wordTimings: [{ word: voice, startSec: 0, endSec: 0.1 }],
          };
        },
        terminate() {},
      }),
      'wasm',
    );

    const multi = new MultiTtsEngine(supertonic, kokoro);
    expect(isKokoroVoice('kokoro:af_heart')).toBe(true);
    expect(isKokoroVoice('kokoro:pf_dora')).toBe(true);
    expect(isKokoroVoice('F1')).toBe(false);
    expect(resolveKokoroVoiceSpec('kokoro:bf_emma').dialect).toBe('en-GB');
    expect(resolveKokoroVoiceSpec('kokoro:pf_dora').dialect).toBe('pt-BR');
    expect(multi.voices('en').length).toBe(10 + KOKORO_EN_VOICES.length);
    expect(multi.voices('pt').length).toBe(10 + KOKORO_PT_VOICES.length);
    expect(multi.sampleRateForVoice('F1')).toBe(44_100);
    expect(multi.sampleRateForVoice('kokoro:af_heart')).toBe(24_000);
    expect(multi.sampleRateForVoice('kokoro:pf_dora')).toBe(24_000);

    // Loading/synthesizing Kokoro must NOT initialize Supertonic.
    await multi.load(undefined, 'kokoro:af_heart');
    const res = await multi.synthesize('Hello.', { lang: 'en', voice: 'kokoro:af_heart' });
    expect(kokoroInits).toBe(1);
    expect(supertonicInits).toBe(0);
    expect(res.sampleRate).toBe(24_000);
    expect(res.wordTimings?.[0]?.word).toBe('af_heart');

    multi.dispose();
  });

  it('converts Brazilian Portuguese words, palatalizations, coda -l, nasals, and numbers into valid Kokoro IPA', () => {
    expect(ptNumberToWords(2027)).toBe('dois mil e vinte e sete');
    // Brazilian palatalization (ti/di -> ʧ/ʤ) and coda -l vocalization (-> w)
    expect(ptBrWordToIpa('Brasil')).toContain('w');
    expect(ptBrWordToIpa('digital')).toContain('ʤ');
    expect(ptBrWordToIpa('digital')).toContain('w');
    expect(ptBrWordToIpa('contratação')).toContain('ɐ\u0303w\u0303');
    expect(ptBrWordToIpa('noite')).toContain('ʧi');

    const chunks = tokenizePtBrForKokoro(
      'Contratação especializada no 1º trimestre de 2027 para Design System e PDFs digitais.',
    );
    expect(chunks).toHaveLength(1);
    const chunk = chunks[0]!;
    expect(chunk.tokenIds.length).toBeGreaterThan(30);
    for (const id of chunk.tokenIds) {
      expect(id).toBeGreaterThan(0);
    }
    for (const ch of chunk.phonemes) {
      expect(KOKORO_VOCAB[ch]).toBeDefined();
    }
    expect(chunk.wordSpans.map((s) => s.word)).toContain('1º');
    expect(chunk.wordSpans.map((s) => s.word)).toContain('2027');
    expect(chunk.wordSpans.map((s) => s.word)).toContain('digitais');
  });
});
