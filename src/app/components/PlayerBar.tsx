import { useEffect, useState } from 'react';
import { KOKORO_EN_VOICES, KOKORO_PT_VOICES } from '../../core/tts/kokoro-engine.ts';
import { RAPIDO_PT_VOICES } from '../../core/tts/rapido-engine.ts';
import { SUPERTONIC_VOICES } from '../../core/tts/supertonic-engine.ts';
import type { SkipOptions, VisualReadMode } from '../../core/tts/types.ts';
import type { PlayerSnapshot } from '../audio-controller.ts';
import type { AboutSectionId, UiMessages } from '../i18n.ts';
import { InfoTooltip } from './InfoTooltip.tsx';

const SPEED_PRESETS = [0.8, 1.0, 1.2, 1.5, 2.0, 2.5, 3.0] as const;

interface PlayerBarProps {
  state: PlayerSnapshot;
  voice: string;
  speechLang: 'pt' | 'en';
  skipOptions: SkipOptions;
  showBackToReading: boolean;
  suppressBusyStatus?: boolean;
  messages: UiMessages;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekIndex: (index: number) => void;
  onSpeedChange: (speed: number) => void;
  onVoiceChange: (voice: string) => void;
  onSpeechLangChange: (lang: 'pt' | 'en') => void;
  onSkipOptionsChange: (next: SkipOptions) => void;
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
  voice,
  speechLang,
  skipOptions,
  showBackToReading,
  suppressBusyStatus = false,
  messages,
  onTogglePlay,
  onPrev,
  onNext,
  onSeekIndex,
  onSpeedChange,
  onVoiceChange,
  onSpeechLangChange,
  onSkipOptionsChange,
  onBackToReading,
  onOpenAbout,
}: PlayerBarProps) {
  const [openPopover, setOpenPopover] = useState<'speed' | 'skip' | null>(null);

  useEffect(() => {
    if (!openPopover) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
          <div className="player-popover" data-testid="speed-popover" role="dialog" aria-label={messages.speedLabel}>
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
          <div className="player-popover" data-testid="skip-popover" role="dialog" aria-label={messages.skipContentLabel}>
            <div className="popover-header">
              <span>{messages.skipContentLabel}</span>
              <InfoTooltip
                topic={messages.skipContentLabel}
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
                : messages.synthesizing}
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
              aria-label={isPlaying ? messages.pause : messages.play}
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

          <div className="player-right">
            <button
              type="button"
              className={`btn-secondary compact-btn ${openPopover === 'speed' ? 'btn-active' : ''}`}
              aria-expanded={openPopover === 'speed'}
              data-testid="player-speed-btn"
              onClick={() => setOpenPopover((p) => (p === 'speed' ? null : 'speed'))}
            >
              {state.speed.toFixed(1)}×
            </button>

            <select
              className="compact-select"
              aria-label={messages.speechLangLabel}
              value={speechLang}
              data-testid="speech-lang-select"
              onChange={(e) => onSpeechLangChange(e.target.value as 'pt' | 'en')}
            >
              <option value="pt">PT</option>
              <option value="en">EN</option>
            </select>

            <select
              className="compact-select"
              aria-label={messages.voiceLabel}
              value={voice}
              data-testid="voice-select"
              onChange={(e) => onVoiceChange(e.target.value)}
            >
              {speechLang === 'pt' ? (
                <>
                  <optgroup label={messages.voiceGroupSupertonicPt}>
                    {SUPERTONIC_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={messages.voiceGroupKokoroPt}>
                    {KOKORO_PT_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={messages.voiceGroupRapidoPt}>
                    {RAPIDO_PT_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                </>
              ) : (
                <>
                  <optgroup label={messages.voiceGroupSupertonic}>
                    {SUPERTONIC_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={messages.voiceGroupKokoro}>
                    {KOKORO_EN_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
            </select>

            <InfoTooltip
              topic={messages.voiceLabel}
              text={messages.tooltipVoice}
              sectionId="about-voices"
              messages={messages}
              onOpenAbout={(sec) => {
                setOpenPopover(null);
                onOpenAbout(sec);
              }}
              testId="tooltip-player-voice"
            />

            <button
              type="button"
              className={`btn-secondary compact-btn ${openPopover === 'skip' ? 'btn-active' : ''}`}
              aria-expanded={openPopover === 'skip'}
              data-testid="player-skip-btn"
              onClick={() => setOpenPopover((p) => (p === 'skip' ? null : 'skip'))}
            >
              {messages.skipContentLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
