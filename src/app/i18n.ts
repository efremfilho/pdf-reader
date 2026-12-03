import { formatDurationHuman } from '../core/tts/adaptive-buffer.ts';

export type UiLang = 'en' | 'pt-BR';

export type AboutSectionId =
  | 'about-overview'
  | 'about-privacy'
  | 'about-layout'
  | 'about-voices'
  | 'about-playback'
  | 'about-visuals'
  | 'about-export'
  | 'about-performance';

export function detectUiLang(): UiLang {
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('pt')) {
    return 'pt-BR';
  }
  return 'en';
}

const MESSAGES = {
  en: {
    appTitle: 'PDF Reader',
    privacyHeadline: 'Nothing leaves your computer.',
    privacyDetail:
      'The browser saves your current document and reading position on this device. Close the document to erase its saved session.',
    unsupportedDocument: 'Unsupported file format. Choose a file in one of the formats listed below.',
    dropTitle: 'Drop a document here',
    dropSubtitle: 'PDF, Word (DOC, DOCX), TXT, Markdown, HTML, RTF, Excel, PowerPoint and OpenDocument',
    choosePdf: 'Choose document',
    trySample: 'Or try a built-in test PDF:',
    modelsTitle: 'Local AI Models',
    modelsInfo:
      'Layout analysis (~69–171 MB) and Rápido speech (~221 MB) are downloaded on first use.',
    webgpuReady: 'WebGPU ready',
    wasmFallback: 'WASM mode (slower than WebGPU)',
    cachedLabel: 'Cached models',
    clearModels: 'Clear downloaded models',
    modelsCleared: 'Downloaded models cleared.',
    analyzerLabel: 'Layout analyzer',
    analyzerHeron: 'Docling Heron (AI)',
    analyzerHeuristic: 'Heuristic (instant, no download)',
    backendLabel: 'Backend',
    viewModeAria: 'View mode',
    viewReader: 'Reader',
    viewLayout: 'Layout',
    copyMarkdown: 'Copy Markdown',
    copiedMarkdown: 'Copied!',
    downloadMarkdown: 'Download .md',
    downloadAudio: 'Download audio',
    exportScopeLabel: 'Audio export range',
    exportScopeAll: (pages: number, dur: string) =>
      `Full document (${pages} ${pages === 1 ? 'p.' : 'pp.'} · ${dur})`,
    exportScopePage: (page: number, dur: string) => `Current page (p. ${page} · ${dur})`,
    exportScopeNextPages: (startPage: number, endPage: number, dur: string) =>
      `Next ${endPage - startPage + 1} pages (pp. ${startPage}–${endPage} · ${dur})`,
    exportScopeFromHere: (dur: string) => `From current sentence onward (${dur})`,
    exportButtonLabel: (scopeShort: string, dur: string) => `Download audio · ${scopeShort} (${dur})`,
    exportScopeShortAll: 'Full doc',
    exportScopeShortPage: (page: number) => `p. ${page}`,
    exportScopeShortNextPages: (startPage: number, endPage: number) => `pp. ${startPage}–${endPage}`,
    exportScopeShortFromHere: 'From here',
    exportLongHint: (audioDur: string, genEta: string) =>
      `Offline export (${audioDur} of speech · est. ~${genEta} to generate locally). Screen stays awake automatically and you can cancel anytime.`,
    exportWakeLockBadge: 'Screen kept awake',
    exportingAudio: (cur: number, total: number, fmt: string, audioSec?: number, etaSec?: number) => {
      const pct = total > 0 ? Math.round((cur / total) * 100) : 0;
      const mins = audioSec ? `${Math.floor(audioSec / 60)}:${Math.round(audioSec % 60).toString().padStart(2, '0')} audio` : '';
      const eta = etaSec ? `~${formatDurationHuman(etaSec)} left` : '';
      const extra = [mins, eta].filter(Boolean).join(' · ');
      return `Exporting ${fmt.toUpperCase()} (${pct}%${extra ? ` · ${extra}` : ''})…`;
    },
    exportingAudioFinalizing: (fmt: string) => `Finalizing ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Audio exported (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioSaveFile: (fmt: string) => `Save ${fmt.toUpperCase()}`,
    exportAudioWavFallback: 'MP3 encoder unavailable; exported as WAV instead.',
    cancelExport: 'Cancel',
    settings: 'Settings',
    closeDoc: 'Close document',
    closeDocAria: 'Close document',
    themeLabel: 'Theme',
    themeLight: 'Light',
    themeDark: 'Dark',
    fontSizeLabel: 'Font size',
    languageLabel: 'Interface language',
    processingPages: (done: number, total: number) => `Scanning page ${done} of ${total}…`,
    streamingPagesChip: (done: number, total: number, lang: string) =>
      `Streaming ${done}/${total} · ${lang.toUpperCase()}`,
    bufferedAheadBadge: (count: number, sec = 0) =>
      sec >= 1 ? `+${Math.round(sec)}s ready (${count})` : `${count} ready`,
    readyPages: (total: number, lang: string, analyzer: string) =>
      `${total} ${total === 1 ? 'page' : 'pages'} · ${lang.toUpperCase()} · ${analyzer}`,
    ocrProgress: (page: number, total: number, percent: number) => `Recognizing text on page ${page} of ${total} · ${percent}%`,
    ocrFailed: (pages: string) => `OCR could not process the following pages: ${pages}. Reopen the document to retry.`,
    scannedTitle: 'No readable text found',
    scannedBody:
      'The reader could not extract readable text from these pages.',
    heronFallbackNotice:
      'Docling Heron could not load; switched automatically to the heuristic layout analyzer.',
    footnotesHeading: 'Footnotes',
    viewTableGrid: 'Extracted table grid',
    pageOf: (cur: number, total: number) => `Page ${cur} of ${total}`,
    prevPage: 'Previous page',
    nextPage: 'Next page',
    showDropped: 'Show filtered headers/footers',
    layoutHint: 'Numbers show the computed reading order. Dashed boxes were filtered out.',
    noRegionsYet: 'Waiting for page analysis…',
    // Stage 2 player & skip controls
    play: 'Play',
    pause: 'Pause',
    prevSentence: 'Previous sentence',
    nextSentence: 'Next sentence',
    speedLabel: 'Speed',
    voiceLabel: 'Voice',
    skipContentLabel: 'Settings',
    readingSettingsTitle: 'Reading settings',
    skipParentheses: 'Skip text in parentheses ( )',
    skipBrackets: 'Skip text in square brackets [ ]',
    skipBraces: 'Skip text in braces { }',
    sessionSaveFailed: 'Browser storage is unavailable or full. This document could not be saved for reload.',
    skipFootnotes: 'Skip footnotes',
    skipCitations: 'Skip citations [1, 2]',
    skipUrls: 'Skip URLs',
    skipFormulas: 'Skip formulas',
    visualsModeLabel: 'Tables & figures',
    visualsSummary: 'Read summary',
    visualsCaption: 'Caption only',
    visualsSkip: 'Skip',
    backToReading: 'Back to reading',
    loadingVoice: 'Loading voice model…',
    synthesizing: 'Synthesizing…',
    rebufferingCushion: (readySec: number, targetSec: number, speed: number, genSpeedX: number | null) => {
      const ready = Math.round(readySec);
      const target = Math.max(1, Math.round(targetSec));
      const detail =
        genSpeedX !== null ? `${speed.toFixed(1)}× · device ${genSpeedX.toFixed(1)}×` : `${speed.toFixed(1)}×`;
      return `Building smooth buffer: ${ready}s / ${target}s (${detail})…`;
    },
    sentenceCounter: (cur: number, total: number) => `${cur} / ${total}`,
    shortcutsHint: 'Space: play/pause · ←/→: sentence · [/]: speed',
    // Stage 4 visual summaries
    aiSummaryBadge: 'AI Summary',
    visualSummaryLabel: 'Visual summaries (tables & charts)',
    visualSummaryChrome: 'Using Chrome Prompt API (built-in, 0 MB)',
    visualSummaryVlm: 'Using local VLM (Qwen3.5-0.8B)',
    visualSummaryCaptionOnly: 'Caption only (no visual model active)',
    visualSummaryNeedsModel:
      'No visual AI model active for this language yet — enable the local VLM (~716 MB) to describe images and charts.',
    visualEnableAiInline: 'Enable AI summaries for images & tables (~716 MB)',
    visualSummaryPending: 'Generating AI visual summary…',
    enableVlmButton: 'Download local VLM for visual summaries (~716–788 MB)',
    disableVlmButton: 'Disable local VLM',
    loadingVlmStatus: 'Loading visual summary model (Qwen3.5-0.8B)…',
    // Reset & local recovery
    resetDocBtn: 'Reset',
    resetDocAria: 'Reset current document',
    resetConfirmTitle: 'Reset current document?',
    resetConfirmBody: (name: string, page: number) =>
      `Close "${name}" (page ${page}) and return to the start screen? A local backup stays saved in your browser so you can restore it in one click if you clicked by mistake.`,
    resetConfirmAction: 'Reset document',
    resetConfirmCancel: 'Cancel',
    sessionRestoreTitle: 'Resume previous document',
    sessionRestoreMeta: (page: number, totalPages: number, sentence: number, totalSentences: number) =>
      `Page ${page} of ${totalPages} · sentence ${sentence} / ${totalSentences} (saved locally)`,
    sessionRestoreAction: 'Restore',
    sessionDiscardAction: 'Discard',
    // Voice & language in drawer
    drawerVoiceSection: 'Reading voice',
    // Playback status
    readingProgressAria: 'Reading progress',
    preparingAudio: 'Preparing audio for instant playback…',
    preparingAudioStep: (done: number, total: number, sec: number) =>
      sec >= 1
        ? `Sentence ${Math.min(done + 1, total)} of ${total} (${Math.round(sec)}s ready)…`
        : `Synthesizing sentence ${Math.min(done + 1, total)} of ${total}…`,
    loadingHeronStatus: (b: string) => `Loading Docling Heron (${b})…`,
    sampleScanned: 'Scanned',
    // Side drawer & navigation
    openMenuAria: 'Open menu',
    closeMenuAria: 'Close menu',
    drawerDocumentSection: 'Document',
    drawerExportSection: 'Export',
    drawerAppearanceSection: 'Reading & Appearance',
    drawerAiSection: 'AI Models & Engine',
    drawerAboutLink: 'About & Guide',
    // Unified centered loader
    loaderTitle: 'Loading document & neural audio',
    loaderSubtitle:
      'You can read as soon as the text is ready. The player prepares upcoming sentences locally.',
    loaderStepScan: '1. Reading & layout analysis',
    loaderStepScanExplain:
      'Extracting text locally. Pages without readable text use Portuguese OCR.',
    loaderStepVoice: '2. Loading local neural voice',
    loaderStepVoiceExplain:
      'Downloaded once from Hugging Face and cached in your browser so future documents open much faster.',
    loaderStepBuffer: '3. Pre-generating initial audio',
    loaderStepBufferExplain:
      'Preparing the opening sentences for playback.',
    loaderStepPending: 'Waiting for previous step…',
    loaderStepDone: 'Ready',
    loaderStepSkipped: 'On demand',
    loaderCancel: 'Cancel',
    // Tooltips
    tooltipInfoAria: (topic: string) => `Info about ${topic}`,
    learnMoreAbout: 'Learn more in About →',
    tooltipLayout:
      'Docling Heron AI detects multi-column layouts, headings, tables, and filters headers/footers. Heuristic mode runs instantly with zero downloads.',
    tooltipViewMode:
      'Switch between the clean reflowed Reader view and the visual Layout inspection overlay showing detected reading order.',
    tooltipExport:
      'Copy or download structured Markdown (with AI visual summaries) or export the entire document as an MP3/WAV audiobook locally.',
    tooltipBackend:
      'WebGPU uses your GPU for much faster local inference. WASM runs universally on CPU when WebGPU is unavailable.',
    tooltipVisuals:
      'Generates spoken summaries for tables and charts using Chrome’s built-in Prompt API (0 MB) or an optional local VLM model.',
    tooltipCache:
      'Downloaded models are cached locally for offline use.',
    tooltipSpeed:
      'Adjust playback speed live from 0.5× to 4.0× while preserving natural voice pitch — zero re-synthesis delay.',
    tooltipVoice:
      'Marina and Bruno read aloud in Brazilian Portuguese at 48 kHz. Your choice is saved on this device.',
    tooltipSkip:
      'Filter out footnotes, academic citations [1, 2], raw URLs, formulas, or text inside ( ), [ ], or { }. Choose how tables and figures are read aloud.',
    // About page
    aboutTitle: 'About PDF Reader',
    aboutBack: 'Back',
    aboutBackToReader: 'Back to Reader',
    aboutSubtitle:
      'A 100% local, open-source PDF reader that understands multi-column layouts and reads documents aloud with synchronized word highlighting — right inside your browser.',
    aboutTocTitle: 'Jump to section',
    aboutSections: {
      'about-overview': {
        title: 'How It Works',
        body: [
          'PDF Reader runs an entire document-to-speech AI pipeline locally inside isolated browser Web Workers. When you open a PDF, the app scans page geometry and text with PDF.js, reconstructs true reading order across columns, removes repetitive headers and footers, splits clean spoken sentences, and makes the text available for reading.',
          'Once extraction finishes you can read the text. During playback the reader prepares incoming sentences and highlights each word.',
        ],
      },
      'about-privacy': {
        title: '100% Local Privacy & Offline Cache',
        body: [
          'Your last document is saved in IndexedDB. Refreshing restores the file, reading position and scroll position. Close the document or discard its recovery card to erase the saved copy.',
          'Audio stays in memory. Model weights are cached for offline use. You can clear downloaded models in the menu.',
        ],
      },
      'about-layout': {
        title: 'Layout Analyzers & Reading Order',
        body: [
          'Docling Heron (AI) is an ONNX object-detection layout model (~69 MB WASM / ~171 MB WebGPU) that identifies titles, section headings, multi-column paragraphs, lists, footnotes, tables, and figures while filtering out page numbers and running headers/footers. It excels on newspapers, academic papers, and complex magazines.',
          'Heuristic mode uses fast geometric XY-cut column detection with zero model downloads — ideal for quick previews or simple single/two-column PDFs. Switch to Layout view inside the menu to inspect the numbered reading-order boxes and filtered elements on any page.',
        ],
      },
      'about-voices': {
        title: 'Neural Voices & Languages',
        body: [
          'Marina is the default narrator. Marina and Bruno share the Rápido PT-BR model and use Brazilian pronunciation for all documents.',
        ],
      },
      'about-playback': {
        title: 'Playback Speed, Highlighting & Smart Skip',
        body: [
          'Adjust reading speed live between 0.5× and 4.0× with pitch preservation enabled — changes take effect instantaneously without re-generating audio. Click any sentence in the text to jump straight there, or use keyboard shortcuts: Space (play/pause), ← / → (previous/next sentence), and [ / ] (slower/faster).',
          'Smart Skip filters keep narration clean by skipping footnotes, numeric citations like [1, 2], raw URLs, math formulas, or text inside ( ), [ ] and { }, and let you choose whether tables and figures read their AI summary, caption only, or are skipped completely.',
        ],
      },
      'about-visuals': {
        title: 'AI Visual Summaries (Tables & Figures)',
        body: [
          'Tables and charts are automatically cropped and summarized ahead of your reading position through a 3-tier cascade: (1) Chrome’s built-in Prompt API (LanguageModel) when supported for the document language (0 MB download), (2) an optional local vision-language model (Qwen3.5-0.8B, ~716–788 MB, strictly opt-in from the menu), or (3) clean caption-only fallback.',
          'Every AI-generated description is clearly marked with an "AI Summary" badge in both the Reader view and exported Markdown.',
        ],
      },
      'about-export': {
        title: 'Markdown & Audio Export (MP3 / WAV)',
        body: [
          'Copy Markdown or Download .md exports the full document in reconstructed reading order, preserving headings, lists, extracted Markdown tables, footnotes, and AI visual summaries.',
          'Download audio synthesizes all active sentences (respecting your Skip filters and reusing already-buffered clips) and encodes them directly in a local Web Worker as an MP3 (with automatic WAV fallback) without uploading a single byte.',
        ],
      },
      'about-performance': {
        title: 'WebGPU vs. WASM, Models & Open-Source Licenses',
        body: [
          'WebGPU runs ONNX models directly on your GPU for dramatically faster layout detection and speech synthesis. When WebGPU is unavailable or software-emulated, the app automatically falls back to multi-threaded / SIMD WebAssembly (WASM) hosted locally with strict Content Security Policy (zero external scripts or CDNs).',
          'Application code is MIT licensed with zero GPL dependencies. Local models use permissive open licenses: Docling Heron (Apache-2.0 / MIT int8), Rápido PT-BR (Apache-2.0), and optional Qwen3.5-0.8B (Apache-2.0).',
        ],
      },
    },
  },
  'pt-BR': {
    appTitle: 'Leitor de PDF',
    privacyHeadline: 'Nada sai do seu computador.',
    privacyDetail:
      'O navegador salva neste dispositivo o documento aberto e a posição de leitura. Fechar o documento apaga a sessão salva.',
    unsupportedDocument: 'Formato não aceito. Escolha um arquivo em um dos formatos indicados abaixo.',
    dropTitle: 'Solte um documento aqui',
    dropSubtitle: 'PDF, Word (DOC, DOCX), TXT, Markdown, HTML, RTF, Excel, PowerPoint e OpenDocument',
    choosePdf: 'Escolher documento',
    trySample: 'Ou teste com um PDF sintético:',
    modelsTitle: 'Modelos de IA locais',
    modelsInfo:
      'Os modelos de layout (~69–171 MB) e de voz Rápido (~221 MB) são baixados no primeiro uso.',
    webgpuReady: 'WebGPU pronto',
    wasmFallback: 'Modo WASM (mais lento que WebGPU)',
    cachedLabel: 'Modelos em cache',
    clearModels: 'Limpar modelos baixados',
    modelsCleared: 'Modelos baixados removidos.',
    analyzerLabel: 'Analisador de layout',
    analyzerHeron: 'Docling Heron (IA)',
    analyzerHeuristic: 'Heurístico (instantâneo, sem download)',
    backendLabel: 'Motor',
    viewModeAria: 'Modo de visualização',
    viewReader: 'Leitor',
    viewLayout: 'Layout',
    copyMarkdown: 'Copiar Markdown',
    copiedMarkdown: 'Copiado!',
    downloadMarkdown: 'Baixar .md',
    downloadAudio: 'Baixar áudio',
    exportScopeLabel: 'Trecho do áudio',
    exportScopeAll: (pages: number, dur: string) =>
      `Documento completo (${pages} ${pages === 1 ? 'pág.' : 'págs.'} · ${dur})`,
    exportScopePage: (page: number, dur: string) => `Página atual (pág. ${page} · ${dur})`,
    exportScopeNextPages: (startPage: number, endPage: number, dur: string) =>
      `Próximas ${endPage - startPage + 1} páginas (págs. ${startPage}–${endPage} · ${dur})`,
    exportScopeFromHere: (dur: string) => `Da frase atual até o fim (${dur})`,
    exportButtonLabel: (scopeShort: string, dur: string) => `Baixar áudio · ${scopeShort} (${dur})`,
    exportScopeShortAll: 'Documento todo',
    exportScopeShortPage: (page: number) => `Pág. ${page}`,
    exportScopeShortNextPages: (startPage: number, endPage: number) => `Págs. ${startPage}–${endPage}`,
    exportScopeShortFromHere: 'Daqui em diante',
    exportLongHint: (audioDur: string, genEta: string) =>
      `Exportação offline (${audioDur} de áudio · ~${genEta} estimados para gerar localmente). A tela fica ativa automaticamente e você pode cancelar quando quiser.`,
    exportWakeLockBadge: 'Tela mantida ativa',
    exportingAudio: (cur: number, total: number, fmt: string, audioSec?: number, etaSec?: number) => {
      const pct = total > 0 ? Math.round((cur / total) * 100) : 0;
      const mins = audioSec ? `${Math.floor(audioSec / 60)}:${Math.round(audioSec % 60).toString().padStart(2, '0')} gerados` : '';
      const eta = etaSec ? `~${formatDurationHuman(etaSec)} restantes` : '';
      const extra = [mins, eta].filter(Boolean).join(' · ');
      return `Exportando ${fmt.toUpperCase()} (${pct}%${extra ? ` · ${extra}` : ''})…`;
    },
    exportingAudioFinalizing: (fmt: string) => `Finalizando ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Áudio exportado (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioSaveFile: (fmt: string) => `Salvar ${fmt.toUpperCase()}`,
    exportAudioWavFallback: 'Codificador MP3 indisponível; exportado em WAV.',
    cancelExport: 'Cancelar',
    settings: 'Ajustes',
    closeDoc: 'Fechar documento',
    closeDocAria: 'Fechar documento',
    themeLabel: 'Tema',
    themeLight: 'Claro',
    themeDark: 'Escuro',
    fontSizeLabel: 'Tamanho da fonte',
    languageLabel: 'Idioma da interface',
    processingPages: (done: number, total: number) => `Escaneando página ${done} de ${total}…`,
    streamingPagesChip: (done: number, total: number, lang: string) =>
      `Streaming ${done}/${total} · ${lang.toUpperCase()}`,
    bufferedAheadBadge: (count: number, sec = 0) =>
      sec >= 1 ? `+${Math.round(sec)}s prontos (${count})` : `${count} prontas`,
    readyPages: (total: number, lang: string, analyzer: string) =>
      `${total} ${total === 1 ? 'página' : 'páginas'} · ${lang.toUpperCase()} · ${analyzer}`,
    ocrProgress: (page: number, total: number, percent: number) => `Reconhecendo texto na página ${page} de ${total} · ${percent}%`,
    ocrFailed: (pages: string) => `Falha no OCR das páginas ${pages}. Reabra o documento para tentar de novo.`,
    scannedTitle: 'Nenhum texto legível encontrado',
    scannedBody:
      'O leitor não conseguiu extrair texto legível destas páginas.',
    heronFallbackNotice:
      'Não foi possível carregar o Docling Heron; usando o analisador heurístico como reserva.',
    footnotesHeading: 'Notas de rodapé',
    viewTableGrid: 'Ver grade extraída',
    pageOf: (cur: number, total: number) => `Página ${cur} de ${total}`,
    prevPage: 'Página anterior',
    nextPage: 'Próxima página',
    showDropped: 'Mostrar cabeçalhos/rodapés descartados',
    layoutHint: 'Os números mostram a ordem de leitura calculada. Caixas tracejadas foram descartadas.',
    noRegionsYet: 'Aguardando análise da página…',
    // Stage 2 player & skip controls
    play: 'Tocar',
    pause: 'Pausar',
    prevSentence: 'Frase anterior',
    nextSentence: 'Próxima frase',
    speedLabel: 'Velocidade',
    voiceLabel: 'Voz',
    skipContentLabel: 'Ajustes',
    readingSettingsTitle: 'Ajustes de leitura',
    skipParentheses: 'Pular texto entre parênteses ( )',
    skipBrackets: 'Pular texto entre colchetes [ ]',
    skipBraces: 'Pular texto entre chaves { }',
    sessionSaveFailed: 'O armazenamento do navegador está indisponível ou cheio. Não foi possível salvar o documento para a próxima visita.',
    skipFootnotes: 'Pular notas de rodapé',
    skipCitations: 'Pular citações [1, 2]',
    skipUrls: 'Pular URLs',
    skipFormulas: 'Pular fórmulas',
    visualsModeLabel: 'Tabelas e figuras',
    visualsSummary: 'Ler resumo',
    visualsCaption: 'Só legenda',
    visualsSkip: 'Pular',
    backToReading: 'Voltar para a leitura',
    loadingVoice: 'Carregando modelo de voz…',
    synthesizing: 'Sintetizando…',
    rebufferingCushion: (readySec: number, targetSec: number, speed: number, genSpeedX: number | null) => {
      const ready = Math.round(readySec);
      const target = Math.max(1, Math.round(targetSec));
      const detail =
        genSpeedX !== null ? `${speed.toFixed(1)}× · aparelho ${genSpeedX.toFixed(1)}×` : `${speed.toFixed(1)}×`;
      return `Montando margem de áudio: ${ready}s / ${target}s (${detail})…`;
    },
    sentenceCounter: (cur: number, total: number) => `${cur} / ${total}`,
    shortcutsHint: 'Espaço: tocar/pausar · ←/→: frase · [/]: velocidade',
    // Stage 4 visual summaries
    aiSummaryBadge: 'Resumo por IA',
    visualSummaryLabel: 'Resumo de tabelas e gráficos',
    visualSummaryChrome: 'Usando Prompt API do Chrome (embutida, 0 MB)',
    visualSummaryVlm: 'Usando VLM local (Qwen3.5-0.8B)',
    visualSummaryCaptionOnly: 'Só legenda (nenhum modelo visual ativo)',
    visualSummaryNeedsModel:
      'Nenhum modelo visual ativo para este idioma ainda — ative o VLM local (~716 MB) para descrever imagens e gráficos.',
    visualEnableAiInline: 'Ativar resumo por IA para imagens e tabelas (~716 MB)',
    visualSummaryPending: 'Gerando resumo visual por IA…',
    enableVlmButton: 'Baixar VLM local para resumir gráficos/tabelas (~716–788 MB)',
    disableVlmButton: 'Desativar VLM local',
    loadingVlmStatus: 'Carregando modelo visual (Qwen3.5-0.8B)…',
    // Reset & local recovery
    resetDocBtn: 'Reiniciar',
    resetDocAria: 'Reiniciar documento atual',
    resetConfirmTitle: 'Reiniciar documento atual?',
    resetConfirmBody: (name: string, page: number) =>
      `Fechar "${name}" (página ${page}) e voltar para a tela inicial? Uma cópia local fica salva no navegador para restaurar em 1 clique caso tenha clicado por engano.`,
    resetConfirmAction: 'Reiniciar documento',
    resetConfirmCancel: 'Cancelar',
    sessionRestoreTitle: 'Continuar documento anterior',
    sessionRestoreMeta: (page: number, totalPages: number, sentence: number, totalSentences: number) =>
      `Página ${page} de ${totalPages} · frase ${sentence} / ${totalSentences} (salvo localmente)`,
    sessionRestoreAction: 'Restaurar',
    sessionDiscardAction: 'Descartar',
    // Voice & language in drawer
    drawerVoiceSection: 'Voz de leitura',
    // Playback status
    readingProgressAria: 'Progresso da leitura',
    preparingAudio: 'Preparando áudio para tocar na hora…',
    preparingAudioStep: (done: number, total: number, sec: number) =>
      sec >= 1
        ? `Frase ${Math.min(done + 1, total)} de ${total} (${Math.round(sec)}s prontos)…`
        : `Sintetizando frase ${Math.min(done + 1, total)} de ${total}…`,
    loadingHeronStatus: (b: string) => `Carregando Docling Heron (${b})…`,
    sampleScanned: 'Escaneado',
    // Side drawer & navigation
    openMenuAria: 'Abrir menu',
    closeMenuAria: 'Fechar menu',
    drawerDocumentSection: 'Documento',
    drawerExportSection: 'Exportar',
    drawerAppearanceSection: 'Leitura e Aparência',
    drawerAiSection: 'Modelos de IA e Motor',
    drawerAboutLink: 'Sobre e Guia',
    // Unified centered loader
    loaderTitle: 'Carregando documento e áudio neural',
    loaderSubtitle:
      'Você pode ler assim que o texto estiver pronto. O player prepara as próximas frases no dispositivo.',
    loaderStepScan: '1. Leitura e análise de layout',
    loaderStepScanExplain:
      'Extraindo o texto no seu dispositivo. Nas páginas sem texto legível, o leitor usa OCR em português.',
    loaderStepVoice: '2. Carregando voz neural local',
    loaderStepVoiceExplain:
      'Baixada 1 única vez do Hugging Face e salva no cache do navegador para próximas aberturas.',
    loaderStepBuffer: '3. Preparando buffer inicial de áudio',
    loaderStepBufferExplain:
      'Gerando as primeiras frases para iniciar o áudio.',
    loaderStepPending: 'Aguardando etapa anterior…',
    loaderStepDone: 'Pronto',
    loaderStepSkipped: 'Sob demanda',
    loaderCancel: 'Cancelar',
    // Tooltips
    tooltipInfoAria: (topic: string) => `Informações sobre ${topic}`,
    learnMoreAbout: 'Saiba mais em Sobre →',
    tooltipLayout:
      'O Docling Heron (IA) entende múltiplas colunas, títulos e tabelas e remove cabeçalhos/rodapés. O modo Heurístico roda na hora sem baixar modelos.',
    tooltipViewMode:
      'Alterne entre o modo Leitor (texto limpo) e o modo Layout (visualização das caixas e ordem de leitura detectada em cada página).',
    tooltipExport:
      'Copie ou baixe o texto estruturado em Markdown (com resumos visuais) ou exporte o documento inteiro em áudio MP3/WAV localmente.',
    tooltipBackend:
      'WebGPU acelera a IA usando sua placa de vídeo. O modo WASM funciona em qualquer navegador via CPU quando WebGPU não está disponível.',
    tooltipVisuals:
      'Gera resumos falados de tabelas e gráficos usando a Prompt API embutida do Chrome (0 MB) ou um modelo visual local opcional.',
    tooltipCache:
      'Os modelos baixados ficam disponíveis no navegador para uso offline.',
    tooltipSpeed:
      'Mude a velocidade ao vivo entre 0,5× e 4,0× preservando o tom natural da voz, sem precisar gerar o áudio novamente.',
    tooltipVoice:
      'Marina e Bruno leem em português do Brasil a 48 kHz. Sua escolha fica salva neste dispositivo.',
    tooltipSkip:
      'Pule notas de rodapé, citações [1, 2], URLs ou fórmulas, e escolha como tabelas e figuras devem ser lidas.',
    // About page
    aboutTitle: 'Sobre o Leitor de PDF',
    aboutBack: 'Voltar',
    aboutBackToReader: 'Voltar para a leitura',
    aboutSubtitle:
      'Um leitor de PDF 100% local e open-source que entende layouts com várias colunas e lê documentos em voz alta com destaque sincronizado palavra por palavra — direto no navegador.',
    aboutTocTitle: 'Ir para a seção',
    aboutSections: {
      'about-overview': {
        title: 'Como Funciona',
        body: [
          'O Leitor de PDF executa todo o pipeline de documento para voz localmente dentro de Web Workers isolados no navegador. Ao abrir um PDF, o app escaneia o texto e a geometria das páginas com PDF.js, reconstrói a ordem real de leitura entre colunas, filtra cabeçalhos e rodapés repetitivos e divide o texto em frases para leitura.',
          'O texto aparece assim que a extração termina. Durante a narração, o player prepara as próximas frases e destaca cada palavra no texto.',
        ],
      },
      'about-privacy': {
        title: 'Privacidade 100% Local e Cache Offline',
        body: [
          'O último documento fica salvo no IndexedDB. Ao atualizar a página, o leitor recupera o arquivo, a frase e a posição de rolagem. Fechar o documento ou descartar a recuperação apaga a cópia salva.',
          'O áudio fica na memória. Os modelos são guardados para uso offline e podem ser apagados em Limpar modelos baixados.',
        ],
      },
      'about-layout': {
        title: 'Analisadores de Layout e Ordem de Leitura',
        body: [
          'O Docling Heron (IA) é um modelo ONNX de detecção de layout (~69 MB WASM / ~171 MB WebGPU) que identifica títulos, subtítulos, parágrafos em múltiplas colunas, listas, notas de rodapé, tabelas e figuras, removendo automaticamente números de página e cabeçalhos/rodapés repetitivos. É ideal para jornais, artigos científicos e revistas.',
          'O modo Heurístico usa corte geométrico XY-cut instantâneo sem baixar modelos — ótimo para leituras rápidas ou PDFs simples. No menu lateral, você também pode alternar para o modo Layout para inspecionar a ordem de leitura numerada em cada página.',
        ],
      },
      'about-voices': {
        title: 'Vozes Neurais e Idiomas',
        body: [
          'Marina é a narradora padrão. Marina e Bruno usam o mesmo modelo Rápido PT-BR e leem todos os documentos com pronúncia brasileira.',
        ],
      },
      'about-playback': {
        title: 'Velocidade, Destaque e Filtros Inteligentes',
        body: [
          'Altere a velocidade ao vivo de 0,5× até 4,0× mantendo o timbre natural da voz — a mudança é imediata, sem ressintetizar o áudio. Clique em qualquer frase do texto para saltar direto para ela, ou use os atalhos: Espaço (tocar/pausar), ← / → (frase anterior/próxima) e [ / ] (diminuir/aumentar velocidade).',
          'No menu Pular, você pode omitir notas de rodapé, citações numéricas [1, 2], URLs, fórmulas ou texto entre ( ), [ ] ou { }, além de escolher se tabelas e figuras devem ler o resumo por IA, apenas a legenda ou serem puladas.',
        ],
      },
      'about-visuals': {
        title: 'Resumos Visuais por IA (Tabelas e Gráficos)',
        body: [
          'Tabelas e figuras são recortadas automaticamente e resumidas à frente da leitura usando uma cascata em 3 níveis: (1) Prompt API embutida do Chrome (LanguageModel) quando disponível para o idioma do PDF (0 MB de download), (2) um modelo visual local opcional (Qwen3.5-0.8B, ~716–788 MB, ativado somente se você quiser no menu lateral) ou (3) fallback limpo usando apenas a legenda.',
          'Todo resumo gerado por IA é identificado com o selo "Resumo por IA" tanto no leitor quanto no Markdown exportado.',
        ],
      },
      'about-export': {
        title: 'Exportação em Markdown e Áudio (MP3 / WAV)',
        body: [
          'Copiar Markdown e Baixar .md geram o texto limpo na ordem de leitura correta, preservando títulos, listas, tabelas em Markdown, notas de rodapé e resumos visuais por IA.',
          'Baixar áudio sintetiza todas as frases ativas (respeitando seus filtros de Pular e reaproveitando trechos já em cache) e codifica diretamente no navegador em MP3 (com fallback automático para WAV), sem enviar nenhum dado para servidores.',
        ],
      },
      'about-performance': {
        title: 'WebGPU vs. WASM, Modelos e Licenças Open-Source',
        body: [
          'O motor WebGPU executa os modelos ONNX na GPU para análise de layout e síntese de voz muito mais rápidas. Quando WebGPU não está disponível, o app usa automaticamente WebAssembly (WASM SIMD) hospedado localmente com política rígida de segurança (CSP) e zero scripts de CDN.',
          'O código do app é licença MIT sem dependências GPL. Os modelos locais usam licenças abertas: Docling Heron (Apache-2.0 / MIT int8), Rápido PT-BR (Apache-2.0) e Qwen3.5-0.8B opcional (Apache-2.0).',
        ],
      },
    },
  },
} as const;

export type UiMessages = (typeof MESSAGES)[UiLang];

export function getMessages(lang: UiLang): UiMessages {
  return MESSAGES[lang];
}
