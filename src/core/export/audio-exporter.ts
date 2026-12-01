/**
 * DOM-free streaming & batched audio export orchestrator.
 *
 * Performance optimizations:
 * 1. Reuses already-streamed WAV clips from `SynthesisQueue` in 0 ms.
 * 2. Batches consecutive uncached sentences up to `batchMaxChars` (~170 chars)
 *    into single ONNX forward passes within Kokoro's sweet-spot attention window.
 * 3. Supports a multi-worker TTS engine pool (`extraEngines`) combined with
 *    pipelined MP3/WAV encoding so TTS synthesis and WebCodecs/mediabunny MP3
 *    encoding run concurrently while preserving exact reading order.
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
  etaSec?: number;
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
  extraEngines?: TtsEngine[];
  encoder: AudioEncoderAdapter;
  getCachedClip?: (sentenceId: string, spokenText?: string) => SynthesizedClip | undefined;
  preferMp3?: boolean;
  /** Max characters to group into a single uncached TTS synthesis pass (0 disables batching). */
  batchMaxChars?: number;
  signal?: AbortSignal;
  onProgress?: (progress: AudioExportProgress) => void;
}

interface ExportWorkBatch {
  batchIndex: number;
  startIndex: number;
  endIndexInclusive: number;
  cachedClip?: SynthesizedClip;
  combinedText: string;
  pauseAfterMs: number;
}

function ensureTerminalPunctuation(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /[.!?;:…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function buildExportBatches(
  queue: ReadingQueueItem[],
  getCachedClip: ((sentenceId: string, spokenText?: string) => SynthesizedClip | undefined) | undefined,
  batchMaxChars: number,
): ExportWorkBatch[] {
  const batches: ExportWorkBatch[] = [];
  let i = 0;

  while (i < queue.length) {
    const item = queue[i]!;
    const cached = getCachedClip?.(item.sentenceId, item.spokenText);

    if (cached || batchMaxChars <= 0) {
      batches.push({
        batchIndex: batches.length,
        startIndex: i,
        endIndexInclusive: i,
        cachedClip: cached,
        combinedText: item.spokenText,
        pauseAfterMs: computePauseAfterMs(queue, i),
      });
      i++;
      continue;
    }

    // Group consecutive uncached sentences up to `batchMaxChars` so a single ONNX
    // forward pass synthesizes a natural multi-sentence paragraph/utterance.
    const parts: string[] = [ensureTerminalPunctuation(item.spokenText)];
    let charLen = parts[0]!.length;
    let endIdx = i;

    while (endIdx + 1 < queue.length) {
      const next = queue[endIdx + 1]!;
      if (getCachedClip?.(next.sentenceId, next.spokenText)) break;
      const formatted = ensureTerminalPunctuation(next.spokenText);
      if (charLen + 1 + formatted.length > batchMaxChars) break;
      parts.push(formatted);
      charLen += 1 + formatted.length;
      endIdx++;
    }

    batches.push({
      batchIndex: batches.length,
      startIndex: i,
      endIndexInclusive: endIdx,
      combinedText: parts.join(' '),
      pauseAfterMs: computePauseAfterMs(queue, endIdx),
    });
    i = endIdx + 1;
  }

  return batches;
}

/**
 * Streams all sentences in `queue` into `encoder` as Int16 mono PCM chunks.
 * If MP3 encoding throws mid-stream, transparently falls back to Int16 WAV
 * reusing already-synthesized Int16 buffers so zero TTS work is repeated!
 */
export async function exportReadingQueueAudio(
  opts: ExportAudioOptions,
): Promise<AudioExportResult> {
  const {
    queue,
    lang,
    voice,
    engine,
    extraEngines = [],
    encoder,
    getCachedClip,
    batchMaxChars = 170,
    signal,
    onProgress,
  } = opts;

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

  // Warm any helper pool workers in parallel from Browser Cache Storage (0 network bytes).
  const activeEngines: TtsEngine[] = [engine];
  if (extraEngines.length > 0) {
    await Promise.all(
      extraEngines.map(async (helper) => {
        try {
          await helper.load(undefined, voice);
          activeEngines.push(helper);
        } catch {
          // If a helper worker fails to init, continue cleanly with the primary engine.
        }
      }),
    );
  }

  checkAbort();

  const firstCached = getCachedClip?.(queue[0]!.sentenceId, queue[0]!.spokenText);
  const sampleRate: number =
    firstCached?.sampleRate ??
    engine.sampleRateForVoice?.(voice) ??
    SUPERTONIC_MODEL.sampleRate;

  const batches = buildExportBatches(queue, getCachedClip, batchMaxChars);
  // Keep synthesized Int16 buffers indexed by batch so WAV fallback never re-runs TTS!
  const synthesizedInt16ByBatch = new Map<number, Int16Array>();
  let ttsFailedFatal = false;

  const runPass = async (preferMp3: boolean): Promise<AudioExportResult> => {
    const started = await encoder.start(sampleRate, preferMp3);
    const activeFormat = started.format;
    let accumulatedDurationSec = 0;
    const tExportStart = performance.now();

    onProgress?.({
      phase: 'encoding',
      current: 0,
      total: queue.length,
      percent: 1,
      format: activeFormat,
      durationSec: 0,
    });

    const readyChunks = new Map<number, Int16Array>();
    let nextToEncode = 0;
    let nextBatchCursor = 0;
    let fatalSynthErr: unknown = null;

    // Ordered consumer chain: pushes ready batches 0, 1, 2... into the encoder worker
    // concurrently while TTS workers keep synthesizing ahead!
    let encodeChain = Promise.resolve();
    const flushReadyToEncoder = () => {
      while (readyChunks.has(nextToEncode)) {
        const idx = nextToEncode++;
        const pcm = readyChunks.get(idx)!;
        readyChunks.delete(idx);
        const batch = batches[idx]!;

        encodeChain = encodeChain.then(async () => {
          checkAbort();
          const ack = await encoder.pushChunk(pcm, batch.pauseAfterMs);
          accumulatedDurationSec = ack.totalDurationSec;

          const doneSentences = batch.endIndexInclusive + 1;
          const elapsedSec = (performance.now() - tExportStart) / 1000;
          const etaSec =
            doneSentences > 0 && doneSentences < queue.length && elapsedSec > 0.4
              ? Math.max(
                  1,
                  Math.round((elapsedSec / doneSentences) * (queue.length - doneSentences)),
                )
              : undefined;

          onProgress?.({
            phase: 'encoding',
            current: doneSentences,
            total: queue.length,
            percent: Math.round((doneSentences / queue.length) * 100),
            format: activeFormat,
            durationSec: accumulatedDurationSec,
            etaSec,
          });
        });
      }
    };

    const runWorkerSlot = async (workerEngine: TtsEngine) => {
      while (!fatalSynthErr) {
        checkAbort();
        const bIdx = nextBatchCursor++;
        if (bIdx >= batches.length) return;
        const batch = batches[bIdx]!;

        try {
          let pcmInt16 = synthesizedInt16ByBatch.get(bIdx);
          if (!pcmInt16) {
            if (batch.cachedClip) {
              pcmInt16 = extractInt16FromWav(batch.cachedClip.wavBuffer).pcmInt16;
            } else {
              const synthesized = await workerEngine.synthesize(batch.combinedText, {
                lang,
                voice,
                numInferenceSteps: 4,
              });
              checkAbort();
              pcmInt16 = float32ToInt16(synthesized.pcm);
            }
            synthesizedInt16ByBatch.set(bIdx, pcmInt16);
          }

          readyChunks.set(bIdx, pcmInt16);
          flushReadyToEncoder();
        } catch (err) {
          ttsFailedFatal = true;
          fatalSynthErr = err;
          return;
        }
      }
    };

    const workerSlots: TtsEngine[] = [];
    for (const w of activeEngines) {
      const cap = Math.max(1, w.getConcurrency?.(voice) ?? 1);
      for (let s = 0; s < cap; s++) {
        workerSlots.push(w);
      }
    }
    const slotCount = Math.min(workerSlots.length, batches.length);
    await Promise.all(
      workerSlots.slice(0, slotCount).map((w) => runWorkerSlot(w)),
    );

    if (fatalSynthErr) {
      throw fatalSynthErr;
    }

    flushReadyToEncoder();
    await encodeChain;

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

    // Automatic WAV fallback if MP3 encoding failed mid-stream (reuses synthesizedInt16ByBatch!).
    if (opts.preferMp3 !== false && !ttsFailedFatal) {
      await encoder.cancel().catch(() => {});
      const reason = err instanceof Error ? err.message : String(err);
      const wavResult = await runPass(false);
      return { ...wavResult, fallbackReason: reason };
    }
    throw err;
  } finally {
    synthesizedInt16ByBatch.clear();
  }
}
