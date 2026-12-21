import { useEffect, useRef, useState } from 'react';
import type { SkipOptions, VisualReadMode } from '../../core/tts/types.ts';
import type { VisualSummarizerId } from '../../core/visual/types.ts';
import type { PlayerSnapshot } from '../audio-controller.ts';
import type { AboutSectionId, UiMessages } from '../i18n.ts';
import { InfoTooltip } from './InfoTooltip.tsx';

const SPEED_PRESETS = [0.8, 1.0, 1.2, 1.5, 2.0, 2.5, 3.0] as const;

interface PlayerBarProps {
  state: PlayerSnapshot;
  skipOptions: SkipOptions;
  activeSummarizerId: VisualSummarizerId;
  vlmOptIn: boolean;
  showBackToReading: boolean;
  suppressBusyStatus?: boolean;
  messages: UiMessages;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekIndex: (index: number) => void;
  onSpeedChange: (speed: number) => void;
  onSkipOptionsChange: (next: SkipOptions) => void;
  onEnableVisualAi: () => void;
  onBackToReading: () => void;
  onOpenAbout: (section: AboutSectionId) => void;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function PlayerBar({
  state,
  skipOptions,
  activeSummarizerId,
  vlmOptIn,
  showBackToReading,
  suppressBusyStatus = false,
  messages,
  onTogglePlay,
  onPrev,
  onNext,
  onSeekIndex,
  onSpeedChange,
  onSkipOptionsChange,
  onEnableVisualAi,
  onBackToReading,
  onOpenAbout,
}: PlayerBarProps) {
  const [openPopover, setOpenPopover] = useState<'speed' | 'skip' | null>(null);

  const popover = useRef<HTMLDivElement>(null);
  const triggers = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openPopover) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !popover.current?.contains(target) && !triggers.current?.contains(target)) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover]);

  const isBusy = state.status === 'loading-model' || state.status === 'buffering';
  const isPlaying = state.status === 'playing';
  const disabled = state.totalSentences === 0;
  const playPct =
    state.totalSentences > 1
      ? Math.min(100, (state.currentIndex / (state.totalSentences - 1)) * 100)
      : 0;
  const bufferedPct =
    state.totalSentences > 0
      ? Math.min(
          100,
          ((state.currentIndex + (isPlaying ? 1 : 0) + state.bufferedCount) /
            state.totalSentences) *
            100,
        )
      : 0;

  return (
    <div
      className="player-dock"
      data-testid="player-bar"
      data-timing-source={state.activeTimingSource ?? ''}
    >
      {showBackToReading && (
        <button
          type="button"
          className="back-to-reading-btn"
          data-testid="back-to-reading"
          onClick={onBackToReading}
        >
          ↑ {messages.backToReading}
        </button>
      )}

      <div className="player-card">
        {openPopover === 'speed' && (
          <div ref={popover} className="player-popover" data-testid="speed-popover" role="dialog" aria-label={messages.speedLabel}>
            <div className="popover-header">
              <span>
                {messages.speedLabel}: {state.speed.toFixed(1)}×
              </span>
              <InfoTooltip
                topic={messages.speedLabel}
                text={messages.tooltipSpeed}
                sectionId="about-playback"
                messages={messages}
                onOpenAbout={(sec) => {
                  setOpenPopover(null);
                  onOpenAbout(sec);
                }}
                testId="tooltip-player-speed"
              />
            </div>
            <div className="speed-presets">
              {SPEED_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={Math.abs(state.speed - preset) < 0.05 ? 'preset-active' : 'btn-secondary'}
                  data-testid={`speed-preset-${preset}`}
                  onClick={() => onSpeedChange(preset)}
                >
                  {preset}×
                </button>
              ))}
            </div>
            <label className="speed-slider-row">
              <input
                type="range"
                min={0.5}
                max={4.0}
                step={0.1}
                value={state.speed}
                aria-label={messages.speedLabel}
                data-testid="speed-slider"
                onChange={(e) => onSpeedChange(Number(e.target.value))}
              />
            </label>
          </div>
        )}

        {openPopover === 'skip' && (
          <div
            ref={popover}
            className="player-popover"
            data-testid="skip-popover"
            role="dialog"
            aria-label={messages.readingSettingsTitle}
          >
            <div className="popover-header">
              <span>{messages.readingSettingsTitle}</span>
              <InfoTooltip
                topic={messages.readingSettingsTitle}
                text={messages.tooltipSkip}
                sectionId="about-playback"
                messages={messages}
                onOpenAbout={(sec) => {
                  setOpenPopover(null);
                  onOpenAbout(sec);
                }}
                testId="tooltip-player-skip"
              />
            </div>
            <div className="skip-grid">
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={skipOptions.skipFootnotes}
                  data-testid="skip-footnotes"
                  onChange={(e) =>
                    onSkipOptionsChange({ ...skipOptions, skipFootnotes: e.target.checked })
                  }
                />
                {messages.skipFootnotes}
              </label>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={skipOptions.skipCitations}
                  data-testid="skip-citations"
                  onChange={(e) =>
                    onSkipOptionsChange({ ...skipOptions, skipCitations: e.target.checked })
                  }
                />
                {messages.skipCitations}
              </label>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={skipOptions.skipUrls}
                  data-testid="skip-urls"
                  onChange={(e) =>
                    onSkipOptionsChange({ ...skipOptions, skipUrls: e.target.checked })
                  }
                />
                {messages.skipUrls}
              </label>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={skipOptions.skipFormulas}
                  data-testid="skip-formulas"
                  onChange={(e) =>
                    onSkipOptionsChange({ ...skipOptions, skipFormulas: e.target.checked })
                  }
                />
                {messages.skipFormulas}
              </label>
              {(['skipParentheses', 'skipBrackets', 'skipBraces'] as const).map(key => (
                <label className="checkbox-inline" key={key}>
                  <input
                    type="checkbox"
                    checked={skipOptions[key]}
                    data-testid={key}
                    onChange={event => onSkipOptionsChange({ ...skipOptions, [key]: event.target.checked })}
                  />
                  {messages[key]}
                </label>
              ))}
              <label className="skip-select-row">
                <span>{messages.visualsModeLabel}</span>
                <select
                  value={skipOptions.visualsMode}
                  data-testid="skip-visuals-mode"
                  onChange={(e) =>
                    onSkipOptionsChange({
                      ...skipOptions,
                      visualsMode: e.target.value as VisualReadMode,
                    })
                  }
                >
                  <option value="summary">{messages.visualsSummary}</option>
                  <option value="caption">{messages.visualsCaption}</option>
                  <option value="skip">{messages.visualsSkip}</option>
                </select>
              </label>
              {skipOptions.visualsMode === 'summary' &&
                activeSummarizerId === 'caption-only' &&
                !vlmOptIn && (
                  <div className="popover-visual-hint" data-testid="popover-visual-hint">
                    <span className="muted-small">{messages.visualSummaryNeedsModel}</span>
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      data-testid="popover-enable-vlm"
                      onClick={() => {
                        onEnableVisualAi();
                        setOpenPopover(null);
                      }}
                    >
                      {messages.visualEnableAiInline}
                    </button>
                  </div>
                )}
            </div>
          </div>
        )}

        {state.error && (
          <div className="player-status-line player-error" data-testid="player-error" role="alert">
            {state.error}
          </div>
        )}

        {state.status === 'buffering' && !suppressBusyStatus && (
          <div className="player-status-line" data-testid="player-busy-status" role="status">
            <span>
              {state.rebufferTargetSec > 0
                ? messages.rebufferingCushion(
                    state.rebufferReadySec,
                    state.rebufferTargetSec,
                    state.speed,
                    state.effectiveGenSpeedX,
                  )
                : state.waitingForPage ? messages.waitingForPage : messages.synthesizing}
            </span>
            {(() => {
              const rebufferPct =
                state.rebufferTargetSec > 0 && state.rebufferReadySec > 0
                  ? Math.min(99, Math.round((state.rebufferReadySec / state.rebufferTargetSec) * 100))
                  : null;
              return (
                <div
                  className="progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={rebufferPct ?? undefined}
                >
                  {rebufferPct !== null ? (
                    <div className="progress-fill" style={{ width: `${rebufferPct}%` }} />
                  ) : (
                    <div className="progress-fill-indeterminate" />
                  )}
                </div>
              );
            })()}
          </div>
        )}

        <div className="player-progress-row">
          <span className="time-label" data-testid="time-elapsed">
            {formatClock(state.elapsedSec)}
          </span>
          <div className="scrubber-wrap">
            <div className="scrubber-buffer-track" aria-hidden="true">
              <div
                className="scrubber-buffer-fill"
                style={{ width: `${Math.max(playPct, bufferedPct)}%` }}
              />
            </div>
            <input
              type="range"
              className="player-scrubber"
              aria-label={messages.readingProgressAria}
              min={0}
              max={Math.max(0, state.totalSentences - 1)}
              value={Math.min(state.currentIndex, Math.max(0, state.totalSentences - 1))}
              disabled={disabled}
              data-testid="player-scrubber"
              onChange={(e) => onSeekIndex(Number(e.target.value))}
            />
          </div>
          <span className="time-label" data-testid="time-remaining">
            -{formatClock(state.remainingSec)}
          </span>
        </div>

        <div className="player-controls-row">
          <div className="player-transport">
            <button
              type="button"
              className="btn-ghost icon-btn"
              aria-label={messages.prevSentence}
              title={messages.prevSentence}
              disabled={disabled || state.currentIndex <= 0}
              data-testid="player-prev"
              onClick={onPrev}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <rect x="2" y="3" width="2" height="10" rx="1" />
                <path d="M13 3.4a.7.7 0 0 0-1.08-.58L5.3 7.42a.7.7 0 0 0 0 1.16l6.62 4.6A.7.7 0 0 0 13 12.6V3.4z" />
              </svg>
            </button>
            <button
              type="button"
              className="btn-primary play-btn"
              aria-label={isPlaying || isBusy ? messages.pause : messages.play}
              disabled={disabled}
              data-testid="player-play-pause"
              onClick={onTogglePlay}
            >
              {isBusy ? '…' : isPlaying ? '⏸' : '▶'}
            </button>
            <button
              type="button"
              className="btn-ghost icon-btn"
              aria-label={messages.nextSentence}
              title={messages.nextSentence}
              disabled={disabled || state.currentIndex >= state.totalSentences - 1}
              data-testid="player-next"
              onClick={onNext}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <rect x="12" y="3" width="2" height="10" rx="1" />
                <path d="M3 3.4a.7.7 0 0 1 1.08-.58l6.62 4.6a.7.7 0 0 1 0 1.16l-6.62 4.6A.7.7 0 0 1 3 12.6V3.4z" />
              </svg>
            </button>
            <span className="sentence-count" data-testid="sentence-counter">
              {state.totalSentences > 0
                ? messages.sentenceCounter(state.currentIndex + 1, state.totalSentences)
                : '0 / 0'}
            </span>
            {state.bufferedCount > 0 && (
              <span className="buffer-pill" data-testid="audio-buffer-pill">
                {messages.bufferedAheadBadge(state.bufferedCount, state.bufferedSec)}
              </span>
            )}
          </div>

          <div ref={triggers} className="player-right">
            <button
              type="button"
              className={`btn-secondary compact-btn ${openPopover === 'speed' ? 'btn-active' : ''}`}
              aria-expanded={openPopover === 'speed'}
              data-testid="player-speed-btn"
              onClick={() => setOpenPopover((p) => (p === 'speed' ? null : 'speed'))}
            >
              {state.speed.toFixed(1)}×
            </button>

            <button
              type="button"
              className={`btn-secondary compact-btn player-settings-btn ${openPopover === 'skip' ? 'btn-active' : ''}`}
              aria-expanded={openPopover === 'skip'}
              data-testid="player-skip-btn"
              onClick={() => setOpenPopover((p) => (p === 'skip' ? null : 'skip'))}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle cx="5.5" cy="4.5" r="1.4" fill="var(--surface)" stroke="currentColor" strokeWidth="1.4" />
                <circle cx="10.5" cy="8" r="1.4" fill="var(--surface)" stroke="currentColor" strokeWidth="1.4" />
                <circle cx="6.5" cy="11.5" r="1.4" fill="var(--surface)" stroke="currentColor" strokeWidth="1.4" />
              </svg>
              <span>{messages.skipContentLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
