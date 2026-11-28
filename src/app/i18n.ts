export type UiLang = 'en' | 'pt-BR';

export function detectUiLang(): UiLang {
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('pt')) {
    return 'pt-BR';
  }
  return 'en';
}

const MESSAGES = {
  en: {
    title: 'PDF Reader',
    stageBadge: 'Stage 0 · Isolated Proofs',
    privacyNote: '100% local in your browser. Zero document bytes, text, or audio ever leave your computer.',
    backendLabel: 'Inference backend',
    webgpuAvailable: 'WebGPU available',
    webgpuUnavailable: 'WebGPU unavailable (WASM fallback)',
    dropPrompt: 'Drop a PDF here or choose a file',
    chooseFile: 'Choose PDF',
    orFixture: 'Or load a synthetic test fixture:',
    closeDoc: 'Close document',
    clearModels: 'Clear downloaded models',
    cachedModels: 'Cached models',
    runPdf: '1. Run pdf.js proof',
    runHeron: '2. Run Heron layout proof',
    runTts: '3. Run Supertonic 3 proof (PT + EN)',
    runDocling: 'Eval docling.rs-wasm',
    runAll: 'Run all proofs',
    running: 'Running…',
    proof1Title: 'Proof 1 — pdf.js Worker (Text + OffscreenCanvas)',
    proof2Title: 'Proof 2 — Docling Heron ONNX Layout',
    proof3Title: 'Proof 3 — Supertonic 3 TTS (PT + EN)',
    doclingTitle: 'Evaluation — docling.rs-wasm (Digital PDF)',
    modelSizesNote: 'First run downloads weights from Hugging Face Hub: Heron (~171 MB fp32 WebGPU / ~69 MB int8 WASM) and Supertonic 3 (~200 MB fp16 WebGPU / ~207 MB mixed q8 WASM).',
    themeToggle: 'Theme',
  },
  'pt-BR': {
    title: 'Leitor de PDF',
    stageBadge: 'Etapa 0 · Provas Isoladas',
    privacyNote: '100% local no navegador. Nenhum byte do PDF, do texto ou do áudio sai do seu computador.',
    backendLabel: 'Motor de inferência',
    webgpuAvailable: 'WebGPU disponível',
    webgpuUnavailable: 'WebGPU indisponível (reserva WASM)',
    dropPrompt: 'Solte um PDF aqui ou escolha um arquivo',
    chooseFile: 'Escolher PDF',
    orFixture: 'Ou carregue um PDF sintético de teste:',
    closeDoc: 'Fechar documento',
    clearModels: 'Limpar modelos baixados',
    cachedModels: 'Modelos em cache',
    runPdf: '1. Rodar prova pdf.js',
    runHeron: '2. Rodar prova Heron',
    runTts: '3. Rodar prova Supertonic 3 (PT + EN)',
    runDocling: 'Avaliar docling.rs-wasm',
    runAll: 'Rodar todas as provas',
    running: 'Executando…',
    proof1Title: 'Prova 1 — Worker pdf.js (Texto + OffscreenCanvas)',
    proof2Title: 'Prova 2 — Layout Docling Heron ONNX',
    proof3Title: 'Prova 3 — Voz Supertonic 3 (PT + EN)',
    doclingTitle: 'Avaliação — docling.rs-wasm (PDF Digital)',
    modelSizesNote: 'No primeiro uso o app baixa os pesos do Hugging Face Hub: Heron (~171 MB fp32 WebGPU / ~69 MB int8 WASM) e Supertonic 3 (~200 MB fp16 WebGPU / ~207 MB q8 misto WASM).',
    themeToggle: 'Tema',
  },
} as const;

export type UiMessages = (typeof MESSAGES)[UiLang];

export function getMessages(lang: UiLang): UiMessages {
  return MESSAGES[lang];
}
