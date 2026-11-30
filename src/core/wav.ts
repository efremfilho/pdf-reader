/**
 * Pure PCM Float32/Int16 -> 16-bit mono WAV encoder & reader.
 * Used for in-browser playback clips, Int16 PCM extraction, and streaming WAV fallback.
 */

export interface PcmHealthReport {
  finiteRatio: number;
  peakAbs: number;
  rms: number;
  isHealthy: boolean;
}

/**
 * Validates synthesized Float32 PCM to catch WebGPU fp16 NaN/Inf corruption,
 * exploded ConvTranspose outputs, or dead-silent buffers before WAV encoding.
 */
export function analyzePcmHealth(pcm: Float32Array, expectNonSilent = true): PcmHealthReport {
  if (pcm.length === 0) {
    return { finiteRatio: 1, peakAbs: 0, rms: 0, isHealthy: !expectNonSilent };
  }
  let finiteCount = 0;
  let peakAbs = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]!;
    if (Number.isFinite(v)) {
      finiteCount++;
      const a = Math.abs(v);
      if (a > peakAbs) peakAbs = a;
      sumSq += v * v;
    }
  }
  const finiteRatio = finiteCount / pcm.length;
  const rms = finiteCount > 0 ? Math.sqrt(sumSq / finiteCount) : 0;
  const isHealthy =
    finiteRatio >= 0.999 &&
    peakAbs < 50 &&
    (!expectNonSilent || rms > 1e-5);
  return { finiteRatio, peakAbs, rms, isHealthy };
}

export function float32ToInt16(pcm: Float32Array): Int16Array {
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const raw = pcm[i]!;
    const s = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

export function encodeMonoWav(pcm: Float32Array, sampleRate: number): ArrayBuffer {
  return encodeInt16ChunksToWav([float32ToInt16(pcm)], sampleRate);
}

/**
 * Concatenates an array of mono Int16 PCM chunks into a single valid 16-bit
 * RIFF/WAVE ArrayBuffer without ever expanding to Float32.
 */
export function encodeInt16ChunksToWav(chunks: Int16Array[], sampleRate: number): ArrayBuffer {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  const dst = new Uint8Array(buffer, 44);
  let byteOffset = 0;
  for (const chunk of chunks) {
    const src = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    dst.set(src, byteOffset);
    byteOffset += src.byteLength;
  }

  return buffer;
}

/**
 * Extracts raw mono Int16 PCM samples and sample rate from a 44-byte RIFF/WAVE buffer.
 */
export function extractInt16FromWav(wavBuffer: ArrayBuffer): {
  pcmInt16: Int16Array;
  sampleRate: number;
} {
  if (wavBuffer.byteLength < 44) {
    throw new Error('Invalid WAV buffer: shorter than 44 bytes');
  }
  const view = new DataView(wavBuffer);
  const sampleRate = view.getUint32(24, true);
  const dataByteLength = Math.min(view.getUint32(40, true), wavBuffer.byteLength - 44);
  const sampleCount = Math.floor(dataByteLength / 2);
  // Copy into a cleanly aligned Int16Array so transfers never detach the cached WAV buffer.
  const copy = wavBuffer.slice(44, 44 + sampleCount * 2);
  return { pcmInt16: new Int16Array(copy), sampleRate };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
