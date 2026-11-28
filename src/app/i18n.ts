export type UiLang = 'en' | 'pt-BR';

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
      'PDFs, extracted text, and audio stay strictly in browser memory and vanish when you close the document or tab.',
    dropTitle: 'Drop a PDF here',
    dropSubtitle: 'or choose a file from your computer',
    choosePdf: 'Choose PDF',
    trySample: 'Or try a built-in test PDF:',
    modelsTitle: 'Local AI Models',
    modelsInfo:
      'Downloaded once from Hugging Face Hub: Layout AI (~171 MB WebGPU / ~69 MB WASM) and Supertonic 3 voice (~200 MB WebGPU / ~207 MB WASM).',
    webgpuReady: 'WebGPU ready',
    wasmFallback: 'WASM mode (slower than WebGPU)',
    cachedLabel: 'Cached models',
    clearModels: 'Clear downloaded models',
    modelsCleared: 'Downloaded models cleared.',
    analyzerLabel: 'Layout analyzer',
    analyzerHeron: 'Docling Heron (AI)',
    analyzerHeuristic: 'Heuristic (instant, no download)',
    backendLabel: 'Backend',
    viewReader: 'Reader',
    viewLayout: 'Layout',
    copyMarkdown: 'Copy Markdown',
    copiedMarkdown: 'Copied!',
    downloadMarkdown: 'Download .md',
    downloadAudio: 'Download audio',
    exportingAudio: (cur: number, total: number, fmt: string) =>
      `Exporting ${fmt.toUpperCase()} (${cur}/${total})…`,
    exportingAudioFinalizing: (fmt: string) => `Finalizing ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Audio exported (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioWavFallback: 'MP3 encoder unavailable; exported as WAV instead.',
    cancelExport: 'Cancel',
    settings: 'Settings',
    closeDoc: 'Close',
    closeDocAria: 'Close document',
    themeLabel: 'Theme',
    themeLight: 'Light',
    themeDark: 'Dark',
    fontSizeLabel: 'Font size',
    languageLabel: 'Interface language',
    processingPages: (done: number, total: number) => `Processing page ${done} of ${total}…`,
    readyPages: (total: number, lang: string, analyzer: string) =>
      `${total} ${total === 1 ? 'page' : 'pages'} · ${lang.toUpperCase()} · ${analyzer}`,
    scannedTitle: 'Scanned PDF detected',
    scannedBody:
      'This PDF does not contain an embedded text layer (it appears to be scanned images). OCR is not supported in this version yet.',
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
    speechLangLabel: 'Speech language',
    skipContentLabel: 'Skip',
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
    sentenceCounter: (cur: number, total: number) => `${cur} / ${total}`,
    shortcutsHint: 'Space: play/pause · ←/→: sentence · [/]: speed',
  },
  'pt-BR': {
    appTitle: 'Leitor de PDF',
    privacyHeadline: 'Nada sai do seu computador.',
    privacyDetail:
      'O PDF, o texto extraído e o áudio vivem apenas na memória do navegador e somem ao fechar o documento ou a aba.',
    dropTitle: 'Solte um PDF aqui',
    dropSubtitle: 'ou escolha um arquivo do seu computador',
    choosePdf: 'Escolher PDF',
    trySample: 'Ou teste com um PDF sintético:',
    modelsTitle: 'Modelos de IA locais',
    modelsInfo:
      'Baixados uma única vez do Hugging Face Hub: IA de layout (~171 MB WebGPU / ~69 MB WASM) e voz Supertonic 3 (~200 MB WebGPU / ~207 MB WASM).',
    webgpuReady: 'WebGPU pronto',
    wasmFallback: 'Modo WASM (mais lento que WebGPU)',
    cachedLabel: 'Modelos em cache',
    clearModels: 'Limpar modelos baixados',
    modelsCleared: 'Modelos baixados removidos.',
    analyzerLabel: 'Analisador de layout',
    analyzerHeron: 'Docling Heron (IA)',
    analyzerHeuristic: 'Heurístico (instantâneo, sem download)',
    backendLabel: 'Motor',
    viewReader: 'Leitor',
    viewLayout: 'Layout',
    copyMarkdown: 'Copiar Markdown',
    copiedMarkdown: 'Copiado!',
    downloadMarkdown: 'Baixar .md',
    downloadAudio: 'Baixar áudio',
    exportingAudio: (cur: number, total: number, fmt: string) =>
      `Exportando ${fmt.toUpperCase()} (${cur}/${total})…`,
    exportingAudioFinalizing: (fmt: string) => `Finalizando ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Áudio exportado (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioWavFallback: 'Codificador MP3 indisponível; exportado em WAV.',
    cancelExport: 'Cancelar',
    settings: 'Ajustes',
    closeDoc: 'Fechar',
    closeDocAria: 'Fechar documento',
    themeLabel: 'Tema',
    themeLight: 'Claro',
    themeDark: 'Escuro',
    fontSizeLabel: 'Tamanho da fonte',
    languageLabel: 'Idioma da interface',
    processingPages: (done: number, total: number) => `Processando página ${done} de ${total}…`,
    readyPages: (total: number, lang: string, analyzer: string) =>
      `${total} ${total === 1 ? 'página' : 'páginas'} · ${lang.toUpperCase()} · ${analyzer}`,
    scannedTitle: 'PDF escaneado detectado',
    scannedBody:
      'Este PDF não possui camada de texto embutida (parece ser um documento escaneado em imagens). OCR ainda não é suportado nesta versão.',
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
    speechLangLabel: 'Idioma da voz',
    skipContentLabel: 'Pular',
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
    sentenceCounter: (cur: number, total: number) => `${cur} / ${total}`,
    shortcutsHint: 'Espaço: tocar/pausar · ←/→: frase · [/]: velocidade',
  },
} as const;

export type UiMessages = (typeof MESSAGES)[UiLang];

export function getMessages(lang: UiLang): UiMessages {
  return MESSAGES[lang];
}
