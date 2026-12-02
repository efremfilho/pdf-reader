import { describe, expect, it } from 'vitest';
import {
  AdaptiveBufferAdvisor,
  DownloadSpeedTracker,
  formatDurationHuman,
} from '../../src/core/tts/adaptive-buffer.ts';
import { SynthesisQueue } from '../../src/core/tts/synthesis-queue.ts';
import type { ReadingQueueItem, TtsEngine } from '../../src/core/tts/types.ts';

describe('AdaptiveBufferAdvisor & DownloadSpeedTracker', () => {
  it('computes snappy buffers when local synthesis outpaces playback speed', () => {
    const advisor = new AdaptiveBufferAdvisor();
    // 2 workers each taking 8s for 8s audio -> singleWorkerRtf=1.0, effectiveRtf=0.50 (2x real-time)
    advisor.recordSample(8000, 8.0, 2);
    advisor.recordSample(7600, 8.0, 2);

    const plan = advisor.computePlan({ playbackSpeed: 1.0, remainingAudioSec: 300 });
    expect(plan.hasMeasurements).toBe(true);
    expect(plan.effectiveRtf).toBeCloseTo(0.4875, 2);
    expect(plan.loadRatio).toBeLessThan(0.55);
    expect(plan.rebufferTargetSec).toBe(10);
    expect(plan.prebufferTargetSec).toBe(14);
  });

  it('scales rebuffer cushion up when user increases speed past device generation rate', () => {
    const advisor = new AdaptiveBufferAdvisor();
    // Single worker on slower CPU: effectiveRtf = 0.80 (1.25x real-time)
    advisor.recordSample(6400, 8.0, 1);
    advisor.recordSample(6400, 8.0, 1);

    const at1x = advisor.computePlan({ playbackSpeed: 1.0, remainingAudioSec: 300 });
    const at25x = advisor.computePlan({ playbackSpeed: 2.5, remainingAudioSec: 300 });

    expect(at1x.loadRatio).toBeCloseTo(0.8, 2);
    expect(at25x.loadRatio).toBeCloseTo(2.0, 2);
    // At 2.5x speed, loadRatio=2.0 -> demands a deeper cushion while staying wall-time bounded (<= 30s)
    expect(at25x.rebufferTargetSec).toBeGreaterThan(at1x.rebufferTargetSec);
    expect(at25x.rebufferTargetSec).toBeLessThanOrEqual(30);
    expect(at25x.lookaheadSec).toBeGreaterThan(at1x.lookaheadSec);
  });

  it('caps buffer targets cleanly to remaining document duration on short PDFs', () => {
    const advisor = new AdaptiveBufferAdvisor();
    advisor.recordSample(9000, 6.0, 1); // effectiveRtf = 1.5

    const shortPlan = advisor.computePlan({ playbackSpeed: 2.0, remainingAudioSec: 7.5 });
    expect(shortPlan.rebufferTargetSec).toBe(7.5);
    expect(shortPlan.prebufferTargetSec).toBe(7.5);
  });

  it('estimates realistic multi-worker export wall time and tracks download MB/s + ETA', () => {
    const advisor = new AdaptiveBufferAdvisor();
    advisor.recordSample(9000, 9.0, 2); // singleWorkerRtf = 1.0

    const est1w = advisor.estimateExportWallSec(180, 1);
    const est3w = advisor.estimateExportWallSec(180, 3);
    expect(est3w).toBeLessThan(est1w * 0.45);

    const tracker = new DownloadSpeedTracker();
    const total = 100 * 1_048_576; // 100 MB
    expect(tracker.update(5 * 1_048_576, total, 1000).mbPerSec).toBeNull();
    // 1 second later, 15 MB downloaded -> 10 MB/s, 85 MB remaining -> ~9s ETA
    const snap = tracker.update(15 * 1_048_576, total, 2000);
    expect(snap.percent).toBe(15);
    expect(snap.mbPerSec).toBeCloseTo(10.0, 1);
    expect(snap.etaSec).toBeGreaterThanOrEqual(8);
    expect(snap.etaSec).toBeLessThanOrEqual(10);

    expect(formatDurationHuman(28)).toBe('28s');
    expect(formatDurationHuman(195)).toBe('3 min 15s');
    expect(formatDurationHuman(4320)).toBe('1h 12min');
  });

  it('accumulates adaptive rebuffer cushion via SynthesisQueue.waitForBufferCushion and reports metrics', async () => {
    const metrics: Array<{ synthMs: number; durationSec: number; concurrency: number }> = [];
    const sampleRate = 8000;
    const mockEngine: TtsEngine = {
      id: 'mock',
      async load() {},
      voices: () => [],
      getConcurrency: () => 2,
      async synthesize() {
        await new Promise((r) => setTimeout(r, 8));
        return {
          pcm: new Float32Array(sampleRate * 5).fill(0.1),
          sampleRate,
          durationSec: 5.0,
          synthMs: 4000,
          rtf: 0.8,
        };
      },
      dispose() {},
    };

    const items: ReadingQueueItem[] = Array.from({ length: 6 }, (_, i) => ({
      queueIndex: i,
      blockId: `b${i}`,
      blockType: 'paragraph',
      pageIndex: 0,
      sentenceId: `s${i}`,
      displayText: `Frase ${i}.`,
      spokenText: `Frase ${i}.`,
      displayWords: [],
      estimatedDurationSec: 5,
    }));

    const sq = new SynthesisQueue(mockEngine, {
      onSynthMetric: (synthMs, durationSec, concurrency) => {
        metrics.push({ synthMs, durationSec, concurrency });
      },
    });
    sq.setQueue(items, 'pt', 'rapido:0');

    const progressSteps: number[] = [];
    const firstClip = await sq.waitForBufferCushion(1, 14, 5, (ready) => {
      progressSteps.push(ready);
    });

    expect(firstClip.sentenceId).toBe('s1');
    // 3 clips x 5s = 15s >= 14s cushion target!
    expect(sq.getBufferedAheadStats(1, true).durationSec).toBeGreaterThanOrEqual(14);
    expect(progressSteps[progressSteps.length - 1]).toBeGreaterThanOrEqual(14);
    expect(metrics.length).toBeGreaterThanOrEqual(3);
    expect(metrics[0]!.concurrency).toBe(2);
    sq.clearAll();
  });
});
