/**
 * DOM-free streaming audio export orchestrator.
 * Reuses already-cached WAV clips, synthesizes missing sentences at 1x speed,
 * inserts short inter-block pauses, converts to Int16, and streams directly
 * into the encoder worker (MP3 with automatic WAV fallback).
 */

import { SUPERTONIC_MODEL } from '../config.ts';
import type { SynthesizedClip } from '../tts/synthesis-queue.ts';
import type { ReadingQueueItem, TtsEngine } from '../tts/types.ts';
import { extractInt16FromWav, float32ToInt16 } from '../wav.ts';
import type { ProgressPayload } from '../worker-protocol.ts';
import { computePauseAfterMs } from './audio-export-plan.ts';

export interface AudioEncoderAdapter {
  start(
    sampleRate: number,
    preferMp3: boolean,
  ): Promise<{ format: 'mp3' | 'wav'; fallbackReason?: string }>;
  pushChunk(pcmInt16: Int16Array, pauseAfterMs: number): Promise<{ totalDurationSec: number }>;
  finish(): Promise<{
    format: 'mp3' | 'wav';
    mimeType: 'audio/mpeg' | 'audio/wav';
    audioBuffer: ArrayBuffer;
    durationSec: number;
    fallbackReason?: string;
  }>;
  cancel(): Promise<void>;
  terminate(): void;
}

export interface AudioExportProgress {
  phase: 'loading-model' | 'encoding' | 'finalizing';
  current: number;
  total: number;
  percent: number;
  format: 'mp3' | 'wav';
  durationSec: number;
  detail?: string;
}

export interface AudioExportResult {
  format: 'mp3' | 'wav';
  mimeType: 'audio/mpeg' | 'audio/wav';
  audioBuffer: ArrayBuffer;
  durationSec: number;
  fallbackReason?: string;
}

export interface ExportAudioOptions {
  queue: ReadingQueueItem[];
  lang: string;
  voice: string;
  engine: TtsEngine;
  encoder: AudioEncoderAdapter;
  getCachedClip?: (sentenceId: string) => SynthesizedClip | undefined;
  preferMp3?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: AudioExportProgress) => void;
}

/**
 * Streams all sentences in `queue` into `encoder` as Int16 mono PCM chunks.
 * If MP3 encoding throws mid-stream, transparently falls back to Int16 WAV
 * reusing synthesized Int16 buffers for any already-synthesized items.
 */
export async function exportReadingQueueAudio(
  opts: ExportAudioOptions,
): Promise<AudioExportResult> {
  const { queue, lang, voice, engine, encoder, getCachedClip, signal, onProgress } = opts;
  if (queue.length === 0) {
    throw new Error('No speakable sentences to export.');
  }

  const checkAbort = () => {
    if (signal?.aborted) {
      throw new DOMException('Audio export cancelled', 'AbortError');
    }
  };

  checkAbort();
  onProgress?.({
    phase: 'loading-model',
    current: 0,
    total: queue.length,
    percent: 0,
    format: opts.preferMp3 === false ? 'wav' : 'mp3',
    durationSec: 0,
  });

  await engine.load((p: ProgressPayload) => {
    if (signal?.aborted) return;
    onProgress?.({
      phase: 'loading-model',
      current: 0,
      total: queue.length,
      percent: p.percent ?? 0,
      format: opts.preferMp3 === false ? 'wav' : 'mp3',
      durationSec: 0,
      detail:
        p.loadedBytes && p.totalBytes
          ? `${(p.loadedBytes / 1048576).toFixed(1)} / ${(p.totalBytes / 1048576).toFixed(1)} MB`
          : p.detail,
    });
  }, voice);

  checkAbort();

  // Determine actual sample rate from first cached clip or active engine/voice rate.
  const firstCached = getCachedClip?.(queue[0]!.sentenceId);
  const sampleRate: number =
    firstCached?.sampleRate ??
    engine.sampleRateForVoice?.(voice) ??
    SUPERTONIC_MODEL.sampleRate;

  const runPass = async (preferMp3: boolean): Promise<AudioExportResult> => {
    const started = await encoder.start(sampleRate, preferMp3);
    const activeFormat = started.format;
    let accumulatedDurationSec = 0;

    for (let i = 0; i < queue.length; i++) {
      checkAbort();
      const item = queue[i]!;
      const cached = getCachedClip?.(item.sentenceId);
      let pcmInt16: Int16Array;

      if (cached) {
        pcmInt16 = extractInt16FromWav(cached.wavBuffer).pcmInt16;
      } else {
        const synthesized = await engine.synthesize(item.spokenText, {
          lang,
          voice,
          numInferenceSteps: 5,
        });
        checkAbort();
        pcmInt16 = float32ToInt16(synthesized.pcm);
      }

      const pauseAfterMs = computePauseAfterMs(queue, i);
      const ack = await encoder.pushChunk(pcmInt16, pauseAfterMs);
      accumulatedDurationSec = ack.totalDurationSec;

      onProgress?.({
        phase: 'encoding',
        current: i + 1,
        total: queue.length,
        percent: Math.round(((i + 1) / queue.length) * 100),
        format: activeFormat,
        durationSec: accumulatedDurationSec,
      });
    }

    checkAbort();
    onProgress?.({
      phase: 'finalizing',
      current: queue.length,
      total: queue.length,
      percent: 100,
      format: activeFormat,
      durationSec: accumulatedDurationSec,
    });

    const finished = await encoder.finish();
    return {
      format: finished.format,
      mimeType: finished.mimeType,
      audioBuffer: finished.audioBuffer,
      durationSec: finished.durationSec,
      fallbackReason: finished.fallbackReason ?? started.fallbackReason,
    };
  };

  try {
    return await runPass(opts.preferMp3 !== false);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
      await encoder.cancel().catch(() => {});
      throw new DOMException('Audio export cancelled', 'AbortError');
    }

    // Automatic WAV fallback if MP3 encoding failed mid-stream.
    if (opts.preferMp3 !== false) {
      await encoder.cancel().catch(() => {});
      const reason = err instanceof Error ? err.message : String(err);
      const wavResult = await runPass(false);
      return { ...wavResult, fallbackReason: reason };
    }
    throw err;
  }
}
