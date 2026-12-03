/**
 * Adaptive synthesis buffer planner & network download speed/ETA estimator.
 *
 * Keeps playback fluid (preventing repetitive "play 3s -> stall 10s" loops) by
 * measuring real local TTS synthesis speed (`RTF = synthSec / audioSec`) against
 * the active `playbackSpeed` (`0.5x..4.0x`) and computing exact cushion targets
 * before resuming playback after an underrun.
 */

export interface AdaptiveBufferPlan {
  /** Wall-clock seconds needed per 1s of 1x audio across all active workers. */
  effectiveRtf: number;
  /** Real-time multiplier (`1 / effectiveRtf`, e.g. `1.6` = 1.6x faster than real-time). */
  generationSpeedX: number;
  /** Consumption-to-production ratio (`effectiveRtf * playbackSpeed`; `< 1` = buffer grows). */
  loadRatio: number;
  /** Target lookahead runway (in 1x audio seconds) maintained while playing. */
  lookaheadSec: number;
  /** Target upfront prebuffer duration (in 1x audio seconds) before opening a doc. */
  prebufferTargetSec: number;
  /** Minimum 1x audio cushion to accumulate before resuming after a mid-playback underrun. */
  rebufferTargetSec: number;
  /** Upper clip count bound for a rebuffer cycle so short sentences never over-wait. */
  rebufferMaxClips: number;
  /** Whether real synthesis samples have been measured yet. */
  hasMeasurements: boolean;
}

interface SynthSample {
  singleWorkerRtf: number;
  effectiveRtf: number;
}

const MAX_SAMPLES = 8;
const MIN_CONTINUOUS_WALL_SEC = 14;
const MAX_REBUFFER_WALL_SEC = 12;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export class AdaptiveBufferAdvisor {
  private samples: SynthSample[] = [];

  recordSample(synthMs: number, audioDurationSec: number, concurrency = 1): void {
    if (!Number.isFinite(synthMs) || !Number.isFinite(audioDurationSec)) return;
    if (synthMs <= 0 || audioDurationSec < 0.25) return;
    const singleWorkerRtf = clamp(synthMs / 1000 / audioDurationSec, 0.03, 8.0);
    const effectiveRtf = clamp(singleWorkerRtf / Math.max(1, concurrency), 0.02, 8.0);
    this.samples.push({ singleWorkerRtf, effectiveRtf });
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }
  }

  reset(): void {
    this.samples = [];
  }

  hasMeasurements(): boolean {
    return this.samples.length > 0;
  }

  getSingleWorkerRtf(fallback = 0.9): number {
    if (this.samples.length === 0) return fallback;
    return median(this.samples.map((s) => s.singleWorkerRtf));
  }

  getEffectiveRtf(fallback = 0.65): number {
    if (this.samples.length === 0) return fallback;
    return median(this.samples.map((s) => s.effectiveRtf));
  }

  /**
   * Computes dynamic lookahead, upfront prebuffer, and underrun rebuffer targets
   * from measured local synthesis throughput and active `playbackSpeed`.
   */
  computePlan(opts: {
    playbackSpeed: number;
    remainingAudioSec: number;
    fallbackRtf?: number;
  }): AdaptiveBufferPlan {
    const speed = clamp(opts.playbackSpeed || 1.0, 0.5, 4.0);
    const remaining = Math.max(0, opts.remainingAudioSec);
    const effectiveRtf = this.getEffectiveRtf(opts.fallbackRtf ?? 0.35);
    const generationSpeedX = effectiveRtf > 0 ? 1 / effectiveRtf : 4.0;
    const loadRatio = effectiveRtf * speed;

    const lookaheadSec = clamp(Math.round(90 * Math.max(1, speed * 0.85)), 90, 180);

    let prebufferRaw: number;
    let rebufferRaw: number;

    if (loadRatio <= 0.75) {
      // Synthesis comfortably outpaces playback -> snappy startup & minimal cushion.
      prebufferRaw = this.hasMeasurements() ? Math.ceil(4 * speed) : 14;
      rebufferRaw = this.hasMeasurements() ? Math.ceil(3 * speed) : 10;
    } else if (loadRatio <= 1.0) {
      // Near real-time -> build healthy margin so small variations never cause stalls.
      prebufferRaw = 18;
      rebufferRaw = 14;
    } else {
      // Consumption exceeds synthesis (e.g. 3.0x–4.0x speed or slower CPU):
      // accumulate enough 1x audio to sustain smooth playback, while capping wall-clock
      // wait to <= ~12s so rebuffering never feels like a freeze!
      const netDrainPerWallSec = Math.max(0.15, speed - generationSpeedX);
      const needed1x = Math.ceil(MIN_CONTINUOUS_WALL_SEC * netDrainPerWallSec + 6);
      const maxByWallWait = Math.max(18, Math.round(MAX_REBUFFER_WALL_SEC * generationSpeedX));
      prebufferRaw = clamp(needed1x, 18, Math.min(30, maxByWallWait));
      rebufferRaw = clamp(needed1x, 16, Math.min(30, maxByWallWait));
    }

    const prebufferTargetSec = remaining > 0 ? Math.min(prebufferRaw, remaining) : 0;
    const rebufferTargetSec = remaining > 0 ? Math.min(rebufferRaw, remaining) : 0;
    const rebufferMaxClips = clamp(Math.ceil(rebufferTargetSec / 4.2), 2, 5);

    return {
      effectiveRtf,
      generationSpeedX,
      loadRatio,
      lookaheadSec,
      prebufferTargetSec,
      rebufferTargetSec,
      rebufferMaxClips,
      hasMeasurements: this.samples.length > 0,
    };
  }

  /**
   * Estimates total wall-clock seconds to export `totalAudio1xSec` of speech
   * across `exportWorkers` parallel local synthesis workers.
   */
  estimateExportWallSec(
    totalAudio1xSec: number,
    exportWorkers: number,
    fallbackSingleRtf = 0.95,
  ): number {
    if (totalAudio1xSec <= 0) return 0;
    const singleRtf = this.getSingleWorkerRtf(fallbackSingleRtf);
    // Parallel efficiency factor (~0.88 per extra worker) + ~6% MP3 encoding overhead.
    const effWorkers = 1 + Math.max(0, exportWorkers - 1) * 0.85;
    return Math.max(1, Math.round((totalAudio1xSec * singleRtf * 1.06) / effWorkers));
  }
}

export interface DownloadSpeedSnapshot {
  percent: number;
  mbPerSec: number | null;
  etaSec: number | null;
}

/**
 * Tracks smoothed network transfer rate (MB/s) and ETA during one-time AI model downloads.
 */
export class DownloadSpeedTracker {
  private startTs = 0;
  private lastTs = 0;
  private lastBytes = 0;
  private smoothedBytesPerSec: number | null = null;

  reset(): void {
    this.startTs = 0;
    this.lastTs = 0;
    this.lastBytes = 0;
    this.smoothedBytesPerSec = null;
  }

  update(loadedBytes: number, totalBytes: number, nowMs = performance.now()): DownloadSpeedSnapshot {
    const percent =
      totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((loadedBytes / totalBytes) * 100))) : 0;

    if (loadedBytes <= 0 || totalBytes <= 0) {
      return { percent, mbPerSec: null, etaSec: null };
    }

    if (this.startTs === 0 || loadedBytes < this.lastBytes) {
      this.startTs = nowMs;
      this.lastTs = nowMs;
      this.lastBytes = loadedBytes;
      this.smoothedBytesPerSec = null;
      return { percent, mbPerSec: null, etaSec: null };
    }

    const totalElapsedSec = (nowMs - this.startTs) / 1000;
    const dtSec = (nowMs - this.lastTs) / 1000;
    const dBytes = loadedBytes - this.lastBytes;

    if (dtSec >= 0.25 && dBytes > 0) {
      const instantBps = dBytes / dtSec;
      this.smoothedBytesPerSec =
        this.smoothedBytesPerSec === null
          ? instantBps
          : this.smoothedBytesPerSec * 0.65 + instantBps * 0.35;
      this.lastTs = nowMs;
      this.lastBytes = loadedBytes;
    }

    if (totalElapsedSec < 0.45 || !this.smoothedBytesPerSec || this.smoothedBytesPerSec <= 0) {
      return { percent, mbPerSec: null, etaSec: null };
    }

    const mbPerSec = this.smoothedBytesPerSec / 1_048_576;
    const remainingBytes = Math.max(0, totalBytes - loadedBytes);
    const etaSec = remainingBytes > 0 ? Math.max(1, Math.round(remainingBytes / this.smoothedBytesPerSec)) : 0;

    return {
      percent,
      mbPerSec: Number(mbPerSec.toFixed(1)),
      etaSec,
    };
  }
}

/**
 * Formats durations cleanly for banners, export ETAs, and drawer estimates
 * (e.g. `28s`, `4 min 15s`, `1h 12min`).
 */
export function formatDurationHuman(seconds: number): string {
  const safe = Math.max(1, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const totalMin = Math.floor(safe / 60);
  const remSec = safe % 60;
  if (totalMin < 10) {
    return remSec >= 5 ? `${totalMin} min ${remSec}s` : `${totalMin} min`;
  }
  if (totalMin < 60) {
    return `${Math.round(safe / 60)} min`;
  }
  const hrs = Math.floor(totalMin / 60);
  const mins = Math.round((safe - hrs * 3600) / 60);
  return mins > 0 ? `${hrs}h ${mins}min` : `${hrs}h`;
}
