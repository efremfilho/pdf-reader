# PDF Reader — Local Neural Voice in the Browser

An open-source (**MIT**), 100% client-side PDF reader that understands multi-column document layout (Docling-style) and reads aloud with synchronized sentence and word highlighting — with **zero backend servers, zero accounts, and zero document persistence**.

Built as a static web app (GitHub Pages ready) and structured so the exact same DOM-free core and workers can be wrapped later as a **Chrome Manifest V3 Extension** ([docs/extension-plan.md](docs/extension-plan.md)).

## Features

- **Multi-column layout understanding:** Runs **Docling Heron** (RT-DETRv2, 17 classes) via ONNX Runtime Web (WebGPU `fp32` / WASM `int8`) with a model-free `HeuristicLayout` fallback and recursive XY-cut reading order across 1-, 2-, and 3-column PDFs. Filters repeating page headers, footers, and rotated margin stamps (e.g., arXiv side IDs), rejoins split paragraphs across columns/pages, undoes end-of-line hyphenation, attaches captions, reconstructs regular tables as GFM grids, and detects scanned PDFs cleanly (OCR is intentionally out of scope).
- **Synchronized local neural speech:**
  - **Supertonic 3** (default, 31 languages including `pt` and `en`, 10 voices `F1`–`F5` / `M1`–`M5`, 44.1 kHz mono) with silence-trimmed weighted word timings.
  - **Kokoro-82M v1.0 Timestamped** (opt-in English voices — US & UK, 24 kHz mono) powered by a pure-JS **MIT** English G2P (`phonemize/en-g2p`, zero GPL / zero eSpeak NG) delivering **native per-word duration timestamps** straight from the ONNX model.
  - Zero-DOM-bloat highlighting via the **CSS Custom Highlight API** (`::highlight(reader-sentence)` and `::highlight(reader-word)`), double-buffered `<audio>` seamless transitions, click-to-read from any sentence, and a 30-second lookahead synthesis queue.
- **Instant playback speed (`0.5×`–`4.0×`):** Presets (`0.8×`–`3×`) and fine slider apply immediately via `playbackRate` + `preservesPitch = true` without restarting or re-synthesizing.
- **Skip controls:** Toggle footnotes, citations (`[1, 2]`, `(Smith et al., 2024)`), URLs, formulas, and tables/figures mode (`Read summary` / `Caption only` / `Skip`).
- **3-tier visual summaries for tables & figures:**
  1. **Chrome Built-in Prompt API** (`LanguageModel` with image input, 0 MB download, language-availability checked).
  2. **Opt-in local VLM** (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`, Apache-2.0, ~716–788 MB, disabled by default until explicitly enabled in Settings).
  3. **Caption-only fallback** (0 MB).
  All AI summaries are explicitly badged (`AI Summary` / `Resumo por IA`) in both the Reader view and exported Markdown.
- **Markdown & streaming MP3/WAV export:** Copy Markdown, download `.md`, or stream-export the entire document at `1×` speed to mono **MP3** via self-hosted Mediabunny + LAME SIMD WASM (with automatic Int16 WAV fallback and cancel support).
- **Bilingual & responsive:** English and Brazilian Portuguese (`pt-BR`) selected from browser language with manual toggle, light/dark themes, adjustable font size, keyboard navigation, and responsive layout down to **360 px** (Chrome Side Panel width).

## Privacy Guarantees & Verification

- **100% local execution:** No backend, no analytics, no telemetry, no CDN fonts, and no CDN JS or WASM at runtime. All scripts, workers, and WASM runtimes are bundled locally under a strict Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`).
- **Zero document persistence:** PDF bytes, extracted text, cropped figures, and synthesized audio live exclusively in transient memory and are released/revoked when closing the document or tab. Only downloaded model weights (`Cache Storage`) and small UI preferences (`localStorage["pdf-reader:prefs"]`) persist — plus a **Clear downloaded models** button clears cached weights anytime.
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
