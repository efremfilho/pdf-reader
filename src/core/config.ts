/**
 * Central model registry and runtime asset configuration.
 * All model downloads resolve through `MODEL_BASE_URL` (configurable via
 * `VITE_MODEL_BASE_URL`), while all JS and WASM runtimes are self-hosted.
 */

const rawModelBase =
  (import.meta.env?.VITE_MODEL_BASE_URL as string | undefined)?.trim() ||
  'https://huggingface.co';

export const MODEL_BASE_URL = rawModelBase.replace(/\/+$/, '');

export interface ModelSpec {
  id: string;
  repoId: string;
  file?: string;
  license: string;
  approxBytes: number;
  precision: 'fp32' | 'fp16' | 'int8' | 'mixed-q8';
}

export const HERON_MODELS = {
  fp32: {
    id: 'heron-fp32',
    repoId: 'docling-project/docling-layout-heron-onnx',
    file: 'model.onnx',
    license: 'Apache-2.0',
    approxBytes: 171_200_000,
    precision: 'fp32',
  },
  int8: {
    id: 'heron-int8',
    repoId: 'pivozavrus/docling-rs-models',
    file: 'layout_heron_int8.onnx',
    license: 'MIT (quantized from docling-project/docling-layout-heron-onnx, Apache-2.0)',
    approxBytes: 68_500_000,
    precision: 'int8',
  },
} as const satisfies Record<string, ModelSpec>;

export const SUPERTONIC_MODEL = {
  repoId: 'open-world-group/Supertonic-3-ONNX',
  upstreamRepoId: 'Supertone/supertonic-3',
  license: 'BigScience Open RAIL-M',
  sampleRate: 44_100,
  voices: ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const,
  approxBytes: {
    webgpuFp16: 200_500_000,
    wasmMixedQ8: 207_500_000,
  },
} as const;

export const KOKORO_MODEL = {
  repoId: 'onnx-community/Kokoro-82M-v1.0-ONNX-timestamped',
  upstreamRepoId: 'hexgrad/Kokoro-82M',
  license: 'Apache-2.0',
  sampleRate: 24_000,
  files: {
    // Verified in Chromium 141: q8 (model_quantized.onnx) exhibits elevated high-frequency static
    // (ZCR 0.20-0.24), whereas q8f16 (~86 MB) and fp16 (~163 MB) produce clean natural audio.
    webgpu: 'onnx/model_fp16.onnx',
    wasm: 'onnx/model_q8f16.onnx',
  },
  approxBytes: {
    webgpuFp16: 163_200_000,
    wasmQ8f16: 86_100_000,
  },
} as const;

export const RAPIDO_MODEL = {
  repoId: 'Phoonnx/phoonnx-rapido',
  upstreamRepoId: 'edwixx/rapido-tts',
  license: 'Apache-2.0',
  sampleRate: 48_000,
  hopLength: 1920,
  files: {
    config: 'edwixx__rapido-tts-int8/config.json',
    aligner: 'edwixx__rapido-tts-int8/aligner.onnx',
    textEncoder: 'edwixx__rapido-tts-int8/text_encoder.onnx',
    flowModel: 'edwixx__rapido-tts-int8/model.onnx',
    decoder: 'edwixx__rapido-tts-int8/decoder.onnx',
  },
  fileSizes: {
    aligner: 2_448_855,
    textEncoder: 18_700_302,
    flowModel: 16_087_848,
    decoder: 183_293_059,
  },
  approxBytes: 220_530_064,
} as const;

export const VLM_MODEL = {
  repoId: 'onnx-community/Qwen3.5-0.8B-ONNX-OPT',
  upstreamRepoId: 'Qwen/Qwen3.5-0.8B',
  license: 'Apache-2.0',
  approxBytes: {
    webgpuFp16: 788_000_000,
    fallbackQ4: 716_000_000,
  },
} as const;

export function modelFileUrl(repoId: string, filePath: string): string {
  const cleanFile = filePath.replace(/^\/+/, '');
  return `${MODEL_BASE_URL}/${repoId}/resolve/main/${cleanFile}`;
}

/**
 * Resolves a self-hosted asset path relative to the current app root,
 * safe across localhost, GitHub Pages subpaths (/pdf-reader/), and workers.
 */
export function resolveAppAssetUrl(relativePath: string, appBaseUrl?: string): string {
  const base = appBaseUrl ?? new URL(import.meta.env?.BASE_URL ?? './', self.location.href).href;
  return new URL(relativePath.replace(/^\/+/, ''), base).href;
}
