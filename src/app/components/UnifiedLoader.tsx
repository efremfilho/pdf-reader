import type { UiMessages } from '../i18n.ts';

export interface UnifiedLoaderProps {
  documentName: string;
  scanDone: boolean;
  scanDetail: string;
  voiceDone: boolean;
  voiceSkipped: boolean;
  voiceDetail: string;
  overallPercent: number | null;
  messages: UiMessages;
  onCancel: () => void;
}

export function UnifiedLoader({
  documentName,
  scanDone,
  scanDetail,
  voiceDone,
  voiceSkipped,
  voiceDetail,
  overallPercent,
  messages,
  onCancel,
}: UnifiedLoaderProps) {
  return (
    <section
      className="unified-loader-stage"
      data-testid="unified-loader"
      role="status"
      aria-live="polite"
    >
      <div className="unified-loader-card card">
        {/* Animated Scan-to-Audio SVG iconography */}
        <div className="scan-audio-graphic" aria-hidden="true">
          <svg
            viewBox="0 0 220 112"
            className="scan-audio-svg"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            {/* Left: stylized PDF page with animated scanner laser beam */}
            <g className="loader-page-group">
              <rect
                x="14"
                y="12"
                width="68"
                height="88"
                rx="10"
                className="loader-page-bg"
                strokeWidth="2"
              />
              {/* Folded corner accent */}
              <path
                d="M64 12v14a4 4 0 0 0 4 4h14"
                className="loader-page-fold"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Document lines that light up as the scanner passes */}
              <rect x="24" y="28" width="28" height="5" rx="2.5" className="loader-line loader-line-1" />
              <rect x="24" y="41" width="48" height="4.5" rx="2.25" className="loader-line loader-line-2" />
              <rect x="24" y="53" width="44" height="4.5" rx="2.25" className="loader-line loader-line-3" />
              <rect x="24" y="65" width="48" height="4.5" rx="2.25" className="loader-line loader-line-4" />
              <rect x="24" y="77" width="34" height="4.5" rx="2.25" className="loader-line loader-line-5" />
              {/* Sweeping scanner glow + beam */}
              <g className="loader-scan-beam">
                <rect x="16" y="20" width="64" height="14" rx="4" className="loader-beam-glow" />
                <line
                  x1="15"
                  y1="27"
                  x2="81"
                  y2="27"
                  className="loader-beam-line"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </g>
            </g>

            {/* Center: pulsing dots flowing from scanned page to audio waves */}
            <g className="loader-flow-group">
              <circle cx="96" cy="56" r="3.5" className="loader-flow-dot loader-flow-dot-1" />
              <circle cx="110" cy="56" r="4" className="loader-flow-dot loader-flow-dot-2" />
              <circle cx="124" cy="56" r="3.5" className="loader-flow-dot loader-flow-dot-3" />
            </g>

            {/* Right: neural soundwave badge transforming text into speech */}
            <g className="loader-audio-group">
              <circle cx="170" cy="56" r="36" className="loader-audio-halo" />
              <circle cx="170" cy="56" r="28" className="loader-audio-disc" strokeWidth="2" />
              <rect x="151" y="49" width="4.5" height="14" rx="2.25" className="loader-wave loader-wave-1" />
              <rect x="159.5" y="42" width="4.5" height="28" rx="2.25" className="loader-wave loader-wave-2" />
              <rect x="168" y="36" width="4.5" height="40" rx="2.25" className="loader-wave loader-wave-3" />
              <rect x="176.5" y="42" width="4.5" height="28" rx="2.25" className="loader-wave loader-wave-4" />
              <rect x="185" y="49" width="4.5" height="14" rx="2.25" className="loader-wave loader-wave-5" />
            </g>
          </svg>
        </div>

        <div className="unified-loader-header">
          <h2 className="unified-loader-title">{messages.loaderTitle}</h2>
          <p className="unified-loader-filename" title={documentName}>
            {documentName}
          </p>
          <p className="unified-loader-subtitle">{messages.loaderSubtitle}</p>
        </div>

        {/* Single unified progress bar */}
        <div className="unified-loader-progress-block">
          <div
            className="progress-track progress-track-lg"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={overallPercent ?? undefined}
          >
            {overallPercent !== null && overallPercent > 0 ? (
              <div className="progress-fill" style={{ width: `${overallPercent}%` }} />
            ) : (
              <div className="progress-fill-indeterminate" />
            )}
          </div>
          {overallPercent !== null && overallPercent > 0 && (
            <span className="unified-loader-pct" data-testid="unified-loader-pct">
              {overallPercent}%
            </span>
          )}
        </div>

        {/* Joint stage checklist: Page Scan + Neural Voice */}
        <div className="unified-loader-steps">
          <div className={`loader-step-chip ${scanDone ? 'loader-step-done' : 'loader-step-active'}`}>
            <span className="loader-step-icon" aria-hidden="true">
              {scanDone ? (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                  <path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                  <rect x="3" y="2" width="10" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M5.5 6h5M5.5 9h3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              )}
            </span>
            <div className="loader-step-text">
              <strong>{messages.loaderStepScan}</strong>
              <span>{scanDone ? messages.loaderStepDone : scanDetail}</span>
            </div>
          </div>

          <div
            className={`loader-step-chip ${
              voiceDone || voiceSkipped ? 'loader-step-done' : 'loader-step-active'
            }`}
          >
            <span className="loader-step-icon" aria-hidden="true">
              {voiceDone || voiceSkipped ? (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                  <path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                  <path d="M3 9V7M6 11V5M9 12.5v-9M12 10.5v-5M14.5 9V7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              )}
            </span>
            <div className="loader-step-text">
              <strong>{messages.loaderStepVoice}</strong>
              <span>
                {voiceSkipped
                  ? messages.loaderStepSkipped
                  : voiceDone
                    ? messages.loaderStepDone
                    : voiceDetail}
              </span>
            </div>
          </div>
        </div>

        <div className="unified-loader-actions">
          <button
            type="button"
            className="btn-ghost"
            data-testid="cancel-loading"
            onClick={onCancel}
          >
            {messages.loaderCancel}
          </button>
        </div>
      </div>
    </section>
  );
}
