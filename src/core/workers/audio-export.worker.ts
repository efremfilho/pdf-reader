/**
 * Streaming mono 1x audio export Web Worker (Stage 3).
 *
 * - Accepts Int16 mono PCM chunks one sentence at a time (`export:push-chunk`)
 *   plus short inter-sentence/inter-block pauses.
 * - Encodes MP3 in a streaming fashion via `mediabunny` + `@mediabunny/mp3-encoder`
 *   using a self-hosted worker file (`mp3/mediabunny-mp3-encoder.worker.js`, zero
 *   blob: worker URLs for strict CSP / Chrome Manifest V3 compatibility).
 * - Automatically falls back to Int16 WAV if MP3 encoding fails at startup or
 *   during chunk encoding, keeping memory bounded even on long documents.
 */

import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  Mp3OutputFormat,
  Output,
  canEncodeAudio,
} from 'mediabunny';
import { resolveAppAssetUrl } from '../config.ts';
import { encodeInt16ChunksToWav } from '../wav.ts';
import type {
  AudioExportWorkerRequest,
  AudioExportWorkerResponse,
} from '../worker-protocol.ts';

const MP3_WORKER_SYMBOL = Symbol.for('@mediabunny/mp3-encoder:workerUrl');

let mp3Registered = false;
let activeFormat: 'mp3' | 'wav' = 'mp3';
let fallbackReason: string | undefined;
let sampleRate = 44_100;
let totalSamples = 0;

// Streaming MP3 state
let output: Output<Mp3OutputFormat, BufferTarget> | null = null;
let audioSource: AudioSampleSource | null = null;
let target: BufferTarget | null = null;

// Int16 WAV fallback chunks (populated ONLY when activeFormat === 'wav')
let wavChunks: Int16Array[] = [];

function post(msg: AudioExportWorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

async function resetSession(): Promise<void> {
  if (output) {
    try {
      await output.cancel();
    } catch {
      // ignore cancel errors on already finished/errored output
    }
  }
  output = null;
  audioSource = null;
  target = null;
  wavChunks = [];
  totalSamples = 0;
  fallbackReason = undefined;
}

async function pushInt16ToMp3(int16: Int16Array): Promise<void> {
  if (!audioSource || int16.length === 0) return;
  const timestampSec = totalSamples / sampleRate;
  const sample = new AudioSample({
    data: int16,
    format: 's16',
    numberOfChannels: 1,
    sampleRate,
    timestamp: timestampSec,
  });
  try {
    await audioSource.add(sample);
  } finally {
    sample.close();
  }
  totalSamples += int16.length;
}

function pushInt16ToWav(int16: Int16Array): void {
  if (int16.length === 0) return;
  wavChunks.push(int16);
  totalSamples += int16.length;
}

self.onmessage = async (event: MessageEvent<AudioExportWorkerRequest>) => {
  const req = event.data;

  try {
    if (req.type === 'export:cancel') {
      await resetSession();
      post({ id: req.id, type: 'export:cancelled' });
      return;
    }

    if (req.type === 'export:start') {
      await resetSession();
      sampleRate = req.sampleRate || 44_100;
      const preferMp3 = req.preferMp3 !== false;

      if (preferMp3) {
        try {
          // Point @mediabunny/mp3-encoder strictly to our self-hosted local worker file (no blob: URL).
          (globalThis as Record<PropertyKey, unknown>)[MP3_WORKER_SYMBOL] = resolveAppAssetUrl(
            'mp3/mediabunny-mp3-encoder.worker.js',
            req.appBaseUrl,
          );
          if (!mp3Registered) {
            if (!(await canEncodeAudio('mp3'))) {
              registerMp3Encoder();
            }
            mp3Registered = true;
          }

          target = new BufferTarget();
          output = new Output({
            format: new Mp3OutputFormat(),
            target,
          });
          audioSource = new AudioSampleSource({
            codec: 'mp3',
            bitrate: req.bitrate ?? 96_000,
          });
          output.addAudioTrack(audioSource);
          await output.start();
          activeFormat = 'mp3';
        } catch (mp3Err) {
          await resetSession();
          activeFormat = 'wav';
          fallbackReason = mp3Err instanceof Error ? mp3Err.message : String(mp3Err);
        }
      } else {
        activeFormat = 'wav';
      }

      post({
        id: req.id,
        type: 'export:started',
        format: activeFormat,
        fallbackReason,
      });
      return;
    }

    if (req.type === 'export:push-chunk') {
      const pcm = new Int16Array(req.pcmInt16);
      const pauseSamples =
        req.pauseAfterMs > 0 ? Math.round((sampleRate * req.pauseAfterMs) / 1000) : 0;
      const silence = pauseSamples > 0 ? new Int16Array(pauseSamples) : null;

      if (activeFormat === 'mp3') {
        await pushInt16ToMp3(pcm);
        if (silence) await pushInt16ToMp3(silence);
      } else {
        pushInt16ToWav(pcm);
        if (silence) pushInt16ToWav(silence);
      }

      post({
        id: req.id,
        type: 'export:chunk-ack',
        totalDurationSec: totalSamples / sampleRate,
      });
      return;
    }

    if (req.type === 'export:finish') {
      const durationSec = totalSamples / sampleRate;

      if (activeFormat === 'mp3' && output && target && audioSource) {
        audioSource.close();
        await output.finalize();
        const mp3Buf = target.buffer;
        if (!mp3Buf || mp3Buf.byteLength === 0) {
          throw new Error('MP3 encoder finalized with an empty buffer');
        }
        const outBuf = mp3Buf.slice(0);
        const reason = fallbackReason;
        output = null;
        await resetSession();
        post(
          {
            id: req.id,
            type: 'export:done',
            format: 'mp3',
            mimeType: 'audio/mpeg',
            audioBuffer: outBuf,
            durationSec,
            fallbackReason: reason,
          },
          [outBuf],
        );
        return;
      }

      const wavBuf = encodeInt16ChunksToWav(wavChunks, sampleRate);
      const reason = fallbackReason;
      await resetSession();
      post(
        {
          id: req.id,
          type: 'export:done',
          format: 'wav',
          mimeType: 'audio/wav',
          audioBuffer: wavBuf,
          durationSec,
          fallbackReason: reason,
        },
        [wavBuf],
      );
    }
  } catch (err) {
    await resetSession();
    post({
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
