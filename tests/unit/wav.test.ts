import { describe, expect, it } from 'vitest';
import { analyzePcmHealth, encodeMonoWav, float32ToInt16 } from '../../src/core/wav.ts';

describe('wav encoder & PCM health validation', () => {
  it('clamps float32 PCM samples and sanitizes NaN/Infinity cleanly', () => {
    const out = float32ToInt16(
      new Float32Array([-1.5, -1, 0, 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]),
    );
    expect(Array.from(out)).toEqual([-32768, -32768, 0, 32767, 32767, 0, 0]);
  });

  it('detects WebGPU fp16 NaN corruption, silence, and exploded ConvTranspose peaks', () => {
    const clean = new Float32Array([0.1, -0.15, 0.25, -0.2]);
    expect(analyzePcmHealth(clean, true).isHealthy).toBe(true);

    const nanCorrupted = new Float32Array([Number.NaN, Number.NaN, Number.NaN]);
    expect(analyzePcmHealth(nanCorrupted, true).isHealthy).toBe(false);

    const deadSilent = new Float32Array(1000);
    expect(analyzePcmHealth(deadSilent, true).isHealthy).toBe(false);

    const exploded = new Float32Array([0.1, 300_000, -250_000]);
    expect(analyzePcmHealth(exploded, true).isHealthy).toBe(false);
  });

  it('writes a valid 16-bit mono RIFF/WAVE header', () => {
    const pcm = new Float32Array(4410); // 0.1s at 44.1 kHz
    const wav = encodeMonoWav(pcm, 44100);
    const view = new DataView(wav);
    const magic = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3),
    );
    expect(magic).toBe('RIFF');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(40, true)).toBe(pcm.length * 2);
    expect(wav.byteLength).toBe(44 + pcm.length * 2);
  });
});
