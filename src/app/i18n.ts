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
      'PDFs, extracted text, and audio stay strictly in browser memory and vanish when you close the document or tab.',
    dropTitle: 'Drop a PDF here',
    dropSubtitle: 'or choose a file from your computer',
    choosePdf: 'Choose PDF',
    trySample: 'Or try a built-in test PDF:',
    modelsTitle: 'Local AI Models',
    modelsInfo:
      'Downloaded once from Hugging Face Hub: Layout AI (~171 MB WebGPU / ~69 MB WASM), Kokoro 82M PT-BR & EN voice with word timestamps (~163 MB WebGPU / ~86 MB WASM), and Supertonic 3 multilingual voice (~200 MB WebGPU / ~207 MB WASM).',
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
    exportScopeAll: 'Full document',
    exportScopePage: (page: number) => `Current page (p. ${page})`,
    exportScopeFromHere: 'From current sentence onward',
    exportingAudio: (cur: number, total: number, fmt: string, audioSec?: number, etaSec?: number) => {
      const pct = total > 0 ? Math.round((cur / total) * 100) : 0;
      const mins = audioSec ? `${Math.floor(audioSec / 60)}:${Math.round(audioSec % 60).toString().padStart(2, '0')} audio` : '';
      const eta = etaSec ? `~${etaSec}s left` : '';
      const extra = [mins, eta].filter(Boolean).join(' · ');
      return `Exporting ${fmt.toUpperCase()} (${pct}%${extra ? ` · ${extra}` : ''})…`;
    },
    exportingAudioFinalizing: (fmt: string) => `Finalizing ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Audio exported (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioWavFallback: 'MP3 encoder unavailable; exported as WAV instead.',
    cancelExport: 'Cancel',
    settings: 'Settings',
    closeDoc: 'Close PDF',
    closeDocAria: 'Close document',
    themeLabel: 'Theme',
    themeLight: 'Light',
    themeDark: 'Dark',
    fontSizeLabel: 'Font size',
    languageLabel: 'Interface language',
    processingPages: (done: number, total: number) => `Scanning page ${done} of ${total}…`,
    streamingPagesChip: (done: number, total: number, lang: string) =>
      `Streaming ${done}/${total} · ${lang.toUpperCase()}`,
    bufferedAheadBadge: (count: number) => `${count} ready`,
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
    // Stage 4 visual summaries
    aiSummaryBadge: 'AI Summary',
    visualSummaryLabel: 'Visual summaries (tables & charts)',
    visualSummaryChrome: 'Using Chrome Prompt API (built-in, 0 MB)',
    visualSummaryVlm: 'Using local VLM (Qwen3.5-0.8B)',
    visualSummaryCaptionOnly: 'Caption only (no visual model active)',
    enableVlmButton: 'Download local VLM for visual summaries (~716–788 MB)',
    disableVlmButton: 'Disable local VLM',
    loadingVlmStatus: 'Loading visual summary model (Qwen3.5-0.8B)…',
    // Stage 5 polish & Kokoro EN + PT-BR
    readingProgressAria: 'Reading progress',
    voiceGroupSupertonic: 'Supertonic 3 (EN)',
    voiceGroupSupertonicPt: 'Supertonic 3 (PT — European accent)',
    voiceGroupKokoro: 'Kokoro 82M (EN · word timestamps)',
    voiceGroupKokoroPt: 'Kokoro 82M (Portuguese BR · timestamps)',
    preparingAudio: 'Preparing audio for instant playback…',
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
    loaderTitle: 'Preparing your document & audio',
    loaderSubtitle: 'Scanning page layout and tuning the neural voice locally in your browser…',
    loaderStepScan: 'Page scan & layout',
    loaderStepVoice: 'Neural voice & audio',
    loaderStepPending: 'Waiting for page 1…',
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
      'AI model weights are cached locally in your browser so future sessions work offline. Your PDFs and audio are never saved.',
    tooltipSpeed:
      'Adjust playback speed live from 0.5× to 4.0× while preserving natural voice pitch — zero re-synthesis delay.',
    tooltipVoice:
      'Choose language and neural voice. Kokoro 82M provides Brazilian Portuguese and English with native word-by-word timestamps; Supertonic 3 supports 31 languages.',
    tooltipSkip:
      'Filter out footnotes, academic citations [1, 2], raw URLs, formulas, or choose how tables and figures are read aloud.',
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
          'PDF Reader runs an entire document-to-speech AI pipeline locally inside isolated browser Web Workers. When you open a PDF, the app scans page geometry and text with PDF.js, reconstructs true reading order across columns, removes repetitive headers and footers, splits clean spoken sentences, and warms up the local neural voice in one unified loading step.',
          'Once ready, clicking Play starts immediately with double-buffered audio, automatic lookahead synthesis, and live CSS Custom Highlight API tracking at both the sentence and word level.',
        ],
      },
      'about-privacy': {
        title: '100% Local Privacy & Offline Cache',
        body: [
          'Nothing leaves your computer. Your PDF files, extracted text, cropped table/figure images, and generated audio live strictly in volatile browser RAM and vanish immediately when you close the document or tab.',
          'The only data saved locally is the public AI model weights downloaded once from Hugging Face Hub into Browser Cache Storage (plus tiny UI preferences like theme and font size). After the first download, the app works completely offline. You can reclaim disk space anytime with "Clear downloaded models" in the menu.',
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
          'Kokoro 82M (Apache-2.0, ~86 MB WASM / ~163 MB WebGPU) is the default voice for Brazilian Portuguese (Dora, Alex, Santa) and an option for American & British English (Heart, Bella, Sarah, Adam, Michael, Emma, George). It uses 100% MIT pure-JS phonemization (zero GPL) and outputs native per-token durations for exact word-by-word highlighting.',
          'Supertonic 3 (Open RAIL-M, ~200–207 MB) supports 31 languages with 10 expressive voices (F1–F5, M1–M5). Its Portuguese voice carries a European accent, so Kokoro 82M is automatically selected for Brazilian Portuguese documents.',
        ],
      },
      'about-playback': {
        title: 'Playback Speed, Highlighting & Smart Skip',
        body: [
          'Adjust reading speed live between 0.5× and 4.0× with pitch preservation enabled — changes take effect instantaneously without re-generating audio. Click any sentence in the text to jump straight there, or use keyboard shortcuts: Space (play/pause), ← / → (previous/next sentence), and [ / ] (slower/faster).',
          'Smart Skip filters keep narration clean by skipping footnotes, numeric citations like [1, 2], raw URLs, or math formulas, and let you choose whether tables and figures read their AI summary, caption only, or are skipped completely.',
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
          'Application code is MIT licensed with zero GPL dependencies. Local models use permissive open licenses: Docling Heron (Apache-2.0 / MIT int8), Kokoro 82M (Apache-2.0), Supertonic 3 (BigScience Open RAIL-M), and optional Qwen3.5-0.8B (Apache-2.0).',
        ],
      },
    },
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
      'Baixados uma única vez do Hugging Face Hub: IA de layout (~171 MB WebGPU / ~69 MB WASM), voz Kokoro 82M PT-BR e EN com timestamps (~163 MB WebGPU / ~86 MB WASM) e voz multilíngue Supertonic 3 (~200 MB WebGPU / ~207 MB WASM).',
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
    exportScopeAll: 'Documento completo',
    exportScopePage: (page: number) => `Página atual (pág. ${page})`,
    exportScopeFromHere: 'Da frase atual até o fim',
    exportingAudio: (cur: number, total: number, fmt: string, audioSec?: number, etaSec?: number) => {
      const pct = total > 0 ? Math.round((cur / total) * 100) : 0;
      const mins = audioSec ? `${Math.floor(audioSec / 60)}:${Math.round(audioSec % 60).toString().padStart(2, '0')} gerados` : '';
      const eta = etaSec ? `~${etaSec}s restantes` : '';
      const extra = [mins, eta].filter(Boolean).join(' · ');
      return `Exportando ${fmt.toUpperCase()} (${pct}%${extra ? ` · ${extra}` : ''})…`;
    },
    exportingAudioFinalizing: (fmt: string) => `Finalizando ${fmt.toUpperCase()}…`,
    exportAudioDone: (fmt: string, sec: number) =>
      `Áudio exportado (${fmt.toUpperCase()}, ${sec.toFixed(1)} s).`,
    exportAudioWavFallback: 'Codificador MP3 indisponível; exportado em WAV.',
    cancelExport: 'Cancelar',
    settings: 'Ajustes',
    closeDoc: 'Fechar PDF',
    closeDocAria: 'Fechar documento',
    themeLabel: 'Tema',
    themeLight: 'Claro',
    themeDark: 'Escuro',
    fontSizeLabel: 'Tamanho da fonte',
    languageLabel: 'Idioma da interface',
    processingPages: (done: number, total: number) => `Escaneando página ${done} de ${total}…`,
    streamingPagesChip: (done: number, total: number, lang: string) =>
      `Streaming ${done}/${total} · ${lang.toUpperCase()}`,
    bufferedAheadBadge: (count: number) => `${count} prontas`,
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
    // Stage 4 visual summaries
    aiSummaryBadge: 'Resumo por IA',
    visualSummaryLabel: 'Resumo de tabelas e gráficos',
    visualSummaryChrome: 'Usando Prompt API do Chrome (embutida, 0 MB)',
    visualSummaryVlm: 'Usando VLM local (Qwen3.5-0.8B)',
    visualSummaryCaptionOnly: 'Só legenda (nenhum modelo visual ativo)',
    enableVlmButton: 'Baixar VLM local para resumir gráficos/tabelas (~716–788 MB)',
    disableVlmButton: 'Desativar VLM local',
    loadingVlmStatus: 'Carregando modelo visual (Qwen3.5-0.8B)…',
    // Stage 5 polish & Kokoro EN + PT-BR
    readingProgressAria: 'Progresso da leitura',
    voiceGroupSupertonic: 'Supertonic 3 (EN)',
    voiceGroupSupertonicPt: 'Supertonic 3 (PT — sotaque de Portugal)',
    voiceGroupKokoro: 'Kokoro 82M (EN · timestamps por palavra)',
    voiceGroupKokoroPt: 'Kokoro 82M (Português BR · timestamps)',
    preparingAudio: 'Preparando áudio para tocar na hora…',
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
    loaderTitle: 'Preparando documento e áudio',
    loaderSubtitle: 'Escaneando as páginas e preparando a voz neural localmente no navegador…',
    loaderStepScan: 'Leitura das páginas',
    loaderStepVoice: 'Voz neural e áudio',
    loaderStepPending: 'Aguardando página 1…',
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
      'Os pesos dos modelos ficam no cache do navegador para funcionar offline depois do 1º uso. Seus PDFs e áudios nunca são salvos.',
    tooltipSpeed:
      'Mude a velocidade ao vivo entre 0,5× e 4,0× preservando o tom natural da voz, sem precisar gerar o áudio novamente.',
    tooltipVoice:
      'Escolha idioma e voz neural. O Kokoro 82M traz Português do Brasil e Inglês com destaque exato palavra por palavra; o Supertonic 3 suporta 31 idiomas.',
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
          'O Leitor de PDF executa todo o pipeline de documento para voz localmente dentro de Web Workers isolados no navegador. Ao abrir um PDF, o app escaneia o texto e a geometria das páginas com PDF.js, reconstrói a ordem real de leitura entre colunas, filtra cabeçalhos e rodapés repetitivos, segmenta frases limpas e já prepara a voz neural em um único carregamento unificado.',
          'Quando o carregamento termina, o texto aparece pronto e o Play inicia na hora com buffer duplo, pré-síntese automática das próximas frases e destaque em tempo real por frase e por palavra (CSS Custom Highlight API).',
        ],
      },
      'about-privacy': {
        title: 'Privacidade 100% Local e Cache Offline',
        body: [
          'Nada sai do seu dispositivo. Seus arquivos PDF, o texto extraído, os recortes de imagens/tabelas e o áudio gerado ficam exclusivamente na memória RAM temporária do navegador e desaparecem assim que você fecha o documento ou a aba.',
          'A única coisa armazenada localmente são os pesos públicos dos modelos de IA baixados uma única vez do Hugging Face Hub no Cache Storage do navegador (além de preferências simples como tema e tamanho da fonte). Depois disso, tudo funciona offline. Você pode liberar espaço a qualquer momento em "Limpar modelos baixados" no menu lateral.',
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
          'O Kokoro 82M (Apache-2.0, ~86 MB WASM / ~163 MB WebGPU) é a voz padrão para Português do Brasil (Dora, Alex e Santa) e opção para Inglês americano e britânico (Heart, Bella, Sarah, Adam, Michael, Emma, George). Usa fonemização pura em JavaScript sob licença MIT (zero GPL) e retorna durações nativas por token para destaque preciso palavra por palavra.',
          'O Supertonic 3 (Open RAIL-M, ~200–207 MB) cobre 31 idiomas com 10 vozes (F1–F5, M1–M5). Como o português dele tem sotaque europeu, o Kokoro 82M em pt-BR é selecionado automaticamente para documentos em português.',
        ],
      },
      'about-playback': {
        title: 'Velocidade, Destaque e Filtros Inteligentes',
        body: [
          'Altere a velocidade ao vivo de 0,5× até 4,0× mantendo o timbre natural da voz — a mudança é imediata, sem ressintetizar o áudio. Clique em qualquer frase do texto para saltar direto para ela, ou use os atalhos: Espaço (tocar/pausar), ← / → (frase anterior/próxima) e [ / ] (diminuir/aumentar velocidade).',
          'No menu Pular, você pode omitir notas de rodapé, citações numéricas [1, 2], URLs ou fórmulas matemáticas, além de escolher se tabelas e figuras devem ler o resumo por IA, apenas a legenda ou serem puladas.',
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
          'O código do app é licença MIT sem dependências GPL. Os modelos locais usam licenças abertas: Docling Heron (Apache-2.0 / MIT int8), Kokoro 82M (Apache-2.0), Supertonic 3 (BigScience Open RAIL-M) e Qwen3.5-0.8B opcional (Apache-2.0).',
        ],
      },
    },
  },
} as const;

export type UiMessages = (typeof MESSAGES)[UiLang];

export function getMessages(lang: UiLang): UiMessages {
  return MESSAGES[lang];
}
