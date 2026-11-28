import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import en2ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-2col.pdf?url';
import en3ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-3col.pdf?url';
import pt2ColFixtureUrl from '../../fixtures/synthetic/synthetic-pt-2col.pdf?url';
import { BufferDocumentSource, FileDocumentSource, type DocumentSource } from '../core/document-source.ts';
import {
  clearDownloadedModelCaches,
  inspectDownloadedModelCacheBytes,
} from '../core/model-cache.ts';
import type { ExecutionBackend, LayoutRegion, PdfTextItem } from '../core/types.ts';
import { encodeMonoWav } from '../core/wav.ts';
import { detectUiLang, getMessages, type UiLang } from './i18n.ts';
import {
  createDoclingEvalWorkerClient,
  createHeronWorkerClient,
  createPdfWorkerClient,
  createSupertonicWorkerClient,
} from './worker-clients.ts';

interface PdfProofResult {
  pageCount: number;
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  scale: number;
  textItems: PdfTextItem[];
  rgba: Uint8ClampedArray;
  elapsedMs: number;
}

interface HeronProofResult {
  requestedBackend: ExecutionBackend;
  actualBackend: ExecutionBackend;
  precision: 'fp32' | 'int8';
  modelUrl: string;
  downloadBytes: number;
  downloadMs: number;
  sessionInitMs: number;
  fromCache: boolean;
  gpuInfo?: string;
  preprocessMs: number;
  inferenceMs: number;
  decodeMs: number;
  totalMs: number;
  regions: LayoutRegion[];
}

interface TtsSampleResult {
  lang: string;
  text: string;
  sampleRate: number;
  audioDurationSec: number;
  synthMs: number;
  rtf: number;
  audioUrl: string;
}

interface TtsProofResult {
  requestedBackend: ExecutionBackend;
  actualBackend: ExecutionBackend;
  dtypeDescription: string;
  downloadBytes: number;
  loadMs: number;
  timeToFirstAudioMs: number;
  pt: TtsSampleResult;
  en: TtsSampleResult;
}

interface DoclingEvalResult {
  pageCount: number;
  textLayerMs: number;
  textLayerMarkdown: string;
  digitalMs: number;
  digitalMarkdown: string;
  digitalJson: string;
  exports: string[];
}

const SAMPLE_PT = 'Olá! Este leitor de PDF roda cem por cento no navegador com voz neural local.';
const SAMPLE_EN = 'Hello! This PDF reader runs entirely in your browser with local neural speech.';

const LABEL_COLORS: Record<string, string> = {
  title: '#d946ef',
  section_header: '#2563eb',
  text: '#16a34a',
  list_item: '#0d9488',
  table: '#ea580c',
  picture: '#e11d48',
  caption: '#ca8a04',
  footnote: '#7c3aed',
  page_header: '#64748b',
  page_footer: '#64748b',
};

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function App() {
  const [lang, setLang] = useState<UiLang>(detectUiLang);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );
  const [backend, setBackend] = useState<ExecutionBackend>('webgpu');
  const [webgpuInfo, setWebgpuInfo] = useState<string | null>(null);
  const [webgpuSupported, setWebgpuSupported] = useState<boolean>(false);
  const [cacheBytes, setCacheBytes] = useState<number>(0);

  const [source, setSource] = useState<DocumentSource | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusLog, setStatusLog] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [pdfResult, setPdfResult] = useState<PdfProofResult | null>(null);
  const [heronResult, setHeronResult] = useState<HeronProofResult | null>(null);
  const [ttsResult, setTtsResult] = useState<TtsProofResult | null>(null);
  const [doclingResult, setDoclingResult] = useState<DoclingEvalResult | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioUrlsRef = useRef<string[]>([]);
  const t = getMessages(lang);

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
    const probe = async () => {
      const nav = navigator as Navigator & {
        gpu?: {
          requestAdapter(opts?: { powerPreference?: string }): Promise<{
            info?: { vendor?: string; architecture?: string; description?: string };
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
        if (adapter) {
          const info = adapter.info as
            | { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean }
            | undefined;
          const desc = [info?.vendor, info?.architecture, info?.description]
            .filter(Boolean)
            .join(' ');
          const isSoftware =
            Boolean(info?.isFallbackAdapter) ||
            /swiftshader|llvmpipe|lavapipe|software|basic render/i.test(desc);
          if (isSoftware) {
            setWebgpuSupported(false);
            setWebgpuInfo(`${desc || 'Software'} — slower than WASM`);
            setBackend('wasm');
          } else {
            setWebgpuSupported(true);
            setWebgpuInfo(desc || 'WebGPU');
          }
        } else {
          setWebgpuSupported(false);
          setBackend('wasm');
        }
      } catch {
        setWebgpuSupported(false);
        setBackend('wasm');
      }
    };
    void probe();
  }, [refreshCacheInfo]);

  const revokeAudioUrls = useCallback(() => {
    for (const url of audioUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    audioUrlsRef.current = [];
  }, []);

  useEffect(() => revokeAudioUrls, [revokeAudioUrls]);

  // Paint rendered page and optional Heron bounding boxes onto canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !pdfResult) return;
    canvas.width = pdfResult.imageWidth;
    canvas.height = pdfResult.imageHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgData = new ImageData(
      new Uint8ClampedArray(pdfResult.rgba),
      pdfResult.imageWidth,
      pdfResult.imageHeight,
    );
    ctx.putImageData(imgData, 0, 0);

    if (heronResult) {
      const sx = pdfResult.imageWidth / pdfResult.width;
      const sy = pdfResult.imageHeight / pdfResult.height;
      ctx.lineWidth = 2;
      ctx.font = 'bold 14px system-ui, sans-serif';
      heronResult.regions.forEach((r, idx) => {
        const color = LABEL_COLORS[r.label] ?? '#0284c7';
        const x = r.bbox.x0 * sx;
        const y = r.bbox.y0 * sy;
        const w = (r.bbox.x1 - r.bbox.x0) * sx;
        const h = (r.bbox.y1 - r.bbox.y0) * sy;
        ctx.strokeStyle = color;
        ctx.strokeRect(x, y, w, h);
        const tag = `${idx + 1}. ${r.label} (${(r.score * 100).toFixed(0)}%)`;
        const tw = ctx.measureText(tag).width + 8;
        ctx.fillStyle = color;
        ctx.fillRect(x, Math.max(0, y - 18), tw, 18);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag, x + 4, Math.max(13, y - 4));
      });
    }
  }, [pdfResult, heronResult]);

  const loadDocumentSource = useCallback(
    async (docSource: DocumentSource) => {
      setErrorMsg(null);
      revokeAudioUrls();
      setPdfResult(null);
      setHeronResult(null);
      setDoclingResult(null);
      setSource(docSource);
      const bytes = await docSource.readBytes();
      setPdfBytes(bytes);
    },
    [revokeAudioUrls],
  );

  const loadFixture = useCallback(
    async (url: string, name: string) => {
      setErrorMsg(null);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Fixture fetch failed: ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await loadDocumentSource(new BufferDocumentSource(name, bytes));
    },
    [loadDocumentSource],
  );

  const handleCloseDoc = useCallback(() => {
    revokeAudioUrls();
    setSource(null);
    setPdfBytes(null);
    setPdfResult(null);
    setHeronResult(null);
    setTtsResult(null);
    setDoclingResult(null);
    setStatusLog('');
    setErrorMsg(null);
  }, [revokeAudioUrls]);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const file = e.dataTransfer.files?.[0];
      if (file && file.name.toLowerCase().endsWith('.pdf')) {
        void loadDocumentSource(new FileDocumentSource(file));
      }
    },
    [loadDocumentSource],
  );

  const runPdfProof = useCallback(async (bytesOverride?: Uint8Array): Promise<PdfProofResult> => {
    const activeBytes = bytesOverride ?? pdfBytes;
    if (!activeBytes) throw new Error('Load a PDF first.');
    setBusy('pdf');
    setErrorMsg(null);
    setStatusLog('Running pdf.js extraction in Web Worker…');
    const client = createPdfWorkerClient();
    try {
      const scale = 2.0;
      const res = await client.extractPage(activeBytes, 1, scale);
      if (res.type !== 'pdf:page-extracted') throw new Error('Unexpected PDF response');
      const result: PdfProofResult = {
        pageCount: res.pageCount,
        width: res.width,
        height: res.height,
        imageWidth: res.imageWidth,
        imageHeight: res.imageHeight,
        scale,
        textItems: res.textItems,
        rgba: new Uint8ClampedArray(res.rgba),
        elapsedMs: res.elapsedMs,
      };
      setPdfResult(result);
      setStatusLog(`pdf.js extracted ${result.textItems.length} items in ${result.elapsedMs.toFixed(0)} ms`);
      return result;
    } finally {
      client.terminate();
      setBusy(null);
    }
  }, [pdfBytes]);

  const runHeronProof = useCallback(
    async (pageOverride?: PdfProofResult, targetBackend = backend): Promise<HeronProofResult> => {
      const page = pageOverride ?? pdfResult;
      if (!page) throw new Error('Run pdf.js proof first.');
      setBusy('heron');
      setErrorMsg(null);
      const client = createHeronWorkerClient();
      try {
        setStatusLog(`Initializing Heron (${targetBackend})…`);
        const initRes = await client.init(targetBackend, (p) => {
          if (p.loadedBytes && p.totalBytes) {
            setStatusLog(`Heron download: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)}`);
          } else if (p.detail) {
            setStatusLog(p.detail);
          }
        });
        if (initRes.type !== 'layout:ready') throw new Error('Unexpected Heron init response');

        setStatusLog(`Running Heron inference (${initRes.actualBackend} · ${initRes.precision})…`);
        const detRes = await client.detect(
          page.rgba,
          page.imageWidth,
          page.imageHeight,
          page.width,
          page.height,
        );
        if (detRes.type !== 'layout:regions') throw new Error('Unexpected Heron detect response');

        const result: HeronProofResult = {
          requestedBackend: initRes.requestedBackend,
          actualBackend: initRes.actualBackend,
          precision: initRes.precision,
          modelUrl: initRes.modelUrl,
          downloadBytes: initRes.downloadBytes,
          downloadMs: initRes.downloadMs,
          sessionInitMs: initRes.sessionInitMs,
          fromCache: initRes.fromCache,
          gpuInfo: initRes.gpuInfo,
          preprocessMs: detRes.preprocessMs,
          inferenceMs: detRes.inferenceMs,
          decodeMs: detRes.decodeMs,
          totalMs: detRes.totalMs,
          regions: detRes.regions,
        };
        setHeronResult(result);
        setStatusLog(
          `Heron detected ${result.regions.length} regions in ${result.inferenceMs.toFixed(0)} ms (${result.actualBackend}/${result.precision})`,
        );
        void refreshCacheInfo();
        return result;
      } finally {
        client.terminate();
        setBusy(null);
      }
    },
    [backend, pdfResult, refreshCacheInfo],
  );

  const runTtsProof = useCallback(
    async (targetBackend = backend): Promise<TtsProofResult> => {
      setBusy('tts');
      setErrorMsg(null);
      revokeAudioUrls();
      const client = createSupertonicWorkerClient();
      try {
        const tStart = performance.now();
        setStatusLog(`Loading Supertonic 3 (${targetBackend})…`);
        const initRes = await client.init(targetBackend, (p) => {
          if (p.loadedBytes && p.totalBytes) {
            setStatusLog(
              `Supertonic 3 download: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.detail ?? ''})`,
            );
          } else if (p.detail) {
            setStatusLog(`Supertonic 3: ${p.stage} ${p.detail}`);
          }
        });
        if (initRes.type !== 'tts:ready') throw new Error('Unexpected TTS init response');

        setStatusLog(`Synthesizing Portuguese (${initRes.actualBackend})…`);
        const ptRes = await client.synthesize(SAMPLE_PT, 'pt', 'F1', 5);
        if (ptRes.type !== 'tts:audio') throw new Error('Unexpected PT TTS response');
        const timeToFirstAudioMs = performance.now() - tStart;

        setStatusLog(`Synthesizing English (${initRes.actualBackend})…`);
        const enRes = await client.synthesize(SAMPLE_EN, 'en', 'F1', 5);
        if (enRes.type !== 'tts:audio') throw new Error('Unexpected EN TTS response');

        const ptWav = encodeMonoWav(new Float32Array(ptRes.pcm), ptRes.sampleRate);
        const enWav = encodeMonoWav(new Float32Array(enRes.pcm), enRes.sampleRate);
        const ptUrl = URL.createObjectURL(new Blob([ptWav], { type: 'audio/wav' }));
        const enUrl = URL.createObjectURL(new Blob([enWav], { type: 'audio/wav' }));
        audioUrlsRef.current.push(ptUrl, enUrl);

        const result: TtsProofResult = {
          requestedBackend: initRes.requestedBackend,
          actualBackend: initRes.actualBackend,
          dtypeDescription: initRes.dtypeDescription,
          downloadBytes: initRes.downloadBytes,
          loadMs: initRes.loadMs,
          timeToFirstAudioMs,
          pt: {
            lang: 'pt',
            text: SAMPLE_PT,
            sampleRate: ptRes.sampleRate,
            audioDurationSec: ptRes.audioDurationSec,
            synthMs: ptRes.synthMs,
            rtf: ptRes.rtf,
            audioUrl: ptUrl,
          },
          en: {
            lang: 'en',
            text: SAMPLE_EN,
            sampleRate: enRes.sampleRate,
            audioDurationSec: enRes.audioDurationSec,
            synthMs: enRes.synthMs,
            rtf: enRes.rtf,
            audioUrl: enUrl,
          },
        };
        setTtsResult(result);
        setStatusLog(
          `Supertonic 3 ready (${result.actualBackend}): PT RTF=${result.pt.rtf.toFixed(2)}, EN RTF=${result.en.rtf.toFixed(2)}`,
        );
        void refreshCacheInfo();
        return result;
      } finally {
        client.terminate();
        setBusy(null);
      }
    },
    [backend, refreshCacheInfo, revokeAudioUrls],
  );

  const runDoclingEval = useCallback(
    async (pageOverride?: PdfProofResult, targetBackend = backend): Promise<DoclingEvalResult> => {
      const page = pageOverride ?? pdfResult;
      if (!pdfBytes || !source || !page) throw new Error('Load a PDF and run pdf.js proof first.');
      setBusy('docling');
      setErrorMsg(null);
      const client = createDoclingEvalWorkerClient();
      try {
        setStatusLog('Evaluating docling.rs-wasm on digital PDF…');
        const res = await client.evaluate(
          pdfBytes,
          source.name,
          page.rgba,
          page.imageWidth,
          page.imageHeight,
          page.scale,
          targetBackend,
          (p) => {
            if (p.detail) setStatusLog(p.detail);
          },
        );
        if (res.type !== 'docling:result') throw new Error('Unexpected docling.rs-wasm response');
        const result: DoclingEvalResult = {
          pageCount: res.pageCount,
          textLayerMs: res.textLayerMs,
          textLayerMarkdown: res.textLayerMarkdown,
          digitalMs: res.digitalMs,
          digitalMarkdown: res.digitalMarkdown,
          digitalJson: res.digitalJson,
          exports: res.exports,
        };
        setDoclingResult(result);
        setStatusLog(
          `docling.rs-wasm done: text-layer ${result.textLayerMs.toFixed(0)} ms, DigitalConverter ${result.digitalMs.toFixed(0)} ms`,
        );
        void refreshCacheInfo();
        return result;
      } finally {
        client.terminate();
        setBusy(null);
      }
    },
    [backend, pdfBytes, pdfResult, refreshCacheInfo, source],
  );

  const runAllProofs = useCallback(async () => {
    try {
      let currentBytes = pdfBytes;
      if (!currentBytes) {
        const res = await fetch(en2ColFixtureUrl);
        currentBytes = new Uint8Array(await res.arrayBuffer());
        await loadDocumentSource(new BufferDocumentSource('synthetic-en-2col.pdf', currentBytes));
      }
      const page = await runPdfProof(currentBytes);
      await runHeronProof(page, backend);
      await runTtsProof(backend);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }, [backend, loadDocumentSource, pdfBytes, runHeronProof, runPdfProof, runTtsProof]);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <strong>{t.title}</strong>
          <span className="badge">{t.stageBadge}</span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setLang(lang === 'en' ? 'pt-BR' : 'en')}
          >
            {lang === 'en' ? 'PT-BR' : 'EN'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          >
            {t.themeToggle}
          </button>
          {source && (
            <button type="button" className="btn-ghost" onClick={handleCloseDoc}>
              {t.closeDoc}
            </button>
          )}
        </div>
      </header>

      <main className="main">
        <section className="card privacy-card">
          <p className="privacy-text">{t.privacyNote}</p>
          <p className="muted-small">{t.modelSizesNote}</p>
          <div className="meta-row">
            <span className={`pill ${webgpuSupported ? 'pill-ok' : 'pill-warn'}`} data-testid="webgpu-status">
              {webgpuSupported ? `${t.webgpuAvailable}${webgpuInfo ? ` (${webgpuInfo})` : ''}` : t.webgpuUnavailable}
            </span>
            <label className="backend-select">
              {t.backendLabel}:{' '}
              <select
                data-testid="backend-select"
                value={backend}
                onChange={(e) => setBackend(e.target.value as ExecutionBackend)}
                disabled={Boolean(busy)}
              >
                <option value="webgpu">WebGPU</option>
                <option value="wasm">WASM</option>
              </select>
            </label>
            <span className="muted-small" data-testid="cache-size">
              {t.cachedModels}: {formatMb(cacheBytes)}
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={Boolean(busy)}
              onClick={async () => {
                await clearDownloadedModelCaches();
                await refreshCacheInfo();
                setStatusLog('Model caches cleared.');
              }}
            >
              {t.clearModels}
            </button>
          </div>
        </section>

        <section
          className="card dropzone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
        >
          <p>{source ? `Loaded: ${source.name} (${formatMb(pdfBytes?.byteLength ?? 0)})` : t.dropPrompt}</p>
          <div className="action-row">
            <label className="btn-primary file-label">
              {t.chooseFile}
              <input
                type="file"
                accept="application/pdf,.pdf"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void loadDocumentSource(new FileDocumentSource(file));
                }}
              />
            </label>
            <button
              type="button"
              className="btn-secondary"
              data-testid="load-en-2col"
              disabled={Boolean(busy)}
              onClick={() => void loadFixture(en2ColFixtureUrl, 'synthetic-en-2col.pdf')}
            >
              EN 2-col
            </button>
            <button
              type="button"
              className="btn-secondary"
              data-testid="load-pt-2col"
              disabled={Boolean(busy)}
              onClick={() => void loadFixture(pt2ColFixtureUrl, 'synthetic-pt-2col.pdf')}
            >
              PT 2-col
            </button>
            <button
              type="button"
              className="btn-secondary"
              data-testid="load-en-3col"
              disabled={Boolean(busy)}
              onClick={() => void loadFixture(en3ColFixtureUrl, 'synthetic-en-3col.pdf')}
            >
              EN 3-col
            </button>
          </div>
          <p className="muted-small">{t.orFixture}</p>
        </section>

        <section className="card controls-card">
          <div className="action-row">
            <button
              type="button"
              className="btn-primary"
              data-testid="run-pdf"
              disabled={!pdfBytes || Boolean(busy)}
              onClick={() => void runPdfProof().catch((e) => setErrorMsg(String(e)))}
            >
              {busy === 'pdf' ? t.running : t.runPdf}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="run-heron"
              disabled={!pdfResult || Boolean(busy)}
              onClick={() => void runHeronProof().catch((e) => setErrorMsg(String(e)))}
            >
              {busy === 'heron' ? t.running : t.runHeron}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="run-tts"
              disabled={Boolean(busy)}
              onClick={() => void runTtsProof().catch((e) => setErrorMsg(String(e)))}
            >
              {busy === 'tts' ? t.running : t.runTts}
            </button>
            <button
              type="button"
              className="btn-secondary"
              data-testid="run-docling"
              disabled={!pdfResult || Boolean(busy)}
              onClick={() => void runDoclingEval().catch((e) => setErrorMsg(String(e)))}
            >
              {busy === 'docling' ? t.running : t.runDocling}
            </button>
            <button
              type="button"
              className="btn-secondary"
              data-testid="run-all"
              disabled={Boolean(busy)}
              onClick={() => void runAllProofs()}
            >
              {t.runAll}
            </button>
          </div>
          {statusLog && (
            <p className="status-line" data-testid="status-log" role="status">
              {statusLog}
            </p>
          )}
          {errorMsg && (
            <p className="error-line" data-testid="error-msg" role="alert">
              {errorMsg}
            </p>
          )}
        </section>

        {pdfResult && (
          <section className="card" data-testid="proof-pdf-result">
            <h2>{t.proof1Title}</h2>
            <dl className="metrics">
              <div><dt>Pages</dt><dd>{pdfResult.pageCount}</dd></div>
              <div><dt>Page size (pt)</dt><dd>{pdfResult.width.toFixed(0)} × {pdfResult.height.toFixed(0)}</dd></div>
              <div><dt>Raster (px)</dt><dd>{pdfResult.imageWidth} × {pdfResult.imageHeight}</dd></div>
              <div><dt>Text items</dt><dd>{pdfResult.textItems.length}</dd></div>
              <div><dt>Elapsed</dt><dd>{pdfResult.elapsedMs.toFixed(0)} ms</dd></div>
            </dl>
            <div className="canvas-wrap">
              <canvas ref={canvasRef} className="page-canvas" />
            </div>
          </section>
        )}

        {heronResult && (
          <section className="card" data-testid="proof-heron-result">
            <h2>{t.proof2Title}</h2>
            <dl className="metrics">
              <div><dt>Backend</dt><dd>{heronResult.actualBackend} ({heronResult.precision})</dd></div>
              <div><dt>Download</dt><dd>{formatMb(heronResult.downloadBytes)} ({heronResult.fromCache ? 'cache' : `${heronResult.downloadMs.toFixed(0)} ms`})</dd></div>
              <div><dt>Session init</dt><dd>{heronResult.sessionInitMs.toFixed(0)} ms</dd></div>
              <div><dt>Preprocess</dt><dd>{heronResult.preprocessMs.toFixed(0)} ms</dd></div>
              <div><dt>Inference</dt><dd>{heronResult.inferenceMs.toFixed(0)} ms</dd></div>
              <div><dt>Regions</dt><dd>{heronResult.regions.length}</dd></div>
            </dl>
            <ul className="region-list">
              {heronResult.regions.map((r, i) => (
                <li key={`${r.label}-${i}`}>
                  <strong>{i + 1}. {r.label}</strong> ({(r.score * 100).toFixed(1)}%) — [{r.bbox.x0.toFixed(0)}, {r.bbox.y0.toFixed(0)}, {r.bbox.x1.toFixed(0)}, {r.bbox.y1.toFixed(0)}]
                </li>
              ))}
            </ul>
          </section>
        )}

        {ttsResult && (
          <section className="card" data-testid="proof-tts-result">
            <h2>{t.proof3Title}</h2>
            <dl className="metrics">
              <div><dt>Backend</dt><dd>{ttsResult.actualBackend}</dd></div>
              <div><dt>Dtype</dt><dd>{ttsResult.dtypeDescription}</dd></div>
              <div><dt>Download</dt><dd>{formatMb(ttsResult.downloadBytes)}</dd></div>
              <div><dt>Load</dt><dd>{ttsResult.loadMs.toFixed(0)} ms</dd></div>
              <div><dt>TTFA (incl. load)</dt><dd>{ttsResult.timeToFirstAudioMs.toFixed(0)} ms</dd></div>
            </dl>
            <div className="tts-samples">
              {[ttsResult.pt, ttsResult.en].map((sample) => (
                <div key={sample.lang} className="tts-sample" data-testid={`tts-sample-${sample.lang}`}>
                  <p>
                    <strong>{sample.lang.toUpperCase()}</strong>: {sample.text}
                  </p>
                  <p className="muted-small">
                    Synth: {sample.synthMs.toFixed(0)} ms · Audio: {sample.audioDurationSec.toFixed(2)} s · RTF: {sample.rtf.toFixed(3)} · {sample.sampleRate} Hz
                  </p>
                  <audio controls src={sample.audioUrl} />
                </div>
              ))}
            </div>
          </section>
        )}

        {doclingResult && (
          <section className="card" data-testid="proof-docling-result">
            <h2>{t.doclingTitle}</h2>
            <dl className="metrics">
              <div><dt>Pages</dt><dd>{doclingResult.pageCount}</dd></div>
              <div><dt>Text-layer convert</dt><dd>{doclingResult.textLayerMs.toFixed(0)} ms</dd></div>
              <div><dt>DigitalConverter (p1)</dt><dd>{doclingResult.digitalMs.toFixed(0)} ms</dd></div>
            </dl>
            <h3>DigitalConverter Markdown (page 1)</h3>
            <pre className="code-preview">{doclingResult.digitalMarkdown}</pre>
            <h3>Pure Text-Layer Markdown</h3>
            <pre className="code-preview">{doclingResult.textLayerMarkdown.slice(0, 1200)}</pre>
          </section>
        )}
      </main>
    </div>
  );
}
