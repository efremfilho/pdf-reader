import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Copies ONNX Runtime Web WASM/MJS runtime assets into `public/ort` (and
 * `public/ort-tf` if `@huggingface/transformers` nests a different ORT build)
 * so every JS and WASM file is bundled locally with zero runtime CDN fetches.
 */
function copyOnnxRuntimeAssets(): Plugin {
  const copyOrtDir = (srcDir: string, destDir: string) => {
    if (!fs.existsSync(srcDir)) return;
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    for (const file of fs.readdirSync(srcDir)) {
      // Bundle only the active WASM and native WebGPU asyncify runtimes (skip deprecated jsep and experimental jspi).
      const isNeededWasm =
        file === 'ort-wasm-simd-threaded.wasm' ||
        file === 'ort-wasm-simd-threaded.mjs' ||
        file === 'ort-wasm-simd-threaded.asyncify.wasm' ||
        file === 'ort-wasm-simd-threaded.asyncify.mjs';
      if (isNeededWasm) {
        fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
      }
    }
  };

  const sync = () => {
    const rootOrt = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
    const nestedTfOrt = path.resolve(
      __dirname,
      'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist',
    );
    copyOrtDir(rootOrt, path.resolve(__dirname, 'public/ort'));
    if (fs.existsSync(nestedTfOrt)) {
      copyOrtDir(nestedTfOrt, path.resolve(__dirname, 'public/ort-tf'));
    } else {
      copyOrtDir(rootOrt, path.resolve(__dirname, 'public/ort-tf'));
    }

    // Host Mediabunny's LAME MP3 encoder worker locally so strict CSP / MV3 never needs a blob: worker URL.
    const mp3WorkerSrc = path.resolve(
      __dirname,
      'node_modules/@mediabunny/mp3-encoder/dist/bundles/mediabunny-mp3-encoder.worker.js',
    );
    if (fs.existsSync(mp3WorkerSrc)) {
      const mp3DestDir = path.resolve(__dirname, 'public/mp3');
      fs.rmSync(mp3DestDir, { recursive: true, force: true });
      fs.mkdirSync(mp3DestDir, { recursive: true });
      fs.copyFileSync(mp3WorkerSrc, path.join(mp3DestDir, 'mediabunny-mp3-encoder.worker.js'));
    }
  };

  return {
    name: 'copy-onnxruntime-assets',
    configResolved() {
      // Vite indexes public files before configureServer. Copy the classic
      // browser bundle here so it is also served on the first dev startup.
      fs.copyFileSync(
        path.resolve(__dirname, 'node_modules/@jose.espana/docstream/dist/officeparser.browser.js'),
        path.resolve(__dirname, 'public/officeparser.browser.js'),
      );
      // Only the selected LSTM runtime and Portuguese model are fetched at OCR time.
      const ocrDir = path.resolve(__dirname, 'public/ocr');
      fs.mkdirSync(ocrDir, { recursive: true });
      for (const asset of [
        'tesseract.js/dist/worker.min.js',
        'tesseract.js/dist/worker.min.js.LICENSE.txt',
        'tesseract.js/LICENSE.md',
        'tesseract.js-core/LICENSE',
        'tesseract.js-core/tesseract-core-lstm.wasm.js',
        'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
        '@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz',
      ]) {
        fs.copyFileSync(path.resolve(__dirname, 'node_modules', asset), path.join(ocrDir, path.basename(asset)));
      }
    },
    buildStart() {
      sync();
    },
    configureServer() {
      sync();
    },
    closeBundle() {
      // Workers resolve ONNX Runtime WASM strictly via self-hosted `ort/` and `ort-tf/`.
      // Remove Vite's unused hashed `assets/ort-wasm-*.wasm` duplicates (~69 MB raw)
      // to keep GitHub Pages and future Chrome Extension bundles lean.
      const assetsDir = path.resolve(__dirname, 'dist/assets');
      if (fs.existsSync(assetsDir)) {
        for (const file of fs.readdirSync(assetsDir)) {
          if (file.startsWith('ort-wasm-') && file.endsWith('.wasm')) {
            fs.rmSync(path.join(assetsDir, file), { force: true });
          }
        }
      }
    },
  };
}

/**
 * Injects a strict Content Security Policy into the production HTML build.
 * In dev mode Vite requires inline module preambles, so the meta CSP is
 * attached on build/preview where all scripts and WASM are self-hosted.
 */
function productionCspPlugin(): Plugin {
  return {
    name: 'production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const modelBase = (process.env.VITE_MODEL_BASE_URL || 'https://huggingface.co').replace(/\/+$/, '');
      const connectHosts = new Set<string>([
        "'self'",
        'blob:',
        'data:',
        modelBase,
        'https://huggingface.co',
        'https://*.hf.co',
        'https://cdn-lfs.huggingface.co',
        'https://cdn-lfs-us-1.huggingface.co',
        'https://cdn-lfs-eu-1.huggingface.co',
      ]);
      const csp = [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' blob: data:",
        "media-src 'self' blob:",
        `connect-src ${Array.from(connectHosts).join(' ')}`,
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
      ].join('; ');

      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
      );
    },
  };
}

export default defineConfig({
  // Relative base works identically at root (/), GitHub Pages (/pdf-reader/), and extensions.
  base: './',
  // Emit JSON as a single `JSON.parse(...)` default export instead of tens of thousands of
  // named top-level `const` bindings (which overflows Windows Chrome's smaller worker stack
  // when bundling large G2P lexicons like `phonemize/en-g2p`'s `exceptions.json`).
  json: {
    namedExports: false,
    stringify: true,
  },
  plugins: [react(), copyOnnxRuntimeAssets(), productionCspPlugin()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // These are loaded inside a worker. Discovering them mid-scan would reload the dev page.
    include: ['pdfjs-dist/legacy/build/pdf.mjs', 'tesseract.js'],
    exclude: ['onnxruntime-web', '@huggingface/transformers'],
  },
  build: {
    target: 'es2023',
    sourcemap: true,
  },
});
