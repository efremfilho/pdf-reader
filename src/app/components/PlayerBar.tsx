import { useEffect, useState } from 'react';
import { KOKORO_EN_VOICES, KOKORO_PT_VOICES } from '../../core/tts/kokoro-engine.ts';
import { SUPERTONIC_VOICES } from '../../core/tts/supertonic-engine.ts';
import type { SkipOptions, VisualReadMode } from '../../core/tts/types.ts';
import type { PlayerSnapshot } from '../audio-controller.ts';
import type { UiMessages } from '../i18n.ts';

const SPEED_PRESETS = [0.8, 1.0, 1.2, 1.5, 2.0, 2.5, 3.0] as const;

interface PlayerBarProps {
  state: PlayerSnapshot;
  voice: string;
  speechLang: 'pt' | 'en';
  skipOptions: SkipOptions;
  showBackToReading: boolean;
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
              <span>{messages.speedLabel}: {state.speed.toFixed(1)}×</span>
              <input
                type="range"
                min={0.5}
                max={4.0}
                step={0.1}
                value={state.speed}
                data-testid="speed-slider"
                onChange={(e) => onSpeedChange(Number(e.target.value))}
              />
            </label>
          </div>
        )}

        {openPopover === 'skip' && (
          <div className="player-popover" data-testid="skip-popover" role="dialog" aria-label={messages.skipContentLabel}>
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

        {(state.status === 'loading-model' || state.status === 'buffering') && (
          <div className="player-status-line" data-testid="player-busy-status" role="status">
            <span>
              {state.modelProgressText ||
                (state.status === 'loading-model' ? messages.loadingVoice : messages.synthesizing)}
            </span>
            {state.modelDownloadPercent !== null && (
              <progress max={100} value={state.modelDownloadPercent} className="progress-bar" />
            )}
          </div>
        )}

        <div className="player-progress-row">
          <span className="time-label" data-testid="time-elapsed">
            {formatClock(state.elapsedSec)}
          </span>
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
              ⏮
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
              ⏭
            </button>
            <span className="sentence-count" data-testid="sentence-counter">
              {state.totalSentences > 0
                ? messages.sentenceCounter(state.currentIndex + 1, state.totalSentences)
                : '0 / 0'}
            </span>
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
                  <optgroup label={messages.voiceGroupKokoroPt}>
                    {KOKORO_PT_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={messages.voiceGroupSupertonicPt}>
                    {SUPERTONIC_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
                      </option>
                    ))}
                  </optgroup>
                </>
              ) : (
                <>
                  <optgroup label={messages.voiceGroupSupertonic}>
                    {SUPERTONIC_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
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
