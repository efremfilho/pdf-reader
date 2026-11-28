import { describe, expect, it } from 'vitest';
import { encodeMonoWav, float32ToInt16 } from '../../src/core/wav.ts';

describe('wav encoder', () => {
  it('clamps float32 PCM samples cleanly to int16 bounds', () => {
    const out = float32ToInt16(new Float32Array([-1.5, -1, 0, 1, 1.5]));
    expect(Array.from(out)).toEqual([-32768, -32768, 0, 32767, 32767]);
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
