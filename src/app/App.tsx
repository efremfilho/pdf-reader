import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import en2ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-2col.pdf?url';
import en3ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-3col.pdf?url';
import pt2ColFixtureUrl from '../../fixtures/synthetic/synthetic-pt-2col.pdf?url';
import scannedFixtureUrl from '../../fixtures/synthetic/synthetic-scanned.pdf?url';
import { runIncrementalDocumentPipeline } from '../core/document-pipeline.ts';
import { BufferDocumentSource, FileDocumentSource, type DocumentSource } from '../core/document-source.ts';
import { HeronLayout } from '../core/layout/heron-layout.ts';
import { HeuristicLayout } from '../core/layout/heuristic-layout.ts';
import { docToMarkdown } from '../core/markdown.ts';
import {
  clearDownloadedModelCaches,
  inspectDownloadedModelCacheBytes,
} from '../core/model-cache.ts';
import type { Doc, ExecutionBackend, LayoutAnalyzer, LayoutAnalyzerMode } from '../core/types.ts';
import { LayoutView } from './components/LayoutView.tsx';
import { ReaderView } from './components/ReaderView.tsx';
import { detectUiLang, getMessages, type UiLang } from './i18n.ts';
import { createHeronWorkerClient, createPdfWorkerClient } from './worker-clients.ts';

type ActiveView = 'reader' | 'layout';

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function App() {
  const [uiLang, setUiLang] = useState<UiLang>(detectUiLang);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );
  const [fontSizePx, setFontSizePx] = useState<number>(17);
  const [analyzerMode, setAnalyzerMode] = useState<LayoutAnalyzerMode>('heron');
  const [backend, setBackend] = useState<ExecutionBackend>('wasm');
  const [webgpuSupported, setWebgpuSupported] = useState(false);
  const [webgpuInfo, setWebgpuInfo] = useState<string | null>(null);

  const [cacheBytes, setCacheBytes] = useState(0);
  const [view, setView] = useState<ActiveView>('reader');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [source, setSource] = useState<DocumentSource | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [fallbackWarning, setFallbackWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pdfClientRef = useRef<ReturnType<typeof createPdfWorkerClient> | null>(null);
  const heronClientRef = useRef<ReturnType<typeof createHeronWorkerClient> | null>(null);
  const heronInitializedBackendRef = useRef<ExecutionBackend | null>(null);

  const t = getMessages(uiLang);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshCacheInfo = useCallback(async () => {
    try {
      const info = await inspectDownloadedModelCacheBytes();
      setCacheBytes(info.totalBytes);
    } catch {
      setCacheBytes(0);
    }
  }, []);

  useEffect(() => {
    void refreshCacheInfo();
    const probeGpu = async () => {
      const nav = navigator as Navigator & {
        gpu?: {
          requestAdapter(opts?: { powerPreference?: string }): Promise<{
            info?: {
              vendor?: string;
              architecture?: string;
              description?: string;
              isFallbackAdapter?: boolean;
            };
          } | null>;
        };
      };
      if (!nav.gpu) {
        setWebgpuSupported(false);
        setBackend('wasm');
        return;
      }
      try {
        const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          setWebgpuSupported(false);
          setBackend('wasm');
          return;
        }
        const desc = [
          adapter.info?.vendor,
          adapter.info?.architecture,
          adapter.info?.description,
        ]
          .filter(Boolean)
          .join(' ');
        const isSoftware =
          Boolean(adapter.info?.isFallbackAdapter) ||
          /swiftshader|llvmpipe|lavapipe|software|basic render/i.test(desc);
        if (isSoftware) {
          setWebgpuSupported(false);
          setWebgpuInfo(desc || 'Software');
          setBackend('wasm');
        } else {
          setWebgpuSupported(true);
          setWebgpuInfo(desc || 'WebGPU');
          setBackend('webgpu');
        }
      } catch {
        setWebgpuSupported(false);
        setBackend('wasm');
      }
    };
    void probeGpu();
  }, [refreshCacheInfo]);

  const terminatePdfWorker = useCallback(() => {
    pdfClientRef.current?.terminate();
    pdfClientRef.current = null;
  }, []);

  const terminateHeronWorker = useCallback(() => {
    heronClientRef.current?.terminate();
    heronClientRef.current = null;
    heronInitializedBackendRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      terminatePdfWorker();
      terminateHeronWorker();
    };
  }, [terminateHeronWorker, terminatePdfWorker]);

  const openDocument = useCallback(
    async (
      nextSource: DocumentSource,
      requestedAnalyzer: LayoutAnalyzerMode = analyzerMode,
      requestedBackend: ExecutionBackend = backend,
    ) => {
      abortRef.current?.abort();
      terminatePdfWorker();

      const controller = new AbortController();
      abortRef.current = controller;

      setSource(nextSource);
      setDoc(null);
      setView('reader');
      setErrorMessage(null);
      setFallbackWarning(null);
      setDownloadPercent(null);
      setIsProcessing(true);
      setStatusMessage('');

      const pdfClient = createPdfWorkerClient();
      pdfClientRef.current = pdfClient;

      try {
        let analyzer: LayoutAnalyzer = new HeuristicLayout();

        if (requestedAnalyzer === 'heron') {
          try {
            if (
              !heronClientRef.current ||
              heronInitializedBackendRef.current !== requestedBackend
            ) {
              terminateHeronWorker();
              const heronClient = createHeronWorkerClient();
              heronClientRef.current = heronClient;
              setStatusMessage(`Loading Docling Heron (${requestedBackend})…`);
              const initRes = await heronClient.init(requestedBackend, (p) => {
                if (p.loadedBytes && p.totalBytes) {
                  setDownloadPercent(Math.round((p.loadedBytes / p.totalBytes) * 100));
                  setStatusMessage(
                    `Heron: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)}`,
                  );
                } else if (p.detail) {
                  setStatusMessage(p.detail);
                }
              });
              if (initRes.type !== 'layout:ready') {
                throw new Error('Heron layout initialization failed');
              }
              heronInitializedBackendRef.current = requestedBackend;
              setDownloadPercent(null);
              void refreshCacheInfo();
            }

            const client = heronClientRef.current!;
            analyzer = new HeronLayout(async (rgba, iw, ih, pw, ph) => {
              const det = await client.detect(rgba, iw, ih, pw, ph);
              if (det.type !== 'layout:regions') {
                throw new Error('Unexpected Heron detect response');
              }
              return det.regions;
            });
          } catch (heronErr) {
            console.warn('Heron load failed, falling back to HeuristicLayout:', heronErr);
            terminateHeronWorker();
            setDownloadPercent(null);
            setFallbackWarning(t.heronFallbackNotice);
            analyzer = new HeuristicLayout();
          }
        }

        if (controller.signal.aborted) return;

        await runIncrementalDocumentPipeline(
          nextSource,
          pdfClient,
          analyzer,
          {
            onPageReady: (partialDoc) => {
              if (!controller.signal.aborted) {
                setDoc(partialDoc);
              }
            },
            onStatus: (msg) => {
              if (!controller.signal.aborted) {
                setStatusMessage(msg);
              }
            },
          },
          { renderScale: 2.0, includePagePng: true, signal: controller.signal },
        );
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (abortRef.current === controller) {
          setIsProcessing(false);
          setDownloadPercent(null);
          setStatusMessage('');
          terminatePdfWorker();
        }
      }
    },
    [analyzerMode, backend, refreshCacheInfo, t.heronFallbackNotice, terminateHeronWorker, terminatePdfWorker],
  );

  const handleCloseDocument = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    terminatePdfWorker();
    setSource(null);
    setDoc(null);
    setIsProcessing(false);
    setStatusMessage('');
    setDownloadPercent(null);
    setFallbackWarning(null);
    setErrorMessage(null);
    setSettingsOpen(false);
    setCopied(false);
  }, [terminatePdfWorker]);

  const handleLoadFixture = useCallback(
    async (url: string, name: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch sample fixture: ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await openDocument(new BufferDocumentSource(name, bytes));
    },
    [openDocument],
  );

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragActive(false);
      const file = e.dataTransfer.files?.[0];
      if (file && file.name.toLowerCase().endsWith('.pdf')) {
        void openDocument(new FileDocumentSource(file));
      }
    },
    [openDocument],
  );

  const handleCopyMarkdown = useCallback(async () => {
    if (!doc) return;
    const md = docToMarkdown(doc);
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }, [doc]);

  const handleClearModels = useCallback(async () => {
    terminateHeronWorker();
    await clearDownloadedModelCaches();
    await refreshCacheInfo();
    setStatusMessage(t.modelsCleared);
  }, [refreshCacheInfo, t.modelsCleared, terminateHeronWorker]);

  const handleAnalyzerChange = useCallback(
    (nextMode: LayoutAnalyzerMode) => {
      setAnalyzerMode(nextMode);
      if (source) {
        void openDocument(source, nextMode, backend);
      }
    },
    [backend, openDocument, source],
  );

  const handleBackendChange = useCallback(
    (nextBackend: ExecutionBackend) => {
      setBackend(nextBackend);
      if (source && analyzerMode === 'heron') {
        void openDocument(source, analyzerMode, nextBackend);
      }
    },
    [analyzerMode, openDocument, source],
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <strong className="brand-title">{source ? source.name : t.appTitle}</strong>
          {doc && (
            <span className="status-chip" data-testid="doc-status">
              {doc.processedPages < doc.pageCount
                ? t.processingPages(doc.processedPages, doc.pageCount)
                : t.readyPages(doc.pageCount, doc.language, doc.analyzerUsed)}
            </span>
          )}
        </div>

        <div className="topbar-actions">
          {source && (
            <>
              <div className="segmented" role="tablist" aria-label="View mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'reader'}
                  className={view === 'reader' ? 'seg-active' : ''}
                  data-testid="tab-reader"
                  onClick={() => setView('reader')}
                >
                  {t.viewReader}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'layout'}
                  className={view === 'layout' ? 'seg-active' : ''}
                  data-testid="tab-layout"
                  onClick={() => setView('layout')}
                >
                  {t.viewLayout}
                </button>
              </div>

              <button
                type="button"
                className="btn-secondary"
                data-testid="copy-markdown"
                disabled={!doc || doc.isScanned}
                onClick={() => void handleCopyMarkdown()}
              >
                {copied ? t.copiedMarkdown : t.copyMarkdown}
              </button>
            </>
          )}

          <button
            type="button"
            className="btn-ghost"
            aria-expanded={settingsOpen}
            data-testid="toggle-settings"
            onClick={() => setSettingsOpen((o) => !o)}
          >
            {t.settings}
          </button>

          {source && (
            <button
              type="button"
              className="btn-ghost"
              aria-label={t.closeDocAria}
              data-testid="close-doc"
              onClick={handleCloseDocument}
            >
              {t.closeDoc}
            </button>
          )}
        </div>
      </header>

      {settingsOpen && (
        <aside className="settings-panel" data-testid="settings-panel" aria-label={t.settings}>
          <div className="settings-grid">
            <label>
              <span>{t.analyzerLabel}</span>
              <select
                data-testid="analyzer-select"
                value={analyzerMode}
                onChange={(e) => handleAnalyzerChange(e.target.value as LayoutAnalyzerMode)}
              >
                <option value="heron">{t.analyzerHeron}</option>
                <option value="heuristic">{t.analyzerHeuristic}</option>
              </select>
            </label>

            <label>
              <span>{t.backendLabel}</span>
              <select
                data-testid="backend-select"
                value={backend}
                onChange={(e) => handleBackendChange(e.target.value as ExecutionBackend)}
              >
                <option value="webgpu">WebGPU</option>
                <option value="wasm">WASM</option>
              </select>
            </label>

            <label>
              <span>{t.fontSizeLabel} ({fontSizePx}px)</span>
              <input
                type="range"
                min={14}
                max={24}
                step={1}
                value={fontSizePx}
                onChange={(e) => setFontSizePx(Number(e.target.value))}
              />
            </label>

            <label>
              <span>{t.themeLabel}</span>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}
              >
                <option value="light">{t.themeLight}</option>
                <option value="dark">{t.themeDark}</option>
              </select>
            </label>

            <label>
              <span>{t.languageLabel}</span>
              <select value={uiLang} onChange={(e) => setUiLang(e.target.value as UiLang)}>
                <option value="en">English</option>
                <option value="pt-BR">Português (BR)</option>
              </select>
            </label>

            <div className="settings-cache">
              <span className="muted-small" data-testid="cache-size">
                {t.cachedLabel}: {formatMb(cacheBytes)}
              </span>
              <button
                type="button"
                className="btn-secondary"
                disabled={isProcessing}
                onClick={() => void handleClearModels()}
              >
                {t.clearModels}
              </button>
            </div>
          </div>
        </aside>
      )}

      <main className="main">
        {fallbackWarning && (
          <div className="banner banner-warn" role="status">
            {fallbackWarning}
          </div>
        )}

        {errorMessage && (
          <div className="banner banner-error" data-testid="error-msg" role="alert">
            {errorMessage}
          </div>
        )}

        {isProcessing && (
          <div className="banner banner-info" data-testid="progress-banner" role="status">
            <span>{statusMessage || t.processingPages(doc?.processedPages ?? 0, doc?.pageCount ?? 1)}</span>
            {downloadPercent !== null && (
              <progress max={100} value={downloadPercent} className="progress-bar" />
            )}
          </div>
        )}

        {!source ? (
          <div className="empty-screen" data-testid="empty-screen">
            <div
              className={`dropzone card ${dragActive ? 'dropzone-active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
            >
              <h1 className="empty-title">{t.dropTitle}</h1>
              <p className="muted-small">{t.dropSubtitle}</p>
              <div className="action-row centered">
                <label className="btn-primary file-label" tabIndex={0}>
                  {t.choosePdf}
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    hidden
                    data-testid="file-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void openDocument(new FileDocumentSource(file));
                    }}
                  />
                </label>
              </div>
              <p className="privacy-line">
                <strong>{t.privacyHeadline}</strong> {t.privacyDetail}
              </p>

              <div className="sample-row">
                <span className="muted-small">{t.trySample}</span>
                <div className="action-row centered">
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="sample-en-2col"
                    onClick={() => void handleLoadFixture(en2ColFixtureUrl, 'synthetic-en-2col.pdf')}
                  >
                    EN 2-col
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="sample-pt-2col"
                    onClick={() => void handleLoadFixture(pt2ColFixtureUrl, 'synthetic-pt-2col.pdf')}
                  >
                    PT 2-col
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="sample-en-3col"
                    onClick={() => void handleLoadFixture(en3ColFixtureUrl, 'synthetic-en-3col.pdf')}
                  >
                    EN 3-col
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="sample-scanned"
                    onClick={() => void handleLoadFixture(scannedFixtureUrl, 'synthetic-scanned.pdf')}
                  >
                    Scanned
                  </button>
                </div>
              </div>
            </div>

            <section className="card models-card">
              <h2>{t.modelsTitle}</h2>
              <p className="muted-small">{t.modelsInfo}</p>
              <div className="meta-row">
                <span
                  className={`pill ${webgpuSupported ? 'pill-ok' : 'pill-warn'}`}
                  data-testid="webgpu-status"
                >
                  {webgpuSupported
                    ? `${t.webgpuReady}${webgpuInfo ? ` (${webgpuInfo})` : ''}`
                    : t.wasmFallback}
                </span>
                <label className="inline-control">
                  {t.analyzerLabel}:{' '}
                  <select
                    data-testid="empty-analyzer-select"
                    value={analyzerMode}
                    onChange={(e) => setAnalyzerMode(e.target.value as LayoutAnalyzerMode)}
                  >
                    <option value="heron">{t.analyzerHeron}</option>
                    <option value="heuristic">{t.analyzerHeuristic}</option>
                  </select>
                </label>
                <span className="muted-small" data-testid="empty-cache-size">
                  {t.cachedLabel}: {formatMb(cacheBytes)}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleClearModels()}
                >
                  {t.clearModels}
                </button>
              </div>
            </section>
          </div>
        ) : doc ? (
          view === 'reader' ? (
            <ReaderView doc={doc} fontSizePx={fontSizePx} messages={t} />
          ) : (
            <LayoutView pages={doc.pagesDebug} totalPageCount={doc.pageCount} messages={t} />
          )
        ) : null}
      </main>
    </div>
  );
}
