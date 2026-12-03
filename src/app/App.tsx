import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import en2ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-2col.pdf?url';
import en3ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-3col.pdf?url';
import pt2ColFixtureUrl from '../../fixtures/synthetic/synthetic-pt-2col.pdf?url';
import scannedFixtureUrl from '../../fixtures/synthetic/synthetic-scanned.pdf?url';
import { runIncrementalDocumentPipeline } from '../core/document-pipeline.ts';
import { RAPIDO_MODEL } from '../core/config.ts';
import { acceptedDocuments, documentExtension, importTextDocument, supportsDocument } from '../core/import-document.ts';
import { BufferDocumentSource, FileDocumentSource, type DocumentSource } from '../core/document-source.ts';
import { buildExportFilename } from '../core/export/audio-export-plan.ts';
import {
  exportReadingQueueAudio,
  type AudioExportProgress,
} from '../core/export/audio-exporter.ts';
import { HeronLayout } from '../core/layout/heron-layout.ts';
import { HeuristicLayout } from '../core/layout/heuristic-layout.ts';
import { docToMarkdown } from '../core/markdown.ts';
import {
  clearDownloadedModelCaches,
  inspectDownloadedModelCacheBytes,
  removeRetiredVoiceWeights,
} from '../core/model-cache.ts';
import {
  DownloadSpeedTracker,
  formatDurationHuman,
} from '../core/tts/adaptive-buffer.ts';
import { RapidoTtsEngine, resolveRapidoVoiceSpec } from '../core/tts/rapido-engine.ts';
import { buildReadingQueue } from '../core/tts/reading-queue.ts';
import { DEFAULT_SKIP_OPTIONS, type SkipOptions, type TtsEngine } from '../core/tts/types.ts';
import type { Doc, ExecutionBackend, LayoutAnalyzer, LayoutAnalyzerMode, OcrPages } from '../core/types.ts';
import {
  runBackgroundVisualSummaries,
  visualBlockKey,
} from '../core/visual/background-summarizer.ts';
import { CaptionOnlyVisualSummarizer } from '../core/visual/caption-summarizer.ts';
import type { VisualSummarizerId } from '../core/visual/types.ts';
import { VlmVisualSummarizer } from '../core/visual/vlm-summarizer.ts';
import { SynchronizedAudioPlayer, type PlayerSnapshot } from './audio-controller.ts';
import { ChromePromptVisualSummarizer } from './chrome-prompt-summarizer.ts';
import { AboutView } from './components/AboutView.tsx';
import { InfoTooltip } from './components/InfoTooltip.tsx';
import { LayoutView } from './components/LayoutView.tsx';
import { PlayerBar } from './components/PlayerBar.tsx';
import { ReaderView } from './components/ReaderView.tsx';
import {
  SidebarDrawer,
  type AudioExportScope,
  type ExportScopeSummary,
} from './components/SidebarDrawer.tsx';
import { UnifiedLoader } from './components/UnifiedLoader.tsx';
import { detectUiLang, getMessages, type AboutSectionId, type UiLang } from './i18n.ts';
import {
  clearSessionSnapshot,
  extractSessionMeta,
  loadSessionSnapshot,
  saveSessionSnapshot,
  saveSessionOcrPage,
  saveSessionCursor,
  type SavedSessionSnapshot,
  type SavedSessionMeta,
} from './session-recovery.ts';
import { ScreenWakeLockGuard } from './wake-lock.ts';
import {
  createAudioExportWorkerClient,
  createHeronWorkerClient,
  createPdfWorkerClient,
  createRapidoWorkerClient,
  createVlmWorkerClient,
} from './worker-clients.ts';

type ActiveView = 'reader' | 'layout' | 'about';
type VoicePrepState = 'idle' | 'pending' | 'running' | 'done' | 'skipped';

const PREFS_KEY = 'pdf-reader:prefs';
const PREFS_VERSION = 4;
type ReadingVoices = Record<Doc['language'], string>;

interface StoredPrefs {
  prefsVersion?: number;
  speed?: number;
  voice?: string;
  voices?: Partial<ReadingVoices>;
  fontSizePx?: number;
  theme?: 'light' | 'dark';
  uiLang?: UiLang;
  skipOptions?: SkipOptions;
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

function savePrefs(prefs: StoredPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const INITIAL_PLAYER_STATE: PlayerSnapshot = {
  status: 'idle',
  currentIndex: 0,
  totalSentences: 0,
  activeSentenceId: null,
  activeWord: null,
  activeTimingSource: null,
  speed: 1.0,
  elapsedSec: 0,
  remainingSec: 0,
  totalSec: 0,
  bufferedCount: 0,
  bufferedSec: 0,
  rebufferReadySec: 0,
  rebufferTargetSec: 0,
  effectiveGenSpeedX: null,
  measuredSingleWorkerRtf: null,
  prebufferCurrent: 0,
  prebufferTotal: 0,
  modelProgressText: null,
  modelDownloadPercent: null,
  error: null,
};

export function App() {
  const initialPrefs = useMemo(loadPrefs, []);

  const [uiLang, setUiLang] = useState<UiLang>(() => initialPrefs.uiLang ?? detectUiLang());
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () =>
      initialPrefs.theme ??
      (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  );
  const [fontSizePx, setFontSizePx] = useState<number>(initialPrefs.fontSizePx ?? 17);
  const [speed, setSpeed] = useState<number>(initialPrefs.speed ?? 1.0);
  const [voice, setVoice] = useState(() => resolveRapidoVoiceSpec(initialPrefs.voice ?? initialPrefs.voices?.pt).id);
  const [skipOptions, setSkipOptions] = useState<SkipOptions>(
    { ...DEFAULT_SKIP_OPTIONS, ...initialPrefs.skipOptions },
  );
  const prewarmedSourceIdRef = useRef<string | null>(null);
  const pendingRestore = useRef<Pick<SavedSessionSnapshot, 'sentenceIndex' | 'offsetSec' | 'scrollTop'> | null>(null);
  const lastOcrRef = useRef<{ source: DocumentSource; pages: OcrPages } | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const openedOnce = useRef(false);

  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [savedSession, setSavedSession] = useState<SavedSessionMeta | null>(null);

  const [analyzerMode, setAnalyzerMode] = useState<LayoutAnalyzerMode>('heron');
  const [backend, setBackend] = useState<ExecutionBackend>('wasm');
  const [webgpuSupported, setWebgpuSupported] = useState(false);
  const [webgpuInfo, setWebgpuInfo] = useState<string | null>(null);

  const [cacheBytes, setCacheBytes] = useState(0);
  const [rapidoCached, setRapidoCached] = useState(false);
  const [view, setView] = useState<ActiveView>('reader');
  const [previousView, setPreviousView] = useState<'reader' | 'layout'>('reader');
  const [aboutSection, setAboutSection] = useState<AboutSectionId | null>(null);
  const [aboutFocusNonce, setAboutFocusNonce] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [source, setSource] = useState<DocumentSource | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [docScanComplete, setDocScanComplete] = useState(false);
  const [scanPagesProgress, setScanPagesProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [voicePrepState, setVoicePrepState] = useState<VoicePrepState>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [fallbackWarning, setFallbackWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [playerState, setPlayerState] = useState<PlayerSnapshot>({
    ...INITIAL_PLAYER_STATE,
    speed: initialPrefs.speed ?? 1.0,
  });
  const [autoScroll, setAutoScroll] = useState(true);
  const [exportScope, setExportScope] = useState<AudioExportScope>('all');
  const [exportProgress, setExportProgress] = useState<AudioExportProgress | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [readyExportDownload, setReadyExportDownload] = useState<{
    url: string;
    filename: string;
    format: 'mp3' | 'wav';
  } | null>(null);

  const [vlmOptIn, setVlmOptIn] = useState(false);
  const [activeSummarizerId, setActiveSummarizerId] = useState<VisualSummarizerId>('caption-only');
  const [vlmProgressText, setVlmProgressText] = useState<string | null>(null);
  const [vlmDownloadPercent, setVlmDownloadPercent] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const summaryAbortRef = useRef<AbortController | null>(null);
  const pdfClientRef = useRef<ReturnType<typeof createPdfWorkerClient> | null>(null);
  const heronClientRef = useRef<ReturnType<typeof createHeronWorkerClient> | null>(null);
  const heronInitializedBackendRef = useRef<ExecutionBackend | null>(null);
  const playerRef = useRef<SynchronizedAudioPlayer | null>(null);
  const playerBackendRef = useRef<ExecutionBackend | null>(null);
  const chromeSummarizerRef = useRef<ChromePromptVisualSummarizer | null>(null);
  const vlmSummarizerRef = useRef<VlmVisualSummarizer | null>(null);
  const captionSummarizerRef = useRef<CaptionOnlyVisualSummarizer>(new CaptionOnlyVisualSummarizer());
  const summaryCacheRef = useRef<Map<string, string>>(new Map());
  const summaryAttemptedRef = useRef<Set<string>>(new Set());
  const anchorBlockIndexRef = useRef<number>(0);
  const docRef = useRef<Doc | null>(null);
  const activeSourceIdRef = useRef<string | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const wakeLockRef = useRef<ScreenWakeLockGuard | null>(null);
  const heronDownloadTrackerRef = useRef<DownloadSpeedTracker>(new DownloadSpeedTracker());
  const vlmDownloadTrackerRef = useRef<DownloadSpeedTracker>(new DownloadSpeedTracker());

  docRef.current = doc;
  activeSourceIdRef.current = source?.id ?? null;

  const t = getMessages(uiLang);

  // Persist ONLY small UI/playback preferences (zero document data in localStorage).
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = uiLang;
    savePrefs({
      prefsVersion: PREFS_VERSION,
      uiLang,
      speed,
      voice,
      fontSizePx,
      theme,
      skipOptions,
    });
  }, [fontSizePx, skipOptions, speed, theme, uiLang, voice]);

  // Close Reset confirmation dialog on Escape.
  useEffect(() => {
    if (!resetConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setResetConfirmOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resetConfirmOpen]);

  // Automatically keep the screen awake during offline audio exports & active playback.
  const isExportingAudio = Boolean(exportProgress);
  useEffect(() => {
    if (!wakeLockRef.current) {
      wakeLockRef.current = new ScreenWakeLockGuard((active) => setWakeLockActive(active));
    }
    const shouldKeepAwake = isExportingAudio || playerState.status === 'playing';
    void wakeLockRef.current.setActive(shouldKeepAwake);
  }, [isExportingAudio, playerState.status]);

  useEffect(() => {
    return () => {
      wakeLockRef.current?.dispose();
      wakeLockRef.current = null;
    };
  }, []);

  const refreshCacheInfo = useCallback(async () => {
    try {
      const info = await inspectDownloadedModelCacheBytes();
      setCacheBytes(info.totalBytes);
      setRapidoCached(info.entries.some(entry => new URL(entry.url).pathname.endsWith('/' + RAPIDO_MODEL.files.decoder)));
    } catch {
      setCacheBytes(0);
      setRapidoCached(false);
    }
  }, []);

  useEffect(() => {
    void removeRetiredVoiceWeights().then(refreshCacheInfo, refreshCacheInfo);
    const probeGpu = async () => {
      const nav = navigator as Navigator & {
        gpu?: {
          requestAdapter(): Promise<{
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
        const adapter = await nav.gpu.requestAdapter();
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

  const readingQueue = useMemo(() => {
    if (!doc || doc.isScanned) return [];
    return buildReadingQueue(doc, skipOptions);
  }, [doc, skipOptions]);

  const isDocumentReady = Boolean(source && doc && docScanComplete);
  const isPdf = !source || documentExtension(source.name) === 'pdf';
  const isUnifiedLoading = Boolean(source && !errorMessage && !isDocumentReady);
  const currentPageNumber =
    (readingQueue[playerState.currentIndex]?.pageIndex ?? 0) + 1;

  const exportSummary = useMemo<ExportScopeSummary>(() => {
    const totalPages = Math.max(1, doc?.pageCount ?? 1);
    const activePageIdx = Math.max(0, currentPageNumber - 1);
    const nextRangeEndIdx = Math.min(totalPages - 1, activePageIdx + 9);
    let allSec = 0;
    let pageSec = 0;
    let nextRangeSec = 0;
    let fromCurrentSec = 0;
    for (let i = 0; i < readingQueue.length; i++) {
      const item = readingQueue[i]!;
      const dur = item.estimatedDurationSec;
      allSec += dur;
      if (item.pageIndex === activePageIdx) pageSec += dur;
      if (item.pageIndex >= activePageIdx && item.pageIndex <= nextRangeEndIdx) {
        nextRangeSec += dur;
      }
      if (i >= playerState.currentIndex) fromCurrentSec += dur;
    }

    const navMem =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
        : undefined;
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    const exportWorkers = navMem !== undefined && navMem < 8 ? 1 : Math.min(2, Math.max(1, Math.floor(cores / 4)));
    const fallbackSingleRtf = backend === 'webgpu' ? 0.9 : 1.05;
    const singleRtf = playerState.measuredSingleWorkerRtf ?? fallbackSingleRtf;
    const effWorkers = 1 + Math.max(0, exportWorkers - 1) * 0.88;
    const estGen = (audioSec: number) =>
      audioSec > 0 ? Math.max(1, Math.round((audioSec * singleRtf * 1.05) / effWorkers)) : 0;

    return {
      totalPages,
      currentPage: currentPageNumber,
      nextRangeEndPage: nextRangeEndIdx + 1,
      allSec,
      pageSec,
      nextRangeSec,
      fromCurrentSec,
      allGenSec: estGen(allSec),
      pageGenSec: estGen(pageSec),
      nextRangeGenSec: estGen(nextRangeSec),
      fromCurrentGenSec: estGen(fromCurrentSec),
    };
  }, [
    backend,
    currentPageNumber,
    doc?.pageCount,
    playerState.currentIndex,
    playerState.measuredSingleWorkerRtf,
    readingQueue,
    voice,
  ]);

  // Keep current reading block index updated for ahead-of-reading background summarization.
  useEffect(() => {
    if (!doc) {
      anchorBlockIndexRef.current = 0;
      return;
    }
    const activeItem = readingQueue[playerState.currentIndex];
    if (!activeItem) {
      anchorBlockIndexRef.current = 0;
      return;
    }
    const bIdx = doc.blocks.findIndex((b) => b.id === activeItem.blockId);
    anchorBlockIndexRef.current = bIdx >= 0 ? bIdx : 0;
  }, [doc, playerState.currentIndex, readingQueue]);

  // Stable trigger keyed by document source, language, and discovered visual keys.
  const visualSummaryTrigger = useMemo(() => {
    if (!doc || doc.isScanned) return '';
    const visualKeys = doc.blocks
      .filter((b) => b.type === 'table' || b.type === 'figure')
      .map((b) => visualBlockKey(b))
      .join('|');
    return `${source?.id ?? ''}:${doc.language}:${visualKeys}`;
  }, [doc, source?.id]);

  // Run background visual summarization only after upfront document + audio loading completes.
  useEffect(() => {
    const activeDoc = docRef.current;
    if (
      !isDocumentReady ||
      !visualSummaryTrigger ||
      !activeDoc ||
      activeDoc.isScanned ||
      skipOptions.visualsMode !== 'summary'
    ) {
      return;
    }
    const hasPendingVisuals = activeDoc.blocks.some(
      (b) =>
        (b.type === 'table' || b.type === 'figure') &&
        !b.summary &&
        !summaryAttemptedRef.current.has(visualBlockKey(b)),
    );
    if (!hasPendingVisuals) return;

    summaryAbortRef.current?.abort();
    const controller = new AbortController();
    summaryAbortRef.current = controller;

    if (!chromeSummarizerRef.current) {
      chromeSummarizerRef.current = new ChromePromptVisualSummarizer();
    }
    if (!vlmSummarizerRef.current) {
      vlmSummarizerRef.current = new VlmVisualSummarizer(() => createVlmWorkerClient(), backend);
    }
    vlmSummarizerRef.current.setBackend(backend);
    vlmSummarizerRef.current.setEnabled(vlmOptIn);

    const candidates = [
      chromeSummarizerRef.current,
      vlmSummarizerRef.current,
      captionSummarizerRef.current,
    ];

    vlmDownloadTrackerRef.current.reset();

    void runBackgroundVisualSummaries(
      () => docRef.current,
      candidates,
      () => anchorBlockIndexRef.current,
      summaryAttemptedRef.current,
      {
        onSummarizerSelected: (id) => {
          if (!controller.signal.aborted) {
            setActiveSummarizerId(id);
          }
        },
        onModelProgress: (p) => {
          if (controller.signal.aborted) return;
          if (p.loadedBytes && p.totalBytes) {
            const snap = vlmDownloadTrackerRef.current.update(p.loadedBytes, p.totalBytes);
            setVlmDownloadPercent(snap.percent);
            const parts = [`${snap.percent}%`];
            if (snap.mbPerSec !== null && snap.mbPerSec > 0) {
              parts.push(`${snap.mbPerSec.toFixed(1)} MB/s`);
              if (snap.etaSec !== null && snap.etaSec > 0) {
                parts.push(`~${formatDurationHuman(snap.etaSec)}`);
              }
            }
            setVlmProgressText(
              `Qwen3.5-0.8B: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${parts.join(' · ')})`,
            );
          } else if (p.detail) {
            setVlmProgressText(`Qwen3.5-0.8B: ${p.stage} ${p.detail}`);
          }
        },
        onModelReady: () => {
          if (controller.signal.aborted) return;
          setVlmProgressText(null);
          setVlmDownloadPercent(null);
          void refreshCacheInfo();
        },
        onBlockSummarized: (blockId, blockKey, summary) => {
          if (controller.signal.aborted) return;
          summaryCacheRef.current.set(blockKey, summary);
          setVlmProgressText(null);
          setVlmDownloadPercent(null);
          void refreshCacheInfo();
          setDoc((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              blocks: prev.blocks.map((b) =>
                visualBlockKey(b) === blockKey || b.id === blockId ? { ...b, summary } : b,
              ),
            };
          });
        },
        onError: (err) => {
          if (controller.signal.aborted) return;
          setVlmProgressText(null);
          setVlmDownloadPercent(null);
          setActiveSummarizerId('caption-only');
          console.warn('Visual summarization error:', err);
          if (vlmOptIn) {
            setVlmOptIn(false);
            setFallbackWarning(`VLM: ${err.message}`);
          }
        },
      },
      controller.signal,
    ).finally(() => {
      if (!controller.signal.aborted) {
        setVlmProgressText(null);
        setVlmDownloadPercent(null);
      }
    });

    return () => {
      controller.abort();
    };
  }, [backend, isDocumentReady, refreshCacheInfo, skipOptions.visualsMode, visualSummaryTrigger, vlmOptIn]);

  const ensurePlayer = useCallback((): SynchronizedAudioPlayer => {
    if (playerRef.current && playerBackendRef.current === backend) {
      return playerRef.current;
    }
    playerRef.current?.dispose();
    const engine = new RapidoTtsEngine(createRapidoWorkerClient, backend);
    const nextPlayer = new SynchronizedAudioPlayer(engine, { onStateChange: setPlayerState });
    nextPlayer.setSpeed(speed);
    nextPlayer.setAutoScroll(autoScroll);
    playerRef.current = nextPlayer;
    playerBackendRef.current = backend;
    return nextPlayer;
  }, [autoScroll, backend, speed]);

  useEffect(() => {
    if (playerState.status === 'playing') void refreshCacheInfo();
  }, [playerState.status, refreshCacheInfo]);

  useEffect(() => {
    if (!isDocumentReady || !doc || !pendingRestore.current) return;
    const cursor = pendingRestore.current;
    pendingRestore.current = null;
    if (readingQueue.length) {
      const p = ensurePlayer();
      p.setQueue(readingQueue, 'pt', voice);
      p.setSpeed(speed);
      p.restoreIndex(cursor.sentenceIndex, cursor.offsetSec, cursor.scrollTop === undefined);
    }
    if (mainScrollRef.current && cursor.scrollTop !== undefined) mainScrollRef.current.scrollTop = cursor.scrollTop;
  }, [doc, ensurePlayer, isDocumentReady, readingQueue, speed, voice]);

  // If the scanned document has no speakable text, skip voice prewarm.
  useEffect(() => {
    if (!source || !doc) return;
    if (
      voicePrepState === 'pending' &&
      (doc.isScanned || (docScanComplete && readingQueue.length === 0))
    ) {
      setVoicePrepState('skipped');
    }
  }, [doc, docScanComplete, readingQueue.length, source, voicePrepState]);

  // Unified loading Stages 2 & 3: once ALL document pages are extracted (Stage 1 complete),
  // load the local neural voice model and pre-synthesize the initial audio buffer without
  // fighting PDF.js or Heron for CPU/RAM.
  useEffect(() => {
    if (!source || !doc || !docScanComplete || doc.isScanned || readingQueue.length === 0) return;
    if (voicePrepState !== 'pending') return;
    if (prewarmedSourceIdRef.current === source.id) return;

    const capturedSourceId = source.id;
    prewarmedSourceIdRef.current = capturedSourceId;
    setVoicePrepState('running');

    const p = ensurePlayer();
    p.setQueue(readingQueue, 'pt', voice);
    p.setSpeed(speed);
    void p.prewarm().finally(() => {
      if (activeSourceIdRef.current === capturedSourceId) {
        setVoicePrepState('done');
        void refreshCacheInfo();
      }
    });
  }, [
    doc,
    docScanComplete,
    ensurePlayer,
    readingQueue,
    refreshCacheInfo,
    source,
    speed,
    voice,
    voicePrepState,
  ]);

  useEffect(() => {
    if (!doc || !docScanComplete || doc.isScanned) return;
    if (playerRef.current) {
      playerRef.current.setQueue(readingQueue, 'pt', voice);
    } else {
      setPlayerState((prev) => ({
        ...prev,
        totalSentences: readingQueue.length,
        currentIndex: Math.min(prev.currentIndex, Math.max(0, readingQueue.length - 1)),
        activeSentenceId: readingQueue[0]?.sentenceId ?? null,
      }));
    }
  }, [doc, docScanComplete, readingQueue, voice]);

  useEffect(() => {
    playerRef.current?.setAutoScroll(autoScroll);
  }, [autoScroll]);

  // Pause auto-scroll immediately when the user scrolls manually via wheel or touch.
  useEffect(() => {
    if (!isDocumentReady || !doc || view !== 'reader') return;
    const onManualScroll = () => {
      if (playerState.status === 'playing' || playerState.status === 'buffering') {
        setAutoScroll(false);
      }
    };
    window.addEventListener('wheel', onManualScroll, { passive: true });
    window.addEventListener('touchmove', onManualScroll, { passive: true });
    return () => {
      window.removeEventListener('wheel', onManualScroll);
      window.removeEventListener('touchmove', onManualScroll);
    };
  }, [doc, isDocumentReady, playerState.status, view]);

  const terminatePdfWorker = useCallback(() => {
    pdfClientRef.current?.terminate();
    pdfClientRef.current = null;
  }, []);

  const terminateHeronWorker = useCallback(() => {
    heronClientRef.current?.terminate();
    heronClientRef.current = null;
    heronInitializedBackendRef.current = null;
  }, []);

  const disposePlayer = useCallback(() => {
    playerRef.current?.dispose();
    playerRef.current = null;
    playerBackendRef.current = null;
  }, []);

  const clearReadyExportDownload = useCallback(() => {
    setReadyExportDownload((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      exportAbortRef.current?.abort();
      summaryAbortRef.current?.abort();
      terminatePdfWorker();
      terminateHeronWorker();
      disposePlayer();
      chromeSummarizerRef.current?.dispose();
      vlmSummarizerRef.current?.dispose();
    };
  }, [disposePlayer, terminateHeronWorker, terminatePdfWorker]);

  useEffect(() => {
    return () => {
      if (readyExportDownload) {
        URL.revokeObjectURL(readyExportDownload.url);
      }
    };
  }, [readyExportDownload]);

  const handleOpenAbout = useCallback(
    (section?: AboutSectionId) => {
      if (view !== 'about') {
        setPreviousView(view);
      }
      setAboutSection(section ?? 'about-overview');
      setAboutFocusNonce((n) => n + 1);
      setView('about');
      if (!section && mainScrollRef.current) {
        mainScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [view],
  );

  const handleCloseAbout = useCallback(() => {
    setView(previousView);
  }, [previousView]);

  const handleSpeedChange = useCallback((nextSpeed: number) => {
    const clamped = Math.round(Math.max(0.5, Math.min(4.0, nextSpeed)) * 10) / 10;
    setSpeed(clamped);
    playerRef.current?.setSpeed(clamped);
    setPlayerState((prev) => ({ ...prev, speed: clamped }));
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!isDocumentReady || !doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, 'pt', voice);
    p.setSpeed(speed);
    void p.togglePlayPause();
  }, [doc, ensurePlayer, isDocumentReady, readingQueue, speed, voice]);

  const handleSelectSentence = useCallback(
    (sentenceId: string) => {
      if (!isDocumentReady || !doc || doc.isScanned || readingQueue.length === 0) return;
      const p = ensurePlayer();
      p.setQueue(readingQueue, 'pt', voice);
      p.setSpeed(speed);
      void p.playSentenceById(sentenceId);
    },
    [doc, ensurePlayer, isDocumentReady, readingQueue, speed, voice],
  );

  const handleSeekIndex = useCallback(
    (index: number) => {
      if (!isDocumentReady || !doc || doc.isScanned || readingQueue.length === 0) return;
      const p = ensurePlayer();
      p.setQueue(readingQueue, 'pt', voice);
      p.setSpeed(speed);
      void p.playFromIndex(index);
    },
    [doc, ensurePlayer, isDocumentReady, readingQueue, speed, voice],
  );

  const handlePrevSentence = useCallback(() => {
    if (!isDocumentReady || !doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, 'pt', voice);
    void p.prevSentence();
  }, [doc, ensurePlayer, isDocumentReady, readingQueue, voice]);

  const handleNextSentence = useCallback(() => {
    if (!isDocumentReady || !doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, 'pt', voice);
    void p.nextSentence();
  }, [doc, ensurePlayer, isDocumentReady, readingQueue, voice]);

  // Global keyboard shortcuts (active only when document is fully ready & reading).
  useEffect(() => {
    if (!isDocumentReady || !doc || doc.isScanned || view === 'about') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrevSentence();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNextSentence();
      } else if (e.key === '[') {
        e.preventDefault();
        handleSpeedChange(speed - 0.1);
      } else if (e.key === ']') {
        e.preventDefault();
        handleSpeedChange(speed + 0.1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    doc,
    handleNextSentence,
    handlePrevSentence,
    handleSpeedChange,
    handleTogglePlay,
    isDocumentReady,
    speed,
    view,
  ]);

  const persistCursor = useCallback((autoResume = true) => {
    const sessionId = sessionIdRef.current;
    if (!sessionId || !isDocumentReady || !doc || pendingRestore.current) return;
    const position = playerRef.current?.getPosition() ?? { sentenceIndex: 0, offsetSec: 0 };
    saveSessionCursor({
      sessionId, ...position, autoResume,
      scrollTop: mainScrollRef.current?.scrollTop ?? 0,
      totalSentences: readingQueue.length,
      pageNumber: (readingQueue[position.sentenceIndex]?.pageIndex ?? 0) + 1,
      totalPages: doc.pageCount,
    });
  }, [doc, isDocumentReady, readingQueue]);

  useEffect(() => {
    if (isDocumentReady && view === 'reader') persistCursor();
  }, [isDocumentReady, persistCursor, playerState.currentIndex, playerState.status, view]);

  useEffect(() => {
    if (!isDocumentReady || view !== 'reader') return;
    const save = () => persistCursor();
    const onHidden = () => { if (document.hidden) save(); };
    const timer = window.setInterval(save, 1500);
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [isDocumentReady, persistCursor, view]);

  const openDocument = useCallback(
    async (
      nextSource: DocumentSource,
      requestedAnalyzer: LayoutAnalyzerMode = analyzerMode,
      requestedBackend: ExecutionBackend = backend,
      recovered?: SavedSessionSnapshot,
    ) => {
      if (!supportsDocument(nextSource.name)) {
        setErrorMessage(t.unsupportedDocument);
        return;
      }
      openedOnce.current = true;
      sessionIdRef.current = null;
      pendingRestore.current = recovered ? { sentenceIndex: recovered.sentenceIndex, offsetSec: recovered.offsetSec, scrollTop: recovered.scrollTop } : null;
      const pdfInput = documentExtension(nextSource.name) === 'pdf';
      const hadInFlightExtraction = Boolean(abortRef.current && !abortRef.current.signal.aborted);
      abortRef.current?.abort();
      summaryAbortRef.current?.abort();
      if (hadInFlightExtraction) {
        terminatePdfWorker();
      }
      playerRef.current?.clearDocumentAudio();
      summaryCacheRef.current.clear();
      summaryAttemptedRef.current.clear();
      prewarmedSourceIdRef.current = null;
      setResetConfirmOpen(false);

      const controller = new AbortController();
      abortRef.current = controller;

      const shouldPrewarmVoice = (pdfInput && requestedAnalyzer === 'heron') || rapidoCached;

      setDrawerOpen(false);
      setSource(nextSource);
      setDoc(null);
      setView('reader');
      setPreviousView('reader');
      setAutoScroll(true);
      setErrorMessage(null);
      setFallbackWarning(null);
      setDownloadPercent(null);
      setDocScanComplete(false);
      setScanPagesProgress(null);
      setVoicePrepState(shouldPrewarmVoice ? 'pending' : 'skipped');
      setStatusMessage('');
      setExportNotice(null);
      clearReadyExportDownload();
      setPlayerState({ ...INITIAL_PLAYER_STATE, speed });

      const ocrPages = recovered?.ocrPages ?? (lastOcrRef.current?.source === nextSource ? lastOcrRef.current.pages : {});
      const sessionId = recovered?.sessionId ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
      const failedOcrPages: number[] = [];
      lastOcrRef.current = pdfInput ? { source: nextSource, pages: ocrPages } : null;

      try {
        // Read bytes once so both PDF extraction and local misclick-recovery snapshot share them.
        const rawBytes = await nextSource.readBytes();
        if (controller.signal.aborted) return;
        let fileSave: Promise<boolean> | undefined = recovered ? Promise.resolve(true) : undefined;
        let checkpointFailed = false;
        const activateSession = (totalPages: number, totalSentences: number) => {
          sessionIdRef.current = sessionId;
          saveSessionCursor({
            sessionId, autoResume: true, totalPages, totalSentences,
            sentenceIndex: recovered?.sentenceIndex ?? 0, offsetSec: recovered?.offsetSec ?? 0,
            scrollTop: recovered?.scrollTop, pageNumber: recovered?.pageNumber ?? 1,
          }, true);
        };
        if (recovered) activateSession(recovered.totalPages, recovered.totalSentences);
        const persistFile = async (totalPages: number, totalSentences: number) => {
          const saved = await saveSessionSnapshot({
            sessionId, name: nextSource.name, size: rawBytes.byteLength,
            pdfBytes: rawBytes.buffer instanceof ArrayBuffer && rawBytes.byteLength === rawBytes.buffer.byteLength
              ? rawBytes.buffer : rawBytes.slice().buffer,
            ocrPages, totalPages, totalSentences, analyzerMode: requestedAnalyzer,
            sentenceIndex: recovered?.sentenceIndex ?? 0, pageNumber: recovered?.pageNumber ?? 1,
            offsetSec: recovered?.offsetSec, scrollTop: recovered?.scrollTop, savedAt: Date.now(),
          }, controller.signal);
          if (saved && !controller.signal.aborted) activateSession(totalPages, totalSentences);
          return saved;
        };
        let finalDoc: Doc;
        if (pdfInput) {
          const pdfClient = pdfClientRef.current ?? createPdfWorkerClient();
          pdfClientRef.current = pdfClient;
          const workingSource = new BufferDocumentSource(nextSource.name, rawBytes, nextSource.id);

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
                setStatusMessage(t.loadingHeronStatus(requestedBackend));
                heronDownloadTrackerRef.current.reset();
                const initRes = await heronClient.init(requestedBackend, (p) => {
                  if (p.loadedBytes && p.totalBytes) {
                    const snap = heronDownloadTrackerRef.current.update(p.loadedBytes, p.totalBytes);
                    setDownloadPercent(snap.percent);
                    const speedParts = [`${snap.percent}%`];
                    if (snap.mbPerSec !== null && snap.mbPerSec > 0) {
                      speedParts.push(`${snap.mbPerSec.toFixed(1)} MB/s`);
                      if (snap.etaSec !== null && snap.etaSec > 0) {
                        speedParts.push(`~${formatDurationHuman(snap.etaSec)}`);
                      }
                    }
                    setStatusMessage(
                      `Heron: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${speedParts.join(' · ')})`,
                    );
                  } else if (p.detail) {
                    setDownloadPercent(null);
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

          finalDoc = await runIncrementalDocumentPipeline(
            workingSource,
            pdfClient,
            analyzer,
            {
              onPageReady: (partialDoc) => {
                if (!controller.signal.aborted) {
                  setDoc(() => {
                    if (summaryCacheRef.current.size === 0) return partialDoc;
                    return {
                      ...partialDoc,
                      blocks: partialDoc.blocks.map((b) => {
                        const existing = summaryCacheRef.current.get(visualBlockKey(b));
                        return existing ? { ...b, summary: existing } : b;
                      }),
                    };
                  });
                }
              },
              onPageProgress: (done, total) => {
                if (!controller.signal.aborted) {
                  setScanPagesProgress({ done, total });
                }
              },
              onStatus: (msg) => {
                if (!controller.signal.aborted) {
                  setStatusMessage(msg);
                }
              },
            },
            {
              renderScale: 2.0,
              includePagePng: true,
              deferFinalAssembly: true,
              ocr: {
                pages: ocrPages,
                onProgress: (page, total, percent) => {
                  if (controller.signal.aborted) return;
                  fileSave ??= persistFile(total, 0);
                  setStatusMessage(t.ocrProgress(page, total, percent));
                },
                onRecognized: async (page, items) => {
                  if (!(await fileSave)) return;
                  const saved = await saveSessionOcrPage(sessionId, page, items, controller.signal);
                  if (!saved) checkpointFailed = true;
                },
                onError: page => failedOcrPages.push(page),
              },
              signal: controller.signal,
            },
          );
        } else {
          finalDoc = await importTextDocument(nextSource.name, rawBytes, controller.signal);
          if (controller.signal.aborted) return;
          setDoc(finalDoc);
        }

        if (!controller.signal.aborted) {
          // Default to full-document export for offline/flight audiobook listening;
          // page & next-10-pages slices remain one click away in the side drawer.
          setExportScope('all');
          const totalSentences = buildReadingQueue(finalDoc, skipOptions).length;
          let saved = await fileSave;
          if (!saved || checkpointFailed) saved = await persistFile(finalDoc.pageCount, totalSentences);
          if (controller.signal.aborted) return;
          if (!saved) setFallbackWarning(t.sessionSaveFailed);
          if (failedOcrPages.length) {
            setFallbackWarning(previous => [previous, t.ocrFailed(failedOcrPages.join(', '))].filter(Boolean).join(' '));
          }
          setDocScanComplete(true);
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
          setSource(null);
          setDoc(null);
          setErrorMessage(err instanceof Error ? err.message : String(err));
          setVoicePrepState('skipped');
          terminatePdfWorker();
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setDownloadPercent(null);
          setStatusMessage('');
          // A failed Tesseract initialization can leave its nested worker alive.
          if (failedOcrPages.length) terminatePdfWorker();
        }
      }
    },
    [
      analyzerMode,
      backend,
      rapidoCached,
      clearReadyExportDownload,
      refreshCacheInfo,
      skipOptions,
      speed,
      t.ocrProgress,
      t.ocrFailed,
      t.unsupportedDocument,
      t.sessionSaveFailed,
      t.heronFallbackNotice,
      t.loadingHeronStatus,
      terminateHeronWorker,
      terminatePdfWorker,
    ],
  );

  const handleCloseDocument = useCallback(
    (keepLocalBackup = false) => {
      const hadInFlightExtraction = Boolean(abortRef.current && !abortRef.current.signal.aborted);
      abortRef.current?.abort();
      abortRef.current = null;
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      summaryAbortRef.current?.abort();
      summaryAbortRef.current = null;
      if (hadInFlightExtraction) {
        terminatePdfWorker();
      } else {
        void pdfClientRef.current?.close();
      }
      playerRef.current?.clearDocumentAudio();
      summaryCacheRef.current.clear();
      summaryAttemptedRef.current.clear();
      prewarmedSourceIdRef.current = null;
      pendingRestore.current = null;
      lastOcrRef.current = null;
      const closedSessionId = sessionIdRef.current;
      sessionIdRef.current = null;
      setResetConfirmOpen(false);

      if (keepLocalBackup) {
        void loadSessionSnapshot().then((snap) => {
          setSavedSession(snap ? extractSessionMeta(snap) : null);
        });
      } else {
        void clearSessionSnapshot(closedSessionId);
        setSavedSession(null);
      }

      setSource(null);
      setDoc(null);
      setDocScanComplete(false);
      setScanPagesProgress(null);
      setVoicePrepState('idle');
      setStatusMessage('');
      setDownloadPercent(null);
      setFallbackWarning(null);
      setErrorMessage(null);
      setExportProgress(null);
      setExportNotice(null);
      clearReadyExportDownload();
      setVlmProgressText(null);
      setVlmDownloadPercent(null);
      setDrawerOpen(false);
      setView('reader');
      setPreviousView('reader');
      setCopied(false);
      setAutoScroll(true);
      setPlayerState({ ...INITIAL_PLAYER_STATE, speed });
    },
    [clearReadyExportDownload, speed, terminatePdfWorker],
  );

  const handleConfirmReset = useCallback(() => {
    persistCursor(false);
    handleCloseDocument(true);
  }, [handleCloseDocument, persistCursor]);

  const restoreSnapshot = (snap: SavedSessionSnapshot) => {
    setAnalyzerMode(snap.analyzerMode);
    return openDocument(new BufferDocumentSource(snap.name, new Uint8Array(snap.pdfBytes)), snap.analyzerMode, backend, snap);
  };
  const restoreRef = useRef(restoreSnapshot);
  restoreRef.current = restoreSnapshot;
  useEffect(() => {
    let cancelled = false;
    void loadSessionSnapshot().then(snap => {
      if (cancelled || openedOnce.current || !snap) return;
      setSavedSession(extractSessionMeta(snap));
      if (snap.autoResume !== false) void restoreRef.current(snap);
    });
    return () => { cancelled = true; };
  }, []);

  const handleRestoreSession = async () => {
    const snap = await loadSessionSnapshot();
    if (snap) await restoreSnapshot(snap);
    else setSavedSession(null);
  };

  const handleDiscardSession = useCallback(async () => {
    await clearSessionSnapshot();
    setSavedSession(null);
  }, []);

  const handleEnableVisualAi = useCallback(() => {
    summaryAttemptedRef.current.clear();
    setSkipOptions((prev) =>
      prev.visualsMode === 'summary' ? prev : { ...prev, visualsMode: 'summary' },
    );
    setVlmOptIn(true);
  }, []);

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
      if (file) {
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

  const triggerEphemeralDownload = useCallback((blob: Blob, filename: string, keepUrl = false): string => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (!keepUrl) {
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return url;
  }, []);

  const handleDownloadMarkdown = useCallback(() => {
    if (!doc || !source) return;
    const md = docToMarkdown(doc);
    const filename = buildExportFilename(source.name, 'md');
    triggerEphemeralDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), filename);
  }, [doc, source, triggerEphemeralDownload]);

  const handleCancelAudioExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  const handleDownloadAudio = useCallback(async () => {
    if (!isDocumentReady || !doc || !source || doc.isScanned || readingQueue.length === 0) return;
    if (exportAbortRef.current) return;

    const activePageIdx = readingQueue[playerState.currentIndex]?.pageIndex ?? 0;
    let targetQueue = readingQueue;
    let exportBaseName = source.name;

    if (exportScope === 'page') {
      const pageSlice = readingQueue.filter((item) => item.pageIndex === activePageIdx);
      if (pageSlice.length > 0) {
        targetQueue = pageSlice;
        exportBaseName = source.name.replace(/\.[^.]+$/, '') + `-p${activePageIdx + 1}.${documentExtension(source.name)}`;
      }
    } else if (exportScope === 'next-10') {
      const endPageIdx = Math.min(doc.pageCount - 1, activePageIdx + 9);
      const rangeSlice = readingQueue.filter(
        (item) => item.pageIndex >= activePageIdx && item.pageIndex <= endPageIdx,
      );
      if (rangeSlice.length > 0) {
        targetQueue = rangeSlice;
        exportBaseName =
          source.name.replace(/\.[^.]+$/, '') +
          `-p${activePageIdx + 1}-${endPageIdx + 1}.${documentExtension(source.name)}`;
      }
    } else if (exportScope === 'from-current' && playerState.currentIndex > 0) {
      const restSlice = readingQueue.slice(playerState.currentIndex);
      if (restSlice.length > 0) {
        targetQueue = restSlice;
        exportBaseName = source.name.replace(/\.[^.]+$/, '') + `-s${playerState.currentIndex + 1}.${documentExtension(source.name)}`;
      }
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setErrorMessage(null);
    setExportNotice(null);
    clearReadyExportDownload();

    const player = ensurePlayer();
    player.pause();
    const encoder = createAudioExportWorkerClient();

    // Use a dedicated ephemeral WASM export worker pool isolated from the live playback
    // engine so export and playback NEVER cancel or deadlock each other, while reading
    // cached model weights from Browser Cache Storage with 0 extra network bytes.
    const uncachedCount = targetQueue.reduce(
      (acc, q) => acc + (player.getCachedClip(q.sentenceId, q.spokenText) ? 0 : 1),
      0,
    );
    const navMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const cores = navigator.hardwareConcurrency || 4;
    const targetPoolSize = navMem !== undefined && navMem < 8 ? 1 : Math.min(2, Math.max(1, Math.floor(cores / 4)));
    const actualPoolSize =
      uncachedCount <= 1 ? 1 : Math.min(targetPoolSize, Math.max(1, Math.ceil(uncachedCount / 2)));

    const createExportEngine = (): TtsEngine =>
      new RapidoTtsEngine(createRapidoWorkerClient, 'wasm', 1);

    const exportPrimary = createExportEngine();
    const extraEngines: TtsEngine[] = [];
    for (let i = 1; i < actualPoolSize; i++) {
      extraEngines.push(createExportEngine());
    }

    try {
      const result = await exportReadingQueueAudio({
        queue: targetQueue,
        lang: 'pt',
        voice,
        engine: exportPrimary,
        extraEngines,
        encoder,
        getCachedClip: (id, text) => player.getCachedClip(id, text),
        batchMaxChars: 165,
        isPlaybackActive: () => playerRef.current?.isPlayingOrBuffering() ?? false,
        preferMp3: true,
        signal: controller.signal,
        onProgress: (p) => {
          if (!controller.signal.aborted) {
            setExportProgress(p);
          }
        },
      });

      const filename = buildExportFilename(exportBaseName, result.format);
      const blob = new Blob([result.audioBuffer], { type: result.mimeType });
      const persistentUrl = triggerEphemeralDownload(blob, filename, true);
      setReadyExportDownload({ url: persistentUrl, filename, format: result.format });
      void refreshCacheInfo();
      setExportNotice(
        result.format === 'wav' && result.fallbackReason
          ? `${t.exportAudioWavFallback} (${result.durationSec.toFixed(1)} s)`
          : t.exportAudioDone(result.format, result.durationSec),
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    } finally {
      exportPrimary.dispose();
      for (const h of extraEngines) {
        h.dispose();
      }
      encoder.terminate();
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
        setExportProgress(null);
      }
    }
  }, [
    doc,
    ensurePlayer,
    exportScope,
    isDocumentReady,
    playerState.currentIndex,
    readingQueue,
    refreshCacheInfo,
    source,
    t,
    triggerEphemeralDownload,
    voice,
  ]);

  const handleClearModels = useCallback(async () => {
    terminateHeronWorker();
    disposePlayer();
    vlmSummarizerRef.current?.dispose();
    setVlmOptIn(false);
    await clearDownloadedModelCaches();
    await refreshCacheInfo();
    setStatusMessage(t.modelsCleared);
  }, [disposePlayer, refreshCacheInfo, t.modelsCleared, terminateHeronWorker]);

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
      disposePlayer();
      if (source && isPdf && analyzerMode === 'heron') {
        void openDocument(source, analyzerMode, nextBackend);
      }
    },
    [analyzerMode, disposePlayer, isPdf, openDocument, source],
  );

  const voiceEngineLoaded = Boolean(
    voicePrepState === 'done' ||
      (voicePrepState === 'running' && playerRef.current?.getEngine().isLoaded?.(voice)),
  );
  const voiceModelActive = docScanComplete && voicePrepState === 'running' && !voiceEngineLoaded;
  const audioBufferActive = docScanComplete && voicePrepState === 'running' && voiceEngineLoaded;

  // Upfront 3-stage unified loader progress:
  // Stage 1 (0–40%): Full document scan & layout
  // Stage 2 (40–75%): Neural voice model download / init
  // Stage 3 (75–100%): Initial audio buffer pre-generation
  const unifiedOverallPercent = useMemo<number | null>(() => {
    if (!isUnifiedLoading) return null;
    const voiceExpected = voicePrepState !== 'skipped';

    let scanFrac = 0;
    if (docScanComplete) {
      scanFrac = 1;
    } else if (scanPagesProgress && scanPagesProgress.total > 0) {
      scanFrac = Math.min(0.98, scanPagesProgress.done / scanPagesProgress.total);
    } else if (doc && doc.pageCount > 0) {
      scanFrac = Math.min(0.98, doc.processedPages / doc.pageCount);
    } else if (downloadPercent !== null && downloadPercent > 0) {
      scanFrac = (downloadPercent / 100) * 0.25;
    }

    if (!voiceExpected) {
      const pct = Math.round(scanFrac * 100);
      return pct > 0 ? Math.min(99, pct) : null;
    }

    let voiceModelFrac = 0;
    if (voiceEngineLoaded) {
      voiceModelFrac = 1;
    } else if (voiceModelActive) {
      if (playerState.modelDownloadPercent !== null && playerState.modelDownloadPercent > 0) {
        voiceModelFrac = (playerState.modelDownloadPercent / 100) * 0.9;
      } else {
        voiceModelFrac = 0.1;
      }
    }

    let bufferFrac = 0;
    if (voicePrepState === 'done') {
      bufferFrac = 1;
    } else if (audioBufferActive && playerState.prebufferTotal > 0) {
      bufferFrac = Math.min(0.95, playerState.prebufferCurrent / playerState.prebufferTotal);
    }

    const combined = Math.round(scanFrac * 40 + voiceModelFrac * 35 + bufferFrac * 25);
    return combined > 0 ? Math.min(99, combined) : null;
  }, [
    audioBufferActive,
    doc,
    docScanComplete,
    downloadPercent,
    isUnifiedLoading,
    playerState.modelDownloadPercent,
    playerState.prebufferCurrent,
    playerState.prebufferTotal,
    scanPagesProgress,
    voiceEngineLoaded,
    voiceModelActive,
    voicePrepState,
  ]);

  const scanDetailText =
    statusMessage ||
    (scanPagesProgress && scanPagesProgress.total > 0
      ? t.processingPages(scanPagesProgress.done, scanPagesProgress.total)
      : doc && doc.pageCount > 0
        ? t.processingPages(doc.processedPages, doc.pageCount)
        : t.noRegionsYet);

  const voiceModelDetailText =
    playerState.modelProgressText || t.loadingVoice;

  const audioBufferDetailText =
    playerState.prebufferTotal > 0
      ? t.preparingAudioStep(
          playerState.prebufferCurrent,
          playerState.prebufferTotal,
          playerState.bufferedSec,
        )
      : t.preparingAudio;

  // Post-ready secondary loading banner (only when switching to an uncached voice mid-reading).
  const showRuntimeVoiceBanner =
    isDocumentReady &&
    !exportProgress &&
    view !== 'about' &&
    playerState.status === 'loading-model';

  const exportBarPercent: number | null =
    exportProgress && !(exportProgress.phase === 'loading-model' && exportProgress.percent <= 0)
      ? exportProgress.percent
      : null;

  const showPlayer = Boolean(isDocumentReady && doc && !doc.isScanned && view !== 'about');

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="btn-ghost hamburger-btn"
            aria-label={t.openMenuAria}
            aria-expanded={drawerOpen}
            data-testid="menu-toggle"
            onClick={() => setDrawerOpen((o) => !o)}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M3 5.5h14M3 10h14M3 14.5h14"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <strong className="brand-title" title={source ? source.name : t.appTitle}>
            {source ? source.name : t.appTitle}
          </strong>
        </div>

        <div className="topbar-right">
          {view === 'about' ? (
            <button
              type="button"
              className="btn-secondary compact-btn"
              data-testid="topbar-about-back"
              onClick={handleCloseAbout}
            >
              ← {source ? t.aboutBackToReader : t.aboutBack}
            </button>
          ) : isDocumentReady && doc ? (
            <>
              <button
                type="button"
                className="btn-secondary reset-topbar-btn"
                aria-label={t.resetDocAria}
                title={t.resetDocAria}
                data-testid="topbar-reset-btn"
                onClick={() => setResetConfirmOpen(true)}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L3 6.2M3 2.8v3.4h3.4"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="reset-topbar-label">{t.resetDocBtn}</span>
              </button>
              <span
                className={`status-chip ${!docScanComplete && doc.processedPages < doc.pageCount ? 'status-chip-streaming' : ''}`}
                data-testid="doc-status"
              >
                {!docScanComplete && doc.processedPages < doc.pageCount ? (
                  <>
                    <span className="streaming-dot" aria-hidden="true" />
                    {t.streamingPagesChip(doc.processedPages, doc.pageCount, doc.language)}
                  </>
                ) : (
                  isPdf ? t.readyPages(doc.pageCount, doc.language, doc.analyzerUsed) : documentExtension(source?.name ?? '').toUpperCase()
                )}
              </span>
            </>
          ) : null}
        </div>
      </header>

      {exportProgress && (
        <div
          className="sticky-banner-wrap export-banner"
          data-testid="audio-export-banner"
          role="status"
        >
          <div className="sticky-banner-inner">
            <div className="export-banner-row">
              <span>
                {exportProgress.phase === 'loading-model'
                  ? `${t.loadingVoice}${exportProgress.detail ? ` (${exportProgress.detail})` : ''}`
                  : exportProgress.phase === 'finalizing'
                    ? t.exportingAudioFinalizing(exportProgress.format)
                    : t.exportingAudio(
                        exportProgress.current,
                        exportProgress.total,
                        exportProgress.format,
                        exportProgress.durationSec,
                        exportProgress.etaSec,
                      )}
                {wakeLockActive && (
                  <span className="wakelock-pill" data-testid="wakelock-badge">
                    🔒 {t.exportWakeLockBadge}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="btn-secondary compact-btn"
                data-testid="cancel-audio-export"
                onClick={handleCancelAudioExport}
              >
                {t.cancelExport}
              </button>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={exportBarPercent ?? undefined}
            >
              {exportBarPercent !== null ? (
                <div className="progress-fill" style={{ width: `${exportBarPercent}%` }} />
              ) : (
                <div className="progress-fill-indeterminate" />
              )}
            </div>
          </div>
        </div>
      )}

      {showRuntimeVoiceBanner && (
        <div className="sticky-banner-wrap" data-testid="progress-banner" role="status">
          <div className="sticky-banner-inner">
            <span>{playerState.modelProgressText || t.loadingVoice}</span>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={playerState.modelDownloadPercent ?? undefined}
            >
              {playerState.modelDownloadPercent !== null && playerState.modelDownloadPercent > 0 ? (
                <div
                  className="progress-fill"
                  style={{ width: `${playerState.modelDownloadPercent}%` }}
                />
              ) : (
                <div className="progress-fill-indeterminate" />
              )}
            </div>
          </div>
        </div>
      )}

      <SidebarDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        hasDocument={Boolean(source)}
        isPdf={isPdf}
        isDocumentReady={isDocumentReady}
        isScannedDoc={Boolean(doc?.isScanned)}
        isExportingAudio={Boolean(exportProgress)}
        hasReadingQueue={readingQueue.length > 0}
        exportScope={exportScope}
        exportSummary={exportSummary}
        view={view}
        copied={copied}
        analyzerMode={analyzerMode}
        backend={backend}
        fontSizePx={fontSizePx}
        voice={voice}
        theme={theme}
        uiLang={uiLang}
        activeSummarizerId={activeSummarizerId}
        vlmOptIn={vlmOptIn}
        cacheLabel={formatMb(cacheBytes)}
        messages={t}
        onSelectView={(nextView) => {
          setView(nextView);
          setPreviousView(nextView);
        }}
        onOpenAbout={handleOpenAbout}
        onCopyMarkdown={() => void handleCopyMarkdown()}
        onDownloadMarkdown={handleDownloadMarkdown}
        onExportScopeChange={setExportScope}
        onDownloadAudio={() => void handleDownloadAudio()}
        onCloseDocument={() => handleCloseDocument(false)}
        onAnalyzerChange={handleAnalyzerChange}
        onBackendChange={handleBackendChange}
        onFontSizeChange={setFontSizePx}
        onVoiceChange={setVoice}
        onThemeChange={setTheme}
        onUiLangChange={setUiLang}
        onToggleVlmOptIn={() => {
          const next = !vlmOptIn;
          summaryAttemptedRef.current.clear();
          setVlmOptIn(next);
          if (!next) {
            vlmSummarizerRef.current?.setEnabled(false);
            setActiveSummarizerId('caption-only');
          }
        }}
        onClearModels={() => void handleClearModels()}
      />

      <main ref={mainScrollRef} className="main-scroll">
        <div className={`main ${isUnifiedLoading && view !== 'about' ? 'main-centered' : ''}`}>
          {fallbackWarning && view !== 'about' && !isUnifiedLoading && (
            <div className="banner banner-warn" role="status">
              {fallbackWarning}
            </div>
          )}

          {errorMessage && view !== 'about' && (
            <div className="banner banner-error" data-testid="error-msg" role="alert">
              {errorMessage}
            </div>
          )}

          {exportNotice && !exportProgress && view !== 'about' && (
            <div className="banner banner-ok banner-ok-row" data-testid="audio-export-notice" role="status">
              <span>{exportNotice}</span>
              {readyExportDownload && (
                <a
                  href={readyExportDownload.url}
                  download={readyExportDownload.filename}
                  className="btn-secondary compact-btn"
                  data-testid="save-exported-audio-link"
                >
                  ⬇ {t.exportAudioSaveFile(readyExportDownload.format)}
                </a>
              )}
            </div>
          )}

          {vlmProgressText && view !== 'about' && !isUnifiedLoading && (
            <div className="banner banner-info" data-testid="vlm-progress-banner" role="status">
              <span>{vlmProgressText}</span>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={vlmDownloadPercent ?? undefined}
              >
                {vlmDownloadPercent !== null && vlmDownloadPercent > 0 ? (
                  <div className="progress-fill" style={{ width: `${vlmDownloadPercent}%` }} />
                ) : (
                  <div className="progress-fill-indeterminate" />
                )}
              </div>
            </div>
          )}

          {view === 'about' ? (
            <AboutView
              messages={t}
              hasOpenDocument={Boolean(source)}
              focusSection={aboutSection}
              focusNonce={aboutFocusNonce}
              onBack={handleCloseAbout}
            />
          ) : !source ? (
            <div className="empty-screen" data-testid="empty-screen">
              {savedSession && (
                <section className="card recovery-card" data-testid="session-recovery-card">
                  <div className="recovery-info">
                    <span className="recovery-title">{t.sessionRestoreTitle}</span>
                    <strong className="recovery-name" title={savedSession.name}>
                      {savedSession.name}
                    </strong>
                    <span className="muted-small">
                      {t.sessionRestoreMeta(
                        savedSession.pageNumber,
                        savedSession.totalPages,
                        savedSession.sentenceIndex + 1,
                        Math.max(1, savedSession.totalSentences),
                      )}
                    </span>
                  </div>
                  <div className="recovery-actions">
                    <button
                      type="button"
                      className="btn-primary compact-btn"
                      data-testid="session-restore-btn"
                      onClick={() => void handleRestoreSession()}
                    >
                      {t.sessionRestoreAction}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost compact-btn"
                      data-testid="session-discard-btn"
                      onClick={() => void handleDiscardSession()}
                    >
                      {t.sessionDiscardAction}
                    </button>
                  </div>
                </section>
              )}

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
                  <label
                    className="btn-primary file-label"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        const input = e.currentTarget.querySelector<HTMLInputElement>('input[type="file"]');
                        input?.click();
                      }
                    }}
                  >
                    {t.choosePdf}
                    <input
                      type="file"
                      accept={acceptedDocuments}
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
                  <strong>{t.privacyHeadline}</strong> {t.privacyDetail}{' '}
                  <InfoTooltip
                    topic={t.privacyHeadline}
                    text={t.tooltipCache}
                    sectionId="about-privacy"
                    messages={t}
                    onOpenAbout={handleOpenAbout}
                    testId="tooltip-empty-privacy"
                  />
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
                      {t.sampleScanned}
                    </button>
                  </div>
                </div>
              </div>

              <section className="card models-card">
                <div className="card-heading-row">
                  <h2>{t.modelsTitle}</h2>
                  <InfoTooltip
                    topic={t.modelsTitle}
                    text={t.tooltipCache}
                    sectionId="about-privacy"
                    messages={t}
                    onOpenAbout={handleOpenAbout}
                    testId="tooltip-empty-models"
                  />
                </div>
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
                  <InfoTooltip
                    topic={t.backendLabel}
                    text={t.tooltipBackend}
                    sectionId="about-performance"
                    messages={t}
                    onOpenAbout={handleOpenAbout}
                    testId="tooltip-empty-backend"
                  />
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
                  <InfoTooltip
                    topic={t.analyzerLabel}
                    text={t.tooltipLayout}
                    sectionId="about-layout"
                    messages={t}
                    onOpenAbout={handleOpenAbout}
                    testId="tooltip-empty-analyzer"
                  />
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
          ) : isUnifiedLoading ? (
            <UnifiedLoader
              documentName={source.name}
              scanDone={docScanComplete}
              scanDetail={scanDetailText}
              voiceModelDone={voiceEngineLoaded}
              voiceModelActive={voiceModelActive}
              voiceSkipped={voicePrepState === 'skipped'}
              voiceModelDetail={voiceModelDetailText}
              audioBufferDone={voicePrepState === 'done'}
              audioBufferActive={audioBufferActive}
              audioBufferDetail={audioBufferDetailText}
              overallPercent={unifiedOverallPercent}
              messages={t}
              onCancel={() => handleCloseDocument(false)}
            />
          ) : doc ? (
            view === 'reader' ? (
              <ReaderView
                doc={doc}
                fontSizePx={fontSizePx}
                visualsMode={skipOptions.visualsMode}
                activeSummarizerId={activeSummarizerId}
                vlmOptIn={vlmOptIn}
                messages={t}
                onSelectSentence={handleSelectSentence}
                onEnableVisualAi={handleEnableVisualAi}
              />
            ) : (
              <LayoutView pages={doc.pagesDebug} totalPageCount={doc.pageCount} messages={t} />
            )
          ) : null}
        </div>
      </main>

      {resetConfirmOpen && source && (
        <div
          className="modal-backdrop"
          data-testid="reset-confirm-backdrop"
          onClick={() => setResetConfirmOpen(false)}
        >
          <div
            className="confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="reset-confirm-title"
            data-testid="reset-confirm-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="reset-confirm-title">{t.resetConfirmTitle}</h2>
            <p>{t.resetConfirmBody(source.name, currentPageNumber)}</p>
            <div className="confirm-modal-actions">
              <button
                type="button"
                className="btn-secondary"
                data-testid="reset-confirm-cancel"
                onClick={() => setResetConfirmOpen(false)}
              >
                {t.resetConfirmCancel}
              </button>
              <button
                type="button"
                className="btn-danger"
                data-testid="reset-confirm-ok"
                onClick={handleConfirmReset}
              >
                {t.resetConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPlayer && (
        <PlayerBar
          state={playerState}
          skipOptions={skipOptions}
          activeSummarizerId={activeSummarizerId}
          vlmOptIn={vlmOptIn}
          showBackToReading={
            view === 'reader' &&
            !autoScroll &&
            (playerState.status === 'playing' ||
              playerState.status === 'buffering' ||
              playerState.status === 'paused')
          }
          suppressBusyStatus={showRuntimeVoiceBanner}
          messages={t}
          onTogglePlay={handleTogglePlay}
          onPrev={handlePrevSentence}
          onNext={handleNextSentence}
          onSeekIndex={handleSeekIndex}
          onSpeedChange={handleSpeedChange}
          onSkipOptionsChange={setSkipOptions}
          onEnableVisualAi={handleEnableVisualAi}
          onBackToReading={() => {
            setAutoScroll(true);
            playerRef.current?.scrollToCurrentSentence();
          }}
          onOpenAbout={handleOpenAbout}
        />
      )}
    </div>
  );
}
