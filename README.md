# PDF Reader — Local Neural Voice in the Browser

An open-source (MIT), 100% client-side PDF reader that understands multi-column document layout and reads aloud with synchronized sentence and word highlighting — with zero backend servers, zero accounts, and zero document persistence.

> **Current status:** Stage 4 complete (Document pipeline, synchronized Supertonic 3 reading with Custom Highlight, Markdown & streaming Int16 MP3/WAV export, and 3-tier local visual summaries for tables & figures via Chrome Prompt API → opt-in Qwen3.5-0.8B VLM → caption fallback). See [docs/decisions.md](docs/decisions.md) for technical decisions and measurements.

## Privacy Guarantees

- **100% local execution:** No backend, no analytics, no error reporting, no CDN fonts, and no CDN JS/WASM at runtime.
- **Zero document persistence:** PDF bytes, extracted text, and synthesized audio live only in memory and are released when closing the document or tab. Only model weights (downloaded from Hugging Face Hub or your `VITE_MODEL_BASE_URL`) and small UI preferences are cached.
- **Verifying in DevTools:** Open **DevTools → Network**, filter by all requests, and open a PDF:
  1. On first run, the only external requests are model weight downloads from `huggingface.co` / `*.hf.co` (or your configured `VITE_MODEL_BASE_URL`). Zero requests carry any PDF bytes, extracted text, or audio.
  2. Once models are cached, you can switch the browser to **Offline** in DevTools and run layout + speech synthesis completely offline.

## Quick Start

```bash
npm install
npm run fixtures:generate
npm run dev
```

To build and preview the production static bundle (compatible with GitHub Pages):

```bash
npm run build
npm run preview
```

### Configuration

- `VITE_MODEL_BASE_URL`: Base URL for model weight downloads (defaults to `https://huggingface.co`).

### Tests & Benchmarks

```bash
npm run typecheck
npm test          # Vitest unit tests
npm run test:e2e  # Playwright browser proof & privacy smoke test
```

Place your own private test PDFs in `fixtures/local/` (git-ignored). Synthetic test fixtures are generated deterministically via `npm run fixtures:generate` into `fixtures/synthetic/`.

## Architecture (Extension-Ready)

- `src/core/`: DOM-free, React-free core modules (`DocumentSource`, document types, Heron codec, WAV encoder, model cache, single typed `worker-protocol.ts`, and isolated Web Workers).
- `src/app/`: Lightweight React + plain CSS interface, responsive down to 360 px (Chrome Side Panel width).

## License

Application code is released under the [MIT License](LICENSE). Model weights retain their respective open licenses documented in [MODELS.md](MODELS.md).
