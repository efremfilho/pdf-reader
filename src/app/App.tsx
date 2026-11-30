import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import en2ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-2col.pdf?url';
import en3ColFixtureUrl from '../../fixtures/synthetic/synthetic-en-3col.pdf?url';
import pt2ColFixtureUrl from '../../fixtures/synthetic/synthetic-pt-2col.pdf?url';
import scannedFixtureUrl from '../../fixtures/synthetic/synthetic-scanned.pdf?url';
import { runIncrementalDocumentPipeline } from '../core/document-pipeline.ts';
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
} from '../core/model-cache.ts';
import { buildReadingQueue } from '../core/tts/reading-queue.ts';
import {
  KokoroTtsEngine,
  isKokoroEnVoice,
  isKokoroPtVoice,
} from '../core/tts/kokoro-engine.ts';
import { MultiTtsEngine } from '../core/tts/multi-engine.ts';
import { SupertonicTtsEngine } from '../core/tts/supertonic-engine.ts';
import { DEFAULT_SKIP_OPTIONS, type SkipOptions } from '../core/tts/types.ts';
import type { Doc, ExecutionBackend, LayoutAnalyzer, LayoutAnalyzerMode } from '../core/types.ts';
import {
  runBackgroundVisualSummaries,
  visualBlockKey,
} from '../core/visual/background-summarizer.ts';
import { CaptionOnlyVisualSummarizer } from '../core/visual/caption-summarizer.ts';
import type { VisualSummarizerId } from '../core/visual/types.ts';
import { VlmVisualSummarizer } from '../core/visual/vlm-summarizer.ts';
import { SynchronizedAudioPlayer, type PlayerSnapshot } from './audio-controller.ts';
import { ChromePromptVisualSummarizer } from './chrome-prompt-summarizer.ts';
import { LayoutView } from './components/LayoutView.tsx';
import { PlayerBar } from './components/PlayerBar.tsx';
import { ReaderView } from './components/ReaderView.tsx';
import { detectUiLang, getMessages, type UiLang } from './i18n.ts';
import {
  createAudioExportWorkerClient,
  createHeronWorkerClient,
  createKokoroWorkerClient,
  createPdfWorkerClient,
  createSupertonicWorkerClient,
  createVlmWorkerClient,
} from './worker-clients.ts';

type ActiveView = 'reader' | 'layout';

const PREFS_KEY = 'pdf-reader:prefs';

interface StoredPrefs {
  speed?: number;
  voice?: string;
  fontSizePx?: number;
  theme?: 'light' | 'dark';
  skipOptions?: SkipOptions;
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StoredPrefs;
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
  modelProgressText: null,
  modelDownloadPercent: null,
  error: null,
};

export function App() {
  const initialPrefs = useMemo(loadPrefs, []);

  const [uiLang, setUiLang] = useState<UiLang>(detectUiLang);
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () =>
      initialPrefs.theme ??
      (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  );
  const [fontSizePx, setFontSizePx] = useState<number>(initialPrefs.fontSizePx ?? 17);
  const [speed, setSpeed] = useState<number>(initialPrefs.speed ?? 1.0);
  const [voice, setVoice] = useState<string>(initialPrefs.voice ?? 'F1');
  const [skipOptions, setSkipOptions] = useState<SkipOptions>(
    initialPrefs.skipOptions ?? DEFAULT_SKIP_OPTIONS,
  );
  const [speechLang, setSpeechLang] = useState<'pt' | 'en'>('en');
  const speechLangManualRef = useRef(false);
  const voiceManualRef = useRef(false);
  const prewarmedSourceIdRef = useRef<string | null>(null);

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

  const [playerState, setPlayerState] = useState<PlayerSnapshot>({
    ...INITIAL_PLAYER_STATE,
    speed: initialPrefs.speed ?? 1.0,
  });
  const [autoScroll, setAutoScroll] = useState(true);
  const [exportProgress, setExportProgress] = useState<AudioExportProgress | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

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

  docRef.current = doc;

  const t = getMessages(uiLang);

  // Persist ONLY small UI/playback preferences (zero document data ever).
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = uiLang;
    savePrefs({ speed, voice, fontSizePx, theme, skipOptions });
  }, [fontSizePx, skipOptions, speed, theme, uiLang, voice]);

  // Close settings panel with Escape for smooth keyboard navigation.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);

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

  // Stable trigger keyed by document source, language, and discovered visual keys
  // so arriving pages with no new visuals never abort an active summarization pass.
  const visualSummaryTrigger = useMemo(() => {
    if (!doc || doc.isScanned) return '';
    const visualKeys = doc.blocks
      .filter((b) => b.type === 'table' || b.type === 'figure')
      .map((b) => visualBlockKey(b))
      .join('|');
    return `${source?.id ?? ''}:${doc.language}:${visualKeys}`;
  }, [doc, source?.id]);

  // Run background visual summarization ahead of reading position whenever a document
  // has unsummarized tables/figures and either Chrome Prompt API or opt-in VLM is available.
  useEffect(() => {
    const activeDoc = docRef.current;
    if (!visualSummaryTrigger || !activeDoc || activeDoc.isScanned || skipOptions.visualsMode !== 'summary') {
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
            setVlmDownloadPercent(Math.min(100, Math.round((p.loadedBytes / p.totalBytes) * 100)));
            setVlmProgressText(
              `Qwen3.5-0.8B: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)}`,
            );
          } else if (p.detail) {
            setVlmProgressText(`Qwen3.5-0.8B: ${p.stage} ${p.detail}`);
          }
        },
        onBlockSummarized: (blockId, blockKey, summary) => {
          if (controller.signal.aborted) return;
          // Store synchronously so incremental `onPageReady` rehydration never misses a summary.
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
          console.warn('Visual summarization error:', err);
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
  }, [backend, refreshCacheInfo, skipOptions.visualsMode, visualSummaryTrigger, vlmOptIn]);

  const ensurePlayer = useCallback((): SynchronizedAudioPlayer => {
    if (playerRef.current && playerBackendRef.current === backend) {
      return playerRef.current;
    }
    playerRef.current?.dispose();
    const engine = new MultiTtsEngine(
      new SupertonicTtsEngine(() => createSupertonicWorkerClient(), backend),
      new KokoroTtsEngine(() => createKokoroWorkerClient(), backend),
    );
    const nextPlayer = new SynchronizedAudioPlayer(engine, {
      onStateChange: (snapshot) => {
        setPlayerState(snapshot);
        if (snapshot.status === 'playing' && snapshot.modelDownloadPercent === null) {
          void refreshCacheInfo();
        }
      },
    });
    nextPlayer.setSpeed(speed);
    nextPlayer.setAutoScroll(autoScroll);
    playerRef.current = nextPlayer;
    playerBackendRef.current = backend;
    return nextPlayer;
  }, [autoScroll, backend, refreshCacheInfo, speed]);

  // Synchronize reading queue, language, and voice into the player whenever they change.
  useEffect(() => {
    if (!doc || doc.isScanned) return;
    if (!speechLangManualRef.current && doc.language !== speechLang) {
      setSpeechLang(doc.language);
    }
  }, [doc, speechLang]);

  // Match voice dialect automatically when switching languages or opening a PT-BR PDF:
  // - Portuguese defaults to Kokoro `pf_dora` (genuine Brazilian Portuguese + timestamps)
  //   unless the user explicitly chose a Supertonic voice for PT.
  // - English switches away from `pt-BR` Kokoro voices to `kokoro:af_heart` (or `F1`).
  useEffect(() => {
    if (speechLang === 'pt') {
      if (isKokoroEnVoice(voice) || (!voiceManualRef.current && !isKokoroPtVoice(voice))) {
        setVoice('kokoro:pf_dora');
      }
    } else if (speechLang === 'en' && isKokoroPtVoice(voice)) {
      setVoice(voiceManualRef.current ? 'kokoro:af_heart' : 'F1');
    }
  }, [speechLang, voice]);

  // Unified loading: as soon as page 1 is ready in Heron mode (or when models are already cached),
  // pre-warm the voice engine + first sentence in the background so Play starts immediately.
  useEffect(() => {
    if (!source || !doc || doc.isScanned || readingQueue.length === 0) return;
    if (prewarmedSourceIdRef.current === source.id) return;
    // Wait for language/voice auto-selection to align before prewarming so we don't warm the wrong engine!
    if (!speechLangManualRef.current && doc.language !== speechLang) return;
    if (speechLang === 'pt' && !voiceManualRef.current && !isKokoroPtVoice(voice)) return;
    if (speechLang === 'en' && isKokoroPtVoice(voice)) return;

    const shouldPrewarm = analyzerMode === 'heron' || cacheBytes > 0;
    if (!shouldPrewarm) return;

    prewarmedSourceIdRef.current = source.id;
    const p = ensurePlayer();
    p.setQueue(readingQueue, speechLang, voice);
    p.setSpeed(speed);
    void p.prewarm();
  }, [analyzerMode, cacheBytes, doc, ensurePlayer, readingQueue, source, speechLang, speed, voice]);

  useEffect(() => {
    if (!doc || doc.isScanned) return;
    if (playerRef.current) {
      playerRef.current.setQueue(readingQueue, speechLang, voice);
    } else {
      setPlayerState((prev) => ({
        ...prev,
        totalSentences: readingQueue.length,
        currentIndex: Math.min(prev.currentIndex, Math.max(0, readingQueue.length - 1)),
        activeSentenceId: readingQueue[0]?.sentenceId ?? null,
      }));
    }
  }, [doc, readingQueue, speechLang, voice]);

  useEffect(() => {
    playerRef.current?.setAutoScroll(autoScroll);
  }, [autoScroll]);

  // Pause auto-scroll immediately when the user scrolls manually via wheel or touch.
  // (`scrollIntoView()` never fires `wheel` or `touchmove`, so no suppression timer is needed.)
  useEffect(() => {
    if (!doc || view !== 'reader') return;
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
  }, [doc, playerState.status, view]);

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

  const handleSpeedChange = useCallback((nextSpeed: number) => {
    const clamped = Math.round(Math.max(0.5, Math.min(4.0, nextSpeed)) * 10) / 10;
    setSpeed(clamped);
    playerRef.current?.setSpeed(clamped);
    setPlayerState((prev) => ({ ...prev, speed: clamped }));
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, speechLang, voice);
    p.setSpeed(speed);
    void p.togglePlayPause();
  }, [doc, ensurePlayer, readingQueue, speechLang, speed, voice]);

  const handleSelectSentence = useCallback(
    (sentenceId: string) => {
      if (!doc || doc.isScanned || readingQueue.length === 0) return;
      const p = ensurePlayer();
      p.setQueue(readingQueue, speechLang, voice);
      p.setSpeed(speed);
      void p.playSentenceById(sentenceId);
    },
    [doc, ensurePlayer, readingQueue, speechLang, speed, voice],
  );

  const handleSeekIndex = useCallback(
    (index: number) => {
      if (!doc || doc.isScanned || readingQueue.length === 0) return;
      const p = ensurePlayer();
      p.setQueue(readingQueue, speechLang, voice);
      p.setSpeed(speed);
      void p.playFromIndex(index);
    },
    [doc, ensurePlayer, readingQueue, speechLang, speed, voice],
  );

  const handlePrevSentence = useCallback(() => {
    if (!doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, speechLang, voice);
    void p.prevSentence();
  }, [doc, ensurePlayer, readingQueue, speechLang, voice]);

  const handleNextSentence = useCallback(() => {
    if (!doc || doc.isScanned || readingQueue.length === 0) return;
    const p = ensurePlayer();
    p.setQueue(readingQueue, speechLang, voice);
    void p.nextSentence();
  }, [doc, ensurePlayer, readingQueue, speechLang, voice]);

  // Global keyboard shortcuts: Space (play/pause), Left/Right (sentence), [ / ] (speed).
  useEffect(() => {
    if (!doc || doc.isScanned) return;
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
  }, [doc, handleNextSentence, handlePrevSentence, handleSpeedChange, handleTogglePlay, speed]);

  const openDocument = useCallback(
    async (
      nextSource: DocumentSource,
      requestedAnalyzer: LayoutAnalyzerMode = analyzerMode,
      requestedBackend: ExecutionBackend = backend,
    ) => {
      const hadInFlightExtraction = Boolean(abortRef.current && !abortRef.current.signal.aborted);
      abortRef.current?.abort();
      summaryAbortRef.current?.abort();
      if (hadInFlightExtraction) {
        terminatePdfWorker();
      }
      playerRef.current?.clearDocumentAudio();
      summaryCacheRef.current.clear();
      summaryAttemptedRef.current.clear();
      speechLangManualRef.current = false;
      voiceManualRef.current = false;
      prewarmedSourceIdRef.current = null;

      const controller = new AbortController();
      abortRef.current = controller;

      setSource(nextSource);
      setDoc(null);
      setView('reader');
      setAutoScroll(true);
      setErrorMessage(null);
      setFallbackWarning(null);
      setDownloadPercent(null);
      setIsProcessing(true);
      setStatusMessage('');
      setPlayerState({ ...INITIAL_PLAYER_STATE, speed });

      // Reuse warm pdf.worker across documents (document state is cleared via `pdf:close`)
      // so opening PDFs while offline never needs to re-fetch `pdf.worker.min.mjs`.
      const pdfClient = pdfClientRef.current ?? createPdfWorkerClient();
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
              setStatusMessage(t.loadingHeronStatus(requestedBackend));
              const initRes = await heronClient.init(requestedBackend, (p) => {
                if (p.loadedBytes && p.totalBytes) {
                  const pct = Math.min(100, Math.round((p.loadedBytes / p.totalBytes) * 100));
                  setDownloadPercent(pct);
                  setStatusMessage(
                    `Heron: ${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${pct}%)`,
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

        await runIncrementalDocumentPipeline(
          nextSource,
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
          terminatePdfWorker();
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsProcessing(false);
          setDownloadPercent(null);
          setStatusMessage('');
          void pdfClientRef.current?.close();
        }
      }
    },
    [
      analyzerMode,
      backend,
      refreshCacheInfo,
      speed,
      t.heronFallbackNotice,
      t.loadingHeronStatus,
      terminateHeronWorker,
      terminatePdfWorker,
    ],
  );

  const handleCloseDocument = useCallback(() => {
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
    speechLangManualRef.current = false;
    setSource(null);
    setDoc(null);
    setIsProcessing(false);
    setStatusMessage('');
    setDownloadPercent(null);
    setFallbackWarning(null);
    setErrorMessage(null);
    setExportProgress(null);
    setExportNotice(null);
    setVlmProgressText(null);
    setVlmDownloadPercent(null);
    setSettingsOpen(false);
    setCopied(false);
    setAutoScroll(true);
    setPlayerState({ ...INITIAL_PLAYER_STATE, speed });
  }, [speed, terminatePdfWorker]);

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

  const triggerEphemeralDownload = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    if (!doc || !source || doc.isScanned || readingQueue.length === 0) return;
    if (exportAbortRef.current) return;

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setErrorMessage(null);
    setExportNotice(null);

    const player = ensurePlayer();
    player.pause();
    const encoder = createAudioExportWorkerClient();

    try {
      const result = await exportReadingQueueAudio({
        queue: readingQueue,
        lang: speechLang,
        voice,
        engine: player.getEngine(),
        encoder,
        getCachedClip: (id) => player.getCachedClip(id),
        preferMp3: true,
        signal: controller.signal,
        onProgress: (p) => {
          if (!controller.signal.aborted) {
            setExportProgress(p);
          }
        },
      });

      const filename = buildExportFilename(source.name, result.format);
      triggerEphemeralDownload(
        new Blob([result.audioBuffer], { type: result.mimeType }),
        filename,
      );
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
      encoder.terminate();
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
        setExportProgress(null);
      }
    }
  }, [
    doc,
    ensurePlayer,
    readingQueue,
    refreshCacheInfo,
    source,
    speechLang,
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
      if (source && analyzerMode === 'heron') {
        void openDocument(source, analyzerMode, nextBackend);
      }
    },
    [analyzerMode, disposePlayer, openDocument, source],
  );

  const showPlayer = Boolean(doc && !doc.isScanned);
  const isVoiceModelBusy =
    playerState.status === 'preparing' || playerState.status === 'loading-model';
  const showUnifiedLoading = !exportProgress && (isProcessing || isVoiceModelBusy);

  const pagePercent =
    isProcessing && doc && doc.pageCount > 0 && doc.processedPages > 0
      ? Math.min(100, Math.round((doc.processedPages / doc.pageCount) * 100))
      : null;

  const unifiedLoadingText = (() => {
    const docText = isProcessing
      ? statusMessage || t.processingPages(doc?.processedPages ?? 0, doc?.pageCount ?? 1)
      : null;
    const voiceText = isVoiceModelBusy
      ? playerState.modelProgressText ||
        (playerState.status === 'loading-model' ? t.loadingVoice : t.preparingAudio)
      : null;
    if (docText && voiceText) return `${docText} · ${voiceText}`;
    return docText || voiceText || '';
  })();

  const unifiedLoadingPercent: number | null = (() => {
    if (isProcessing && downloadPercent !== null && downloadPercent > 0) return downloadPercent;
    if (isVoiceModelBusy && playerState.modelDownloadPercent !== null && playerState.modelDownloadPercent > 0) {
      return playerState.modelDownloadPercent;
    }
    if (pagePercent !== null && pagePercent > 0) return pagePercent;
    return null;
  })();

  const exportBarPercent: number | null =
    exportProgress && !(exportProgress.phase === 'loading-model' && exportProgress.percent <= 0)
      ? exportProgress.percent
      : null;

  return (
    <div className="shell">
      <div className="sticky-chrome">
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
              <div className="segmented" role="tablist" aria-label={t.viewModeAria}>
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

              <button
                type="button"
                className="btn-secondary"
                data-testid="download-md"
                disabled={!doc || doc.isScanned}
                onClick={handleDownloadMarkdown}
              >
                {t.downloadMarkdown}
              </button>

              <button
                type="button"
                className="btn-secondary"
                data-testid="download-audio"
                disabled={!doc || doc.isScanned || readingQueue.length === 0 || Boolean(exportProgress)}
                onClick={() => void handleDownloadAudio()}
              >
                {t.downloadAudio}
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

      {showUnifiedLoading && (
        <div className="sticky-banner-wrap" data-testid="progress-banner" role="status">
          <div className="sticky-banner-inner">
            <span>{unifiedLoadingText}</span>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={unifiedLoadingPercent ?? undefined}
            >
              {unifiedLoadingPercent !== null ? (
                <div className="progress-fill" style={{ width: `${unifiedLoadingPercent}%` }} />
              ) : (
                <div className="progress-fill-indeterminate" />
              )}
            </div>
          </div>
        </div>
      )}
      </div>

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
              <span>
                {t.fontSizeLabel} ({fontSizePx}px)
              </span>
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
              <select value={theme} onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}>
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
              <span className="muted-small" data-testid="visual-summary-status">
                {activeSummarizerId === 'chrome-prompt-api'
                  ? t.visualSummaryChrome
                  : activeSummarizerId === 'vlm-qwen35' || vlmOptIn
                    ? t.visualSummaryVlm
                    : t.visualSummaryCaptionOnly}
              </span>
              {activeSummarizerId !== 'chrome-prompt-api' && (
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="toggle-vlm-opt-in"
                  onClick={() => {
                    const next = !vlmOptIn;
                    summaryAttemptedRef.current.clear();
                    setVlmOptIn(next);
                    if (!next) {
                      vlmSummarizerRef.current?.setEnabled(false);
                      setActiveSummarizerId('caption-only');
                    }
                  }}
                >
                  {vlmOptIn ? t.disableVlmButton : t.enableVlmButton}
                </button>
              )}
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
          <p className="muted-small shortcuts-hint">{t.shortcutsHint}</p>
        </aside>
      )}

      <main className={`main ${showPlayer ? 'main-with-player' : ''}`}>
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

        {exportNotice && !exportProgress && (
          <div className="banner banner-ok" data-testid="audio-export-notice" role="status">
            {exportNotice}
          </div>
        )}

        {vlmProgressText && (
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
                    {t.sampleScanned}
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
            <ReaderView
              doc={doc}
              fontSizePx={fontSizePx}
              messages={t}
              onSelectSentence={handleSelectSentence}
            />
          ) : (
            <LayoutView pages={doc.pagesDebug} totalPageCount={doc.pageCount} messages={t} />
          )
        ) : null}
      </main>

      {showPlayer && (
        <PlayerBar
          state={playerState}
          voice={voice}
          speechLang={speechLang}
          skipOptions={skipOptions}
          showBackToReading={
            view === 'reader' &&
            !autoScroll &&
            (playerState.status === 'playing' ||
              playerState.status === 'buffering' ||
              playerState.status === 'paused')
          }
          suppressBusyStatus={Boolean(exportProgress || showUnifiedLoading)}
          messages={t}
          onTogglePlay={handleTogglePlay}
          onPrev={handlePrevSentence}
          onNext={handleNextSentence}
          onSeekIndex={handleSeekIndex}
          onSpeedChange={handleSpeedChange}
          onVoiceChange={(nextVoice) => {
            voiceManualRef.current = true;
            setVoice(nextVoice);
          }}
          onSpeechLangChange={(nextLang) => {
            speechLangManualRef.current = true;
            setSpeechLang(nextLang);
          }}
          onSkipOptionsChange={setSkipOptions}
          onBackToReading={() => {
            setAutoScroll(true);
            playerRef.current?.scrollToCurrentSentence();
          }}
        />
      )}
    </div>
  );
}
