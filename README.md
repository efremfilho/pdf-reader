# PDF Reader — Local Neural Voice in the Browser

An open-source (**MIT**), 100% client-side document reader that understands multi-column document layout (Docling-style) and reads aloud with synchronized sentence and word highlighting — with **local processing and automatic reading-position recovery**.

Built as a static web app (GitHub Pages ready) and structured so the exact same DOM-free core and workers can be wrapped later as a **Chrome Manifest V3 Extension** ([docs/extension-plan.md](docs/extension-plan.md)).

## Features

- **Progressive reading.** Read or play the first available text while the browser processes the rest of the PDF. Export becomes available after the final page. Audio loads the local voice on demand (~221 MB on first use). Phones use one voice worker and skip full-page preview images to save memory.
- **Multi-column layout understanding.** The default geometric analyzer uses recursive XY-cut for 1-, 2-, and 3-column PDFs. Choose **Docling Heron** for complex layouts (RT-DETRv2, 17 classes, WebGPU `fp32` / WASM `int8`). Filters repeating page headers, footers, and rotated margin stamps (e.g., arXiv side IDs), rejoins split paragraphs across columns/pages, undoes end-of-line hyphenation, attaches captions, and reconstructs regular tables as GFM grids.
- **Scanned and mixed PDFs.** Pages without readable embedded text are recognized locally using the Portuguese Tesseract model. Recognized words feed the same layout, narration and Markdown export as embedded text. Completed pages are saved with the current document, so a refresh can resume an interrupted scan.
- **Document import.** Open or drop PDF, Word (DOC and DOCX), TXT, Markdown, HTML, RTF, Excel (XLS and XLSX), PowerPoint (PPT and PPTX), and OpenDocument (ODT, ODS and ODP). The browser extracts text from the other formats locally and uses the PDF layout analyzer for PDFs.
- **Synchronized speech.** Marina (default) and Bruno share the Rápido Brazilian Portuguese model at 48 kHz. Both support word highlighting. The reader remembers your voice across documents and buffers upcoming sentences at your playback speed.
- **Instant playback speed (`0.5×`–`4.0×`):** Presets (`0.8×`–`3×`) and fine slider apply immediately via `playbackRate` + `preservesPitch = true` without restarting or re-synthesizing.
- **Skip controls:** Toggle footnotes, citations (`[1, 2]`, `(Smith et al., 2024)`), URLs, formulas, text enclosed in parentheses, square brackets or braces, and tables/figures mode (`Read summary` / `Caption only` / `Skip`).
- **3-tier visual summaries for tables & figures:**
  1. **Chrome Built-in Prompt API** (`LanguageModel` with image input, 0 MB download, language-availability checked).
  2. **Opt-in local VLM** (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`, Apache-2.0, ~716–788 MB, disabled by default until explicitly enabled in Settings).
  3. **Caption-only fallback** (0 MB).
  All AI summaries are explicitly badged (`AI Summary` / `Resumo por IA`) in both the Reader view and exported Markdown.
- **Markdown & streaming MP3/WAV export:** Copy Markdown, download `.md`, or stream-export the entire document at `1×` speed to mono **MP3** via self-hosted Mediabunny + LAME SIMD WASM (with automatic Int16 WAV fallback and cancel support).
- **Bilingual & responsive:** English and Brazilian Portuguese (`pt-BR`) selected from browser language with manual toggle, light/dark themes, adjustable font size, keyboard navigation, and responsive layout down to **360 px** (Chrome Side Panel width).

## Privacy Guarantees & Verification

- **100% local execution:** No backend, no analytics, no telemetry, no CDN fonts, and no CDN JS or WASM at runtime. All scripts, workers, and WASM runtimes are bundled locally under a strict Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`).
- **Local session recovery.** IndexedDB keeps the most recently opened document and its recognized text. The browser saves the reading cursor and scroll position locally and reopens the document paused on refresh. Close the document or discard its recovery card to erase the saved session. Generated audio stays in memory. Model weights use Cache Storage.

- **How to verify in DevTools:**
  1. Open **DevTools → Network** (check *Preserve log*) and open a PDF.
  2. On first run, the only external requests are static model weight downloads from `huggingface.co` / `*.hf.co` (or your `VITE_MODEL_BASE_URL`). Zero requests contain PDF bytes, text, or audio, and zero scripts/WASM load from external hosts.
  3. After caching models once, toggle **Offline** in DevTools → Network, close & reopen a PDF, and run layout + speech synthesis completely offline.
  4. Click **Close** and inspect **DevTools → Application** (`localStorage`, `sessionStorage`, `IndexedDB`, `Cache Storage`) to confirm zero document residue.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `←` / `→` | Previous / Next sentence |
| `[` / `]` | Decrease / Increase speed (`±0.1×`) |
| `Escape` | Close open popover or Settings drawer |

## Quick Start

```bash
npm install
npm run fixtures:generate
npm run dev
```

Build and preview the production static bundle (works identically at `/` and subpaths such as `/pdf-reader/` on GitHub Pages):

```bash
npm run build
npm run preview
```

### Configuration

- `VITE_MODEL_BASE_URL`: Override the Hugging Face Hub base URL for self-hosting model weights (defaults to `https://huggingface.co`).

### Deploying to GitHub Pages

The repository includes [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml), which automatically runs typecheck + unit tests, builds `dist/`, and publishes to GitHub Pages on every push to `main`. In your repository settings, set **Settings → Pages → Source** to **GitHub Actions**.

### Tests

```bash
npm run typecheck  # Strict TypeScript check
npm test           # Vitest unit & Markdown snapshot tests
npm run test:e2e   # Playwright real-Chromium E2E suite (360px, WASM, MP3, offline, privacy)
```

Place private local PDFs in `fixtures/local/` (git-ignored). Deterministic synthetic fixtures live in `fixtures/synthetic/` (`npm run fixtures:generate`).

## Architecture & Documentation

- `src/core/`: DOM-free, React-free core modules (`DocumentSource`, layout pipeline, Markdown serializer, TTS engines & word timing, streaming audio export, visual summarizers, single typed `worker-protocol.ts`, and isolated Web Workers).
- `src/app/`: Lightweight React + plain CSS interface (zero UI component libraries).
- [docs/decisions.md](docs/decisions.md): Chronological record of all architectural decisions, quantization tests, and real-Chromium benchmarks.
- [docs/extension-plan.md](docs/extension-plan.md): Chrome Manifest V3 Side Panel + Offscreen Document packaging plan.
- [MODELS.md](MODELS.md): Complete registry of model weights, third-party runtimes, and open-source licenses.

## License

Application code is released under the [MIT License](LICENSE). Model weights retain their respective commercial-friendly open licenses documented in [MODELS.md](MODELS.md).
