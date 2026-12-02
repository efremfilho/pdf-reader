import { useEffect } from 'react';
import { formatDurationHuman } from '../../core/tts/adaptive-buffer.ts';
import { KOKORO_EN_VOICES, KOKORO_PT_VOICES } from '../../core/tts/kokoro-engine.ts';
import { RAPIDO_PT_VOICES } from '../../core/tts/rapido-engine.ts';
import { SUPERTONIC_VOICES } from '../../core/tts/supertonic-engine.ts';
import type { ExecutionBackend, LayoutAnalyzerMode } from '../../core/types.ts';
import type { VisualSummarizerId } from '../../core/visual/types.ts';
import type { AboutSectionId, UiLang, UiMessages } from '../i18n.ts';
import { InfoTooltip } from './InfoTooltip.tsx';

type ActiveView = 'reader' | 'layout' | 'about';

export type AudioExportScope = 'all' | 'page' | 'next-10' | 'from-current';
export type SpeechLangPreference = 'auto' | 'pt' | 'en';

export interface ExportScopeSummary {
  totalPages: number;
  currentPage: number;
  nextRangeEndPage: number;
  allSec: number;
  pageSec: number;
  nextRangeSec: number;
  fromCurrentSec: number;
  allGenSec: number;
  pageGenSec: number;
  nextRangeGenSec: number;
  fromCurrentGenSec: number;
}

function formatApproxDuration(sec: number): string {
  return `~${formatDurationHuman(sec)}`;
}

interface SidebarDrawerProps {
  open: boolean;
  onClose: () => void;
  hasDocument: boolean;
  isDocumentReady: boolean;
  isScannedDoc: boolean;
  isExportingAudio: boolean;
  hasReadingQueue: boolean;
  exportScope: AudioExportScope;
  exportSummary: ExportScopeSummary;
  view: ActiveView;
  copied: boolean;
  analyzerMode: LayoutAnalyzerMode;
  backend: ExecutionBackend;
  fontSizePx: number;
  voice: string;
  speechLang: 'pt' | 'en';
  speechLangMode: SpeechLangPreference;
  detectedDocLang: 'pt' | 'en';
  theme: 'light' | 'dark';
  uiLang: UiLang;
  activeSummarizerId: VisualSummarizerId;
  vlmOptIn: boolean;
  cacheLabel: string;
  messages: UiMessages;
  onSelectView: (view: 'reader' | 'layout') => void;
  onOpenAbout: (section?: AboutSectionId) => void;
  onCopyMarkdown: () => void;
  onDownloadMarkdown: () => void;
  onExportScopeChange: (scope: AudioExportScope) => void;
  onDownloadAudio: () => void;
  onCloseDocument: () => void;
  onAnalyzerChange: (mode: LayoutAnalyzerMode) => void;
  onBackendChange: (backend: ExecutionBackend) => void;
  onFontSizeChange: (size: number) => void;
  onVoiceChange: (voice: string) => void;
  onSpeechLangModeChange: (mode: SpeechLangPreference) => void;
  onThemeChange: (theme: 'light' | 'dark') => void;
  onUiLangChange: (lang: UiLang) => void;
  onToggleVlmOptIn: () => void;
  onClearModels: () => void;
}

export function SidebarDrawer({
  open,
  onClose,
  hasDocument,
  isDocumentReady,
  isScannedDoc,
  isExportingAudio,
  hasReadingQueue,
  exportScope,
  exportSummary,
  view,
  copied,
  analyzerMode,
  backend,
  fontSizePx,
  voice,
  speechLang,
  speechLangMode,
  detectedDocLang,
  theme,
  uiLang,
  activeSummarizerId,
  vlmOptIn,
  cacheLabel,
  messages,
  onSelectView,
  onOpenAbout,
  onCopyMarkdown,
  onDownloadMarkdown,
  onExportScopeChange,
  onDownloadAudio,
  onCloseDocument,
  onAnalyzerChange,
  onBackendChange,
  onFontSizeChange,
  onVoiceChange,
  onSpeechLangModeChange,
  onThemeChange,
  onUiLangChange,
  onToggleVlmOptIn,
  onClearModels,
}: SidebarDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const docActionsDisabled = !isDocumentReady;
  const exportTextDisabled = !isDocumentReady || isScannedDoc;
  const exportAudioDisabled =
    !isDocumentReady || isScannedDoc || !hasReadingQueue || isExportingAudio;

  return (
    <div
      className="drawer-backdrop"
      data-testid="drawer-backdrop"
      onClick={onClose}
    >
      <aside
        className="side-drawer"
        data-testid="side-drawer"
        aria-label={messages.settings}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <strong className="drawer-brand">{messages.appTitle}</strong>
          <button
            type="button"
            className="btn-ghost drawer-close-btn"
            aria-label={messages.closeMenuAria}
            data-testid="close-drawer"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="drawer-body">
          {hasDocument && (
            <section className="drawer-section">
              <div className="drawer-section-title">
                <span>{messages.drawerDocumentSection}</span>
                <InfoTooltip
                  topic={messages.viewModeAria}
                  text={messages.tooltipViewMode}
                  sectionId="about-layout"
                  messages={messages}
                  onOpenAbout={(sec) => {
                    onClose();
                    onOpenAbout(sec);
                  }}
                />
              </div>

              <div className="segmented drawer-segmented" role="tablist" aria-label={messages.viewModeAria}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'reader'}
                  className={view === 'reader' ? 'seg-active' : ''}
                  data-testid="tab-reader"
                  disabled={docActionsDisabled}
                  onClick={() => {
                    onSelectView('reader');
                    onClose();
                  }}
                >
                  {messages.viewReader}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'layout'}
                  className={view === 'layout' ? 'seg-active' : ''}
                  data-testid="tab-layout"
                  disabled={docActionsDisabled}
                  onClick={() => {
                    onSelectView('layout');
                    onClose();
                  }}
                >
                  {messages.viewLayout}
                </button>
              </div>

              <div className="drawer-section-title drawer-sub-title">
                <span>{messages.drawerExportSection}</span>
                <InfoTooltip
                  topic={messages.drawerExportSection}
                  text={messages.tooltipExport}
                  sectionId="about-export"
                  messages={messages}
                  onOpenAbout={(sec) => {
                    onClose();
                    onOpenAbout(sec);
                  }}
                />
              </div>

              <div className="drawer-btn-stack">
                <button
                  type="button"
                  className="btn-secondary drawer-action-btn"
                  data-testid="copy-markdown"
                  disabled={exportTextDisabled}
                  onClick={onCopyMarkdown}
                >
                  {copied ? messages.copiedMarkdown : messages.copyMarkdown}
                </button>

                <button
                  type="button"
                  className="btn-secondary drawer-action-btn"
                  data-testid="download-md"
                  disabled={exportTextDisabled}
                  onClick={() => {
                    onDownloadMarkdown();
                    onClose();
                  }}
                >
                  {messages.downloadMarkdown}
                </button>

                <div className="drawer-field drawer-export-scope">
                  <label className="drawer-field-label" htmlFor="drawer-export-scope-select">
                    <span>{messages.exportScopeLabel}</span>
                  </label>
                  <select
                    id="drawer-export-scope-select"
                    data-testid="export-scope-select"
                    disabled={exportAudioDisabled}
                    value={exportScope}
                    onChange={(e) => onExportScopeChange(e.target.value as AudioExportScope)}
                  >
                    <option value="all">
                      {messages.exportScopeAll(
                        exportSummary.totalPages,
                        formatApproxDuration(exportSummary.allSec),
                      )}
                    </option>
                    <option value="page">
                      {messages.exportScopePage(
                        exportSummary.currentPage,
                        formatApproxDuration(exportSummary.pageSec),
                      )}
                    </option>
                    {exportSummary.totalPages > 2 &&
                      exportSummary.nextRangeEndPage > exportSummary.currentPage && (
                        <option value="next-10">
                          {messages.exportScopeNextPages(
                            exportSummary.currentPage,
                            exportSummary.nextRangeEndPage,
                            formatApproxDuration(exportSummary.nextRangeSec),
                          )}
                        </option>
                      )}
                    <option value="from-current">
                      {messages.exportScopeFromHere(formatApproxDuration(exportSummary.fromCurrentSec))}
                    </option>
                  </select>
                  {(() => {
                    const activeSec =
                      exportScope === 'page'
                        ? exportSummary.pageSec
                        : exportScope === 'next-10'
                          ? exportSummary.nextRangeSec
                          : exportScope === 'from-current'
                            ? exportSummary.fromCurrentSec
                            : exportSummary.allSec;
                    const activeGenSec =
                      exportScope === 'page'
                        ? exportSummary.pageGenSec
                        : exportScope === 'next-10'
                          ? exportSummary.nextRangeGenSec
                          : exportScope === 'from-current'
                            ? exportSummary.fromCurrentGenSec
                            : exportSummary.allGenSec;
                    return hasReadingQueue && activeSec >= 90 ? (
                      <span className="muted-small" data-testid="export-long-hint">
                        {messages.exportLongHint(
                          formatApproxDuration(activeSec),
                          formatDurationHuman(activeGenSec),
                        )}
                      </span>
                    ) : null;
                  })()}
                </div>

                <button
                  type="button"
                  className="btn-secondary drawer-action-btn"
                  data-testid="download-audio"
                  disabled={exportAudioDisabled}
                  onClick={() => {
                    onDownloadAudio();
                    onClose();
                  }}
                >
                  {(() => {
                    if (!hasReadingQueue) return messages.downloadAudio;
                    if (exportScope === 'page') {
                      return messages.exportButtonLabel(
                        messages.exportScopeShortPage(exportSummary.currentPage),
                        formatApproxDuration(exportSummary.pageSec),
                      );
                    }
                    if (
                      exportScope === 'next-10' &&
                      exportSummary.nextRangeEndPage > exportSummary.currentPage
                    ) {
                      return messages.exportButtonLabel(
                        messages.exportScopeShortNextPages(
                          exportSummary.currentPage,
                          exportSummary.nextRangeEndPage,
                        ),
                        formatApproxDuration(exportSummary.nextRangeSec),
                      );
                    }
                    if (exportScope === 'from-current') {
                      return messages.exportButtonLabel(
                        messages.exportScopeShortFromHere,
                        formatApproxDuration(exportSummary.fromCurrentSec),
                      );
                    }
                    return messages.exportButtonLabel(
                      messages.exportScopeShortAll,
                      formatApproxDuration(exportSummary.allSec),
                    );
                  })()}
                </button>

                <button
                  type="button"
                  className="btn-ghost drawer-action-btn drawer-danger-btn"
                  aria-label={messages.closeDocAria}
                  data-testid="close-doc"
                  disabled={docActionsDisabled}
                  onClick={() => {
                    onClose();
                    onCloseDocument();
                  }}
                >
                  {messages.closeDoc}
                </button>
              </div>
            </section>
          )}

          <div data-testid="settings-panel" className="drawer-settings-group">
            <section className="drawer-section">
              <div className="drawer-section-title">
                <span>{messages.drawerVoiceSection}</span>
                <InfoTooltip
                  topic={messages.voiceLabel}
                  text={messages.tooltipVoice}
                  sectionId="about-voices"
                  messages={messages}
                  onOpenAbout={(sec) => {
                    onClose();
                    onOpenAbout(sec);
                  }}
                  testId="tooltip-player-voice"
                />
              </div>

              <div className="drawer-field">
                <label className="drawer-field-label" htmlFor="drawer-speech-lang-select">
                  <span>{messages.speechLangLabel}</span>
                </label>
                <select
                  id="drawer-speech-lang-select"
                  data-testid="speech-lang-select"
                  value={speechLangMode}
                  onChange={(e) =>
                    onSpeechLangModeChange(e.target.value as SpeechLangPreference)
                  }
                >
                  <option value="auto">{messages.speechLangAuto(detectedDocLang)}</option>
                  <option value="pt">{messages.speechLangPt}</option>
                  <option value="en">{messages.speechLangEn}</option>
                </select>
              </div>

              <div className="drawer-field">
                <label className="drawer-field-label" htmlFor="drawer-voice-select">
                  <span>{messages.voiceLabel}</span>
                </label>
                <select
                  id="drawer-voice-select"
                  data-testid="voice-select"
                  value={voice}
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
              </div>
            </section>

            <section className="drawer-section">
              <div className="drawer-section-title">
                <span>{messages.drawerAiSection}</span>
              </div>

              <div className="drawer-field">
                <div className="drawer-field-label">
                  <label htmlFor="drawer-analyzer-select">{messages.analyzerLabel}</label>
                  <InfoTooltip
                    topic={messages.analyzerLabel}
                    text={messages.tooltipLayout}
                    sectionId="about-layout"
                    messages={messages}
                    onOpenAbout={(sec) => {
                      onClose();
                      onOpenAbout(sec);
                    }}
                  />
                </div>
                <select
                  id="drawer-analyzer-select"
                  data-testid="analyzer-select"
                  disabled={hasDocument && !isDocumentReady}
                  value={analyzerMode}
                  onChange={(e) => onAnalyzerChange(e.target.value as LayoutAnalyzerMode)}
                >
                  <option value="heron">{messages.analyzerHeron}</option>
                  <option value="heuristic">{messages.analyzerHeuristic}</option>
                </select>
              </div>

              <div className="drawer-field">
                <div className="drawer-field-label">
                  <label htmlFor="drawer-backend-select">{messages.backendLabel}</label>
                  <InfoTooltip
                    topic={messages.backendLabel}
                    text={messages.tooltipBackend}
                    sectionId="about-performance"
                    messages={messages}
                    onOpenAbout={(sec) => {
                      onClose();
                      onOpenAbout(sec);
                    }}
                  />
                </div>
                <select
                  id="drawer-backend-select"
                  data-testid="backend-select"
                  disabled={hasDocument && !isDocumentReady}
                  value={backend}
                  onChange={(e) => onBackendChange(e.target.value as ExecutionBackend)}
                >
                  <option value="webgpu">WebGPU</option>
                  <option value="wasm">WASM</option>
                </select>
              </div>

              <div className="drawer-field">
                <div className="drawer-field-label">
                  <span>{messages.visualSummaryLabel}</span>
                  <InfoTooltip
                    topic={messages.visualSummaryLabel}
                    text={messages.tooltipVisuals}
                    sectionId="about-visuals"
                    messages={messages}
                    onOpenAbout={(sec) => {
                      onClose();
                      onOpenAbout(sec);
                    }}
                  />
                </div>
                <span className="muted-small" data-testid="visual-summary-status">
                  {activeSummarizerId === 'chrome-prompt-api'
                    ? messages.visualSummaryChrome
                    : activeSummarizerId === 'vlm-qwen35' || vlmOptIn
                      ? messages.visualSummaryVlm
                      : messages.visualSummaryCaptionOnly}
                </span>
                {activeSummarizerId !== 'chrome-prompt-api' && (
                  <button
                    type="button"
                    className="btn-secondary drawer-action-btn"
                    data-testid="toggle-vlm-opt-in"
                    onClick={onToggleVlmOptIn}
                  >
                    {vlmOptIn ? messages.disableVlmButton : messages.enableVlmButton}
                  </button>
                )}
              </div>

              <div className="drawer-field">
                <div className="drawer-field-label">
                  <span data-testid="cache-size">
                    {messages.cachedLabel}: {cacheLabel}
                  </span>
                  <InfoTooltip
                    topic={messages.cachedLabel}
                    text={messages.tooltipCache}
                    sectionId="about-privacy"
                    messages={messages}
                    onOpenAbout={(sec) => {
                      onClose();
                      onOpenAbout(sec);
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="btn-secondary drawer-action-btn"
                  disabled={hasDocument && !isDocumentReady}
                  onClick={onClearModels}
                >
                  {messages.clearModels}
                </button>
              </div>
            </section>

            <section className="drawer-section">
              <div className="drawer-section-title">
                <span>{messages.drawerAppearanceSection}</span>
              </div>

              <div className="drawer-field">
                <label className="drawer-field-label" htmlFor="drawer-font-size">
                  <span>
                    {messages.fontSizeLabel} ({fontSizePx}px)
                  </span>
                </label>
                <input
                  id="drawer-font-size"
                  type="range"
                  min={14}
                  max={24}
                  step={1}
                  value={fontSizePx}
                  onChange={(e) => onFontSizeChange(Number(e.target.value))}
                />
              </div>

              <div className="drawer-field">
                <label className="drawer-field-label" htmlFor="drawer-theme-select">
                  <span>{messages.themeLabel}</span>
                </label>
                <select
                  id="drawer-theme-select"
                  data-testid="theme-select"
                  value={theme}
                  onChange={(e) => onThemeChange(e.target.value as 'light' | 'dark')}
                >
                  <option value="light">{messages.themeLight}</option>
                  <option value="dark">{messages.themeDark}</option>
                </select>
              </div>

              <div className="drawer-field">
                <label className="drawer-field-label" htmlFor="drawer-lang-select">
                  <span>{messages.languageLabel}</span>
                </label>
                <select
                  id="drawer-lang-select"
                  data-testid="ui-lang-select"
                  value={uiLang}
                  onChange={(e) => onUiLangChange(e.target.value as UiLang)}
                >
                  <option value="en">English</option>
                  <option value="pt-BR">Português (BR)</option>
                </select>
              </div>

              <p className="muted-small drawer-shortcuts">{messages.shortcutsHint}</p>
            </section>
          </div>

          <section className="drawer-section">
            <button
              type="button"
              className={`btn-secondary drawer-action-btn ${view === 'about' ? 'btn-active' : ''}`}
              data-testid="nav-about"
              onClick={() => {
                onClose();
                onOpenAbout('about-overview');
              }}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 7.2v3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <circle cx="8" cy="4.8" r="0.9" fill="currentColor" />
              </svg>
              {messages.drawerAboutLink}
            </button>
          </section>
        </div>

        <footer className="drawer-footer" data-testid="drawer-footer-credit">
          build by /
          <a href="https://efrem.io/CV" target="_blank" rel="noopener noreferrer">
            efremfilho
          </a>
        </footer>
      </aside>
    </div>
  );
}
