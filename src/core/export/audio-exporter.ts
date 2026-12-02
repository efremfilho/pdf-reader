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
  /** Optional predicate; when true, secondary export workers yield CPU to active playback. */
  isPlaybackActive?: () => boolean;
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
    isPlaybackActive,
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

  checkAbort();

  const firstCached = getCachedClip?.(queue[0]!.sentenceId, queue[0]!.spokenText);
  const sampleRate: number =
    firstCached?.sampleRate ??
    engine.sampleRateForVoice?.(voice) ??
    SUPERTONIC_MODEL.sampleRate;

  const batches = buildExportBatches(queue, getCachedClip, batchMaxChars);
  // Keep only un-encoded Int16 chunks (or chunk 0 until MP3 encoding is verified healthy)
  // so multi-hour offline exports stay bounded at a few MB of RAM instead of >1 GB.
  const synthesizedInt16ByBatch = new Map<number, Int16Array>();
  let mp3VerifiedHealthy = false;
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
          if (activeFormat === 'mp3') {
            mp3VerifiedHealthy = true;
          }
          // Release raw PCM immediately after encoding to prevent RAM bloat on long PDFs.
          if (mp3VerifiedHealthy || activeFormat === 'wav') {
            synthesizedInt16ByBatch.delete(idx);
          }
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

    const runWorkerSlot = async (workerEngine: TtsEngine, slotIdx: number) => {
      while (!fatalSynthErr) {
        checkAbort();
        // When live playback is active, secondary export workers yield politely so
        // listening never stutters; full parallel pool resumes immediately on pause.
        if (slotIdx > 0 && isPlaybackActive?.()) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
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
            if (!mp3VerifiedHealthy && activeFormat === 'mp3') {
              synthesizedInt16ByBatch.set(bIdx, pcmInt16);
            }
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

    // Start encoding immediately on primary engine; warm extra pool helpers lazily
    // in parallel from Cache Storage so startup never stalls waiting on N cold workers!
    const primaryCap = Math.max(1, engine.getConcurrency?.(voice) ?? 1);
    const slotPromises: Array<Promise<void>> = [];
    for (let s = 0; s < Math.min(primaryCap, batches.length); s++) {
      slotPromises.push(runWorkerSlot(engine, s));
    }
    const maxHelpers = Math.min(extraEngines.length, Math.max(0, batches.length - primaryCap));
    for (let hIdx = 0; hIdx < maxHelpers; hIdx++) {
      const helper = extraEngines[hIdx]!;
      const slotIdx = primaryCap + hIdx;
      slotPromises.push(
        (async () => {
          try {
            if (hIdx > 0) {
              // Stagger 2nd+ helper slightly so ONNX compilation doesn't spike RAM/CPU.
              await new Promise((r) => setTimeout(r, 1200 * hIdx));
            }
            if (signal?.aborted || fatalSynthErr || nextBatchCursor >= batches.length) return;
            await helper.load(undefined, voice);
            if (signal?.aborted || fatalSynthErr || nextBatchCursor >= batches.length) return;
            await runWorkerSlot(helper, slotIdx);
          } catch {
            // If a helper fails to initialize, primary finishes the export cleanly.
          }
        })(),
      );
    }

    await Promise.all(slotPromises);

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
