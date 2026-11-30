import { useEffect } from 'react';
import type { ExecutionBackend, LayoutAnalyzerMode } from '../../core/types.ts';
import type { VisualSummarizerId } from '../../core/visual/types.ts';
import type { AboutSectionId, UiLang, UiMessages } from '../i18n.ts';
import { InfoTooltip } from './InfoTooltip.tsx';

type ActiveView = 'reader' | 'layout' | 'about';

export type AudioExportScope = 'all' | 'page' | 'from-current';

interface SidebarDrawerProps {
  open: boolean;
  onClose: () => void;
  hasDocument: boolean;
  isDocumentReady: boolean;
  isScannedDoc: boolean;
  isExportingAudio: boolean;
  hasReadingQueue: boolean;
  exportScope: AudioExportScope;
  currentPageNumber: number;
  view: ActiveView;
  copied: boolean;
  analyzerMode: LayoutAnalyzerMode;
  backend: ExecutionBackend;
  fontSizePx: number;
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
  currentPageNumber,
  view,
  copied,
  analyzerMode,
  backend,
  fontSizePx,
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
                    <option value="all">{messages.exportScopeAll}</option>
                    <option value="page">{messages.exportScopePage(currentPageNumber)}</option>
                    <option value="from-current">{messages.exportScopeFromHere}</option>
                  </select>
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
                  {messages.downloadAudio}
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
