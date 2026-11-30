# Technical Decisions & Measurements

All architectural decisions, verified model/package selections, and real-browser benchmark measurements are recorded chronologically in this document.

---

## Stage 0 — Foundation & Isolated Browser Proofs (2026-11-27)

### 1. Environment & Verification Context

- **Browser tested:** Chromium `141.0.7390.37` (Playwright) against the production Vite static build (`vite build` + `vite preview`, `base: './'`, strict CSP `<meta>`).
- **Hardware note:** This build/test host is a Linux CPU-only VM (`/sys/class/drm/card0/device -> vgem`, no physical GPU).
  - **WASM numbers** are real single-threaded CPU WebAssembly measurements (matching GitHub Pages without COOP/COEP headers).
  - **WebGPU runs** executed on Chromium's **Google SwiftShader** software Vulkan adapter (`vendor: "google"`, `architecture: "swiftshader"`, without `shader-f16`). This validates the full WebGPU codepath, model loading, ONNX tensor schemas, and output parity end-to-end, while WebGPU latency reflects software emulation rather than physical desktop GPU hardware.
  - Because software WebGPU is ~35× slower than WASM, the app's auto-detector treats fallback/software WebGPU adapters (`swiftshader`, `llvmpipe`, `lavapipe`, `isFallbackAdapter`) as unavailable and defaults automatically to WASM (still allowing manual WebGPU selection).

### 2. Verified Libraries, Models & Critical Runtime Findings

| Component | Chosen Package / Model | Key Finding from Real Browser Verification |
| --- | --- | --- |
| **PDF** | `pdfjs-dist@6.5.438` (`legacy/build/pdf.mjs` + `legacy/build/pdf.worker.min.mjs`) | The modern build uses ES2026 `Map.prototype.getOrInsertComputed`, which fails on Chromium 141. Switching to `pdfjs-dist/legacy/build` resolves this cleanly across Chrome/Edge/Firefox/Safari. Running inside a dedicated `pdf.worker.ts` logs `Setting up fake worker.` (no nested sub-worker), keeps the UI thread unblocked, and renders crisp pixels to `OffscreenCanvas` (139,660 non-white pixels on page 1 at `2×` scale). |
| **ONNX Runtime** | `onnxruntime-web@1.31.1` (and nested `1.31.0-dev` for Transformers.js v4) | Uses `onnxruntime-web/webgpu` (native WebGPU EP, **not** deprecated JSEP whose `AveragePool` lacks `ceil_mode` required by Heron) and `onnxruntime-web/wasm` for WASM. All `.wasm`/`.mjs` runtimes are copied into self-hosted `ort/` and `ort-tf/` at build time — **0 external JS/WASM CDN requests**. |
| **Layout (Heron WebGPU)** | `docling-project/docling-layout-heron-onnx` (`model.onnx`, fp32, Apache-2.0, **163.3 MiB / 171.2 MB**) | Official ONNX export embeds `/255` rescaling and RT-DETRv2 post-processing in-graph: inputs are `uint8` `[1, 3, 640, 640]` + `orig_target_sizes` (`int64` `[1, 2]`), outputs are `labels`, `boxes`, `scores`. Passing `[640, 640]` as `orig_target_sizes` eliminates `[W, H]` vs `[H, W]` ambiguity before rescaling to PDF points. |
| **Layout (Heron WASM)** | `pivozavrus/docling-rs-models` (`layout_heron_int8.onnx`, int8, MIT / Apache-2.0 upstream, **65.4 MiB / 68.5 MB**) | Same quantized graph shipped by `docling.rs`'s official browser demo. Takes `float32` `[1, 3, 640, 640]` (`[0, 1]`) and outputs raw `logits` + `pred_boxes`. Used **strictly on WASM** (never on WebGPU where QDQ diverges). Detected the **exact same 18 regions** as fp32 WebGPU on `synthetic-en-2col.pdf` within ±0–1 pt! |
| **TTS (Supertonic 3)** | `open-world-group/Supertonic-3-ONNX` via `@huggingface/transformers@4.3.2` (Open RAIL-M, unchanged weights from `Supertone/supertonic-3`) | Transformers.js v4 export supports all 31 languages (`<pt>`, `<en>`) and 10 voices (`F1`–`F5`, `M1`–`M5`) at 44.1 kHz mono. Checks `adapter.features.has('shader-f16')` on WebGPU: uses `fp16` (~200 MB) when supported and falls back cleanly to `fp32` (~380 MiB) when `shader-f16` is absent. On WASM, uses `{ text_encoder: 'fp32', latent_denoiser: 'q8', voice_decoder: 'fp32' }` (**197.8 MiB / ~207 MB**). |

### 3. Stage 0 Benchmark Measurements (Chromium 141)

#### Proof 1 — `pdf.js` Worker (`synthetic-en-2col.pdf`, 3 pages, Page 1 @ `2×` scale = `1191 × 1684 px`)
- Extracted **42 text items** with PDF-point bounding boxes + full RGBA raster (`139,660` non-white pixels) in **148–190 ms**.

#### Proof 2 — Docling Heron ONNX Layout (Page 1 of `synthetic-en-2col.pdf`, 18 regions detected)

| Backend & Precision | Download Size | Cold Download | Session Init | Preprocess | Inference (Cold / Cached) | Regions Detected |
| --- | --- | --- | --- | --- | --- | --- |
| **WASM (`int8`, 1 thread)** | **65.4 MiB** (68.5 MB) | 6.69 s | 1.17–1.24 s | 11–16 ms | **2.33 s / 2.52 s** | 18 (92–99% conf.) |
| **WebGPU (`fp32`, SwiftShader SW\*)** | **163.3 MiB** (171.2 MB) | 61.5 s | 1.37–1.42 s | 16–19 ms | 68.8 s / 67.1 s *(SW GPU\*)* | 18 (identical boxes ±1 pt) |

#### Proof 3 — Supertonic 3 Neural TTS (`F1`, 5 inference steps, 44.1 kHz mono)
- Portuguese test sentence (`pt`): *"Olá! Este leitor de PDF roda cem por cento no navegador com voz neural local."* → **7.12 s** audio
- English test sentence (`en`): *"Hello! This PDF reader runs entirely in your browser with local neural speech."* → **6.41 s** audio

| Backend & Dtype | Download Size | Cold Load | Cached Load | TTFA (Cold / Cached) | PT Synth / RTF | EN Synth / RTF |
| --- | --- | --- | --- | --- | --- | --- |
| **WASM (`fp32` enc/voc + `q8` denoiser, 1 thread)** | **197.8 MiB** (~207 MB) | 39.12 s | **2.20 s** | 42.93 s / **5.90 s** | 3.65 s / **0.512** | 3.22 s / **0.502** |
| **WebGPU (`fp32`, SwiftShader SW\*, no `shader-f16`)** | **379.9 MiB** (~398 MB) | 83.69 s | *(incognito quota\*)* | 211.52 s / — | 127.78 s / 17.94 *(SW\*)* | 125.47 s / 19.58 *(SW\*)* |

> \* **Note on SwiftShader & hardware WebGPU:** On a physical desktop GPU with `shader-f16` (Apple Silicon, Intel Iris/Arc, AMD, NVIDIA), Supertonic 3 downloads only ~200 MB (`fp16`) and Heron `fp32` + Supertonic `fp16` run far faster than 1-thread WASM. Even on **1-thread WASM without COOP/COEP**, Supertonic 3 achieves **RTF ~0.50–0.51 (~2× faster than real-time)** and **cached TTFA of 5.90 s** (well inside the 10-second acceptance criterion!).
> \* **Note on incognito Cache Storage quota:** Headless Playwright incognito profiles cap Cache Storage around ~300 MiB (hence `QuotaExceededError` only when caching the 380 MiB `fp32` Supertonic fallback on a non-`shader-f16` adapter; WASM's 263.1 MiB total for Heron + Supertonic fits cleanly even inside incognito).

#### Network & Privacy Verification
- Observed network hosts across all runs: `127.0.0.1`, `huggingface.co`, `us.aws.cdn.hf.co`.
- External scripts or `.wasm` requests: **0**.
- After "Close document": `localStorage`, `sessionStorage`, `IndexedDB`, and document URLs in `Cache Storage` are all empty (verified by automated Playwright test).

### 4. Evaluation of `docling.rs-wasm` (`v2.89.1`, MIT)

We tested `docling.rs-wasm` in Chromium on three synthetic fixtures (`synthetic-en-2col.pdf`, `synthetic-pt-2col.pdf`, `synthetic-en-3col.pdf`):
- **`convert(bytes, filename, 'md')` (text-layer-only, 30–40 ms):** Fast, but emits flat paragraphs with headers/footers/arXiv stamps intact and broken tables/columns (as documented by `docling.rs`).
- **`DigitalConverter` + Heron ONNX (`~4.4 s` for 2 passes on page 1 in WASM):**
  - **Strengths:** Accurately ordered 2-column EN, 2-column PT, and 3-column EN; stripped repeating page headers, footers, and the rotated arXiv side stamp; merged cross-column paragraphs; dehyphenated Portuguese (`proces-samento` → `processamento`); and reconstructed GFM Markdown tables cleanly.
  - **Trade-offs against our app requirements:**
    1. **Bundle size:** Adds **16.06 MB raw (~5.0 MB gzipped)** of `docling_wasm_bg.wasm` to the static bundle and future Chrome extension.
    2. **Non-incremental API:** `DigitalConverter` only emits the document on `finish()`, which resets internal state — conflicting with our requirement to publish page 1 immediately so reading can start before later pages finish, while still merging cross-page continuations.
    3. **Model schema lock-in:** `DigitalConverter` requires raw `(logits, pred_boxes)` Heron tensors (`docling.rs` custom export) rather than the official `docling-project/docling-layout-heron-onnx` (`labels`, `boxes`, `scores`), and still requires our own `HeuristicLayout` fallback + layout debug overlay + heading level hierarchy (`#`–`####`) + footnote-at-end placement.

**Recommendation for Stage 1:** Implement our lightweight, zero-WASM-overhead `src/core/layout/` pipeline (`HeuristicLayout` + `HeronLayout` using `pdfjs-dist` text items + our verified dual-schema Heron worker, recursive XY-cut, geometric table grid reconstruction, and incremental page-by-page emission), and remove `docling.rs-wasm` from `package.json` in Stage 1 to save **~5 MB gzipped** from the web app and future Chrome Extension. (Open for confirmation before starting Stage 1.)

### 5. Follow-up Optimization Note for Stage 1
- Prune unused ONNX Runtime WASM variants (such as deprecated `jsep` and duplicate bundled copies) from `dist/ort/` and `dist/ort-tf/` once we consolidate on a single ORT version or explicit `wasmPaths` mapping, keeping the GitHub Pages deployment lean.

---

## Stage 1 — Document Pipeline, Markdown & Layout View (2026-11-28)

### 1. Architecture & Dependency Cleanup
- Removed `docling.rs-wasm` (`~16 MB` raw / `~5 MB` gzipped) and pruned unused `jsep` / `jspi` ONNX Runtime Web WASM binaries from `public/ort/` and `public/ort-tf/`, reducing the static build output by >100 MB raw.
- Implemented the DOM-free `LayoutAnalyzer` interface in `src/core/types.ts` with two interchangeable implementations:
  1. `HeuristicLayout` (`src/core/layout/heuristic-layout.ts`): model-free geometric fallback using prose-weighted body font estimation, horizontal X-coverage histogram (excluding short table cells so single-column tables never split pages into columns), margin repetition & pattern detection, and figure/table caption heuristics.
  2. `HeronLayout` (`src/core/layout/heron-layout.ts`): delegates to the isolated `heron.worker.ts` (fp32 WebGPU / int8 WASM) with automatic graceful fallback to `HeuristicLayout` if Heron fails to load.

### 2. Core Pipeline Design Decisions
- **Stateful PDF Worker (`src/core/workers/pdf.worker.ts`):** Opens the PDF once (`pdf:open`), extracts pages incrementally (`pdf:extract-page`) with compressed PNG page previews (`pagePng`) for the Layout view, crops visual regions (`pdf:crop-regions`) directly from the cached page `OffscreenCanvas` before releasing uncompressed RGBA buffers, and cleans up on `pdf:close`.
- **Recursive XY-cut (`src/core/layout/xy-cut.ts`):** Attempts vertical column cuts before horizontal cuts, and when full-width elements bridge columns, merges consecutive vertically-splittable bands before recursing. This preserves strict column-first reading order even when neighboring columns have horizontally aligned paragraph breaks, while letting full-width titles, abstracts, and spanning tables break column flow cleanly across 1-, 2-, and 3-column PDFs.
- **Cleanup & Hierarchy (`src/core/layout/pipeline.ts`, `src/core/text-utils.ts`):**
  - Discards `page_header`, `page_footer`, vertical margin stamps (e.g. rotated arXiv IDs), and cross-page repeating normalized margin signatures (ignoring digits).
  - Promotes top-of-page-1 largest heading to H1 (`title`) when Heron labels a title as `section_header`; maps `section_header` to H2–H4 by numbering (`2`, `2.1`, `2.1.1`) or descending font-size ranks.
  - Undoes end-of-line hyphenation (`architec-\ntural`, `proces-\nsamento`), heals hyphenated/cross-column/cross-page split paragraphs, attaches captions to nearest same-column tables/figures, and places all footnotes at the end.
  - Geometric table grid reconstruction (`src/core/layout/table-grid.ts`) produces GFM tables when regular (≥2 rows, ≥2 cols, ≥50% fill, ≥70% multi-cell rows) and falls back cleanly to cropped image + caption when irregular.
  - Detects scanned / image-only PDFs (`< 20` text characters) and surfaces a clear unsupported-OCR notice.

### 3. Verification (Chromium 141 @ 360 px)
- `tsc --noEmit`: 0 errors.
- Vitest: **24/24 unit tests passing** across 6 test files, including **5 verified Markdown snapshots** (`en-1col`, `en-2col`, `en-3col`, `pt-1col`, `pt-2col`) and scanned-PDF detection.
- Playwright E2E (`tests/e2e/stage1-document.spec.ts`): **passed in 28.3 s** at 360 px viewport covering `HeuristicLayout` (3-column), scanned PDF notice, full 3-page incremental `HeronLayout` (`int8` WASM) reading order + cropped table/figure images + Layout overlay view (`#1..#N`) + Copy Markdown + zero external JS/WASM CDN requests + zero console errors + zero document residue in `localStorage`, `sessionStorage`, `IndexedDB`, and `Cache Storage` after closing the document.

---

## Stage 2 — Synchronized Speech Reading, Custom Highlight & Player (2026-11-28)

### 1. Core Synthesis & Timing Architecture (`src/core/tts/`)
- **`TtsEngine` abstraction (`src/core/tts/types.ts`, `supertonic-engine.ts`):** Engine-agnostic interface (`load`, `voices`, `synthesize`, `dispose`) backed by Supertonic 3 (`open-world-group/Supertonic-3-ONNX`) in `supertonic.worker.ts` (always synthesized at `1×` speed with automatic clause chunking below 260 chars / 110 chars for `ko`/`ja` and 80 ms inter-chunk pauses).
- **Silence-Trimmed Word Timing (`src/core/tts/word-timing.ts`):** Scans 10 ms RMS energy frames on the raw Float32 PCM (`detectSpeechBounds`) to trim leading/trailing vocoder silence before distributing active speech time across spoken words weighted by character length + punctuation pause weights (`,`, `;`, `:`, `.`, `!`, `?`, `—`). Maps spoken words back onto `displayText` `WordSpan` indices so skipped citations (`[1, 2]`, `(Smith et al., 2024)`) and URLs never drift or desynchronize word highlighting. Ready to accept native engine timestamps (`applyNativeWordTimings`) for Kokoro in Stage 5.
- **30-Second Lookahead Queue (`src/core/tts/synthesis-queue.ts`):** Synthesizes one sentence at a time ahead of the active anchor up to ~30 s buffered, caches 16-bit mono WAV clips in memory with bounded LRU eviction (`MAX_CACHED_CLIPS = 80`), and immediately cancels/redirects lookahead on click-to-read, prev/next, voice/lang change, or skip-filter change.
- **Reading Queue & Skip Toggles (`src/core/tts/reading-queue.ts`):** Filters footnotes, bracket/parenthetical citations, URLs, formulas, and table/figure mode (`summary` / `caption` / `skip`), announcing visuals naturally (e.g. `Table 1...` / `Tabela 1...` without duplicating labels) and estimating elapsed & remaining time dynamically at the active playback rate.

### 2. Playback & Zero-DOM Highlighting (`src/app/`)
- **Double-Buffered `HTMLAudioElement` (`src/app/audio-controller.ts`):** Alternates two audio elements (`slotA` / `slotB`), preloading sentence `i+1` while sentence `i` plays for an imperceptible seam. Speed changes (`0.5×`–`4.0×` in `0.1` steps + presets `0.8×`–`3×`) apply synchronously via `playbackRate` + `preservesPitch = true` (<10 ms, zero restart, zero re-synthesis).
- **CSS Custom Highlight API (`src/app/highlight.ts`):** Drives `::highlight(reader-sentence)` and `::highlight(reader-word)` via `requestAnimationFrame` reading `audio.currentTime` directly over sentence `Text` nodes — zero per-word `<span>` elements created in the DOM.
- **Auto-Scroll & Shortcuts (`src/app/App.tsx`, `PlayerBar.tsx`):** Smoothly centers the active sentence; manual wheel/touch scroll pauses auto-follow and surfaces a floating "Back to reading" / "Voltar para a leitura" button. Global shortcuts: `Space` (play/pause), `←`/`→` (prev/next sentence), `[`/`]` (speed ±0.1×). Small UI/playback preferences only (`pdf-reader:prefs`) persist in `localStorage`; zero document data ever touches storage.

### 3. Verification (Chromium 141 @ 360 px)
- `tsc --noEmit`: 0 errors.
- Vitest: **32/32 unit tests passing** across 8 test files (including PCM silence trimming, weighted punctuation word timing, citation/URL alignment, skip filters, and 30 s lookahead queue jump/eviction).
- Playwright E2E: **2/2 specs passing (1.5 m)** — `stage1-document.spec.ts` (34.9 s) and `stage2-reading.spec.ts` (50.7 s, WASM Supertonic 3 audio playback, CSS Custom Highlight sentence & word active verification, instant speed preset + `]` shortcut, manual scroll "Back to reading", click-to-read jump, skip toggles, `Space` pause, zero external JS/WASM, zero console errors, zero document storage after closing).

---

## Stage 3 — Markdown & Streaming Int16 MP3/WAV Audio Export (2026-11-28)

### 1. Streaming Int16 MP3 Architecture & Strict CSP (`src/core/export/`, `audio-export.worker.ts`)
- **Zero-`blob:` CSP / Manifest V3 compliance:** Tightened production CSP from `worker-src 'self' blob:` to **`worker-src 'self'`**. Copies `node_modules/@mediabunny/mp3-encoder/dist/bundles/mediabunny-mp3-encoder.worker.js` (`379 KB`, LAME 3.100 SIMD WASM) into `public/mp3/` at build/dev time and sets `globalThis[Symbol.for('@mediabunny/mp3-encoder:workerUrl')]` inside `audio-export.worker.ts` before registering the custom encoder.
- **Memory-bounded 100-page safety:** Audio export (`src/core/export/audio-exporter.ts`) reuses already-cached WAV clips via `extractInt16FromWav()` (zero redundant synthesis), synthesizes remaining sentences one-by-one at `1×` speed, converts `Float32Array` → `Int16Array` immediately, inserts natural inter-sentence/inter-block pauses (`160 ms` same block, `420 ms` between blocks, `520 ms` after titles/headings), and streams each `Int16Array` chunk directly into Mediabunny's `AudioSampleSource` (`format: 's16'`, mono, 96 kbps MP3) closing each `AudioSample` immediately. Only compressed MP3 packets accumulate (~12 KB/s).
- **Automatic WAV fallback & cancellation:** If MP3 initialization or mid-stream encoding fails, `exportReadingQueueAudio` transparently retries in Int16 WAV mode (`encodeInt16ChunksToWav`) and notifies the user. Clicking Cancel aborts via `AbortSignal` and calls `export:cancel` + terminates the encoder worker immediately.
- **Licensing:** `mediabunny` and `@mediabunny/mp3-encoder` are licensed under **MPL-2.0**; the bundled LAME 3.100 MP3 encoder is **LGPL-2.0+** (MIT-compatible, no GPL). Attribution added to `MODELS.md`.

### 2. Verification (Chromium 141 @ 360 px, `worker-src 'self'`)
- `tsc --noEmit`: 0 errors.
- Vitest: **36/36 unit tests passing** across 9 test files (including Int16 WAV round-trip, pause scheduling, cached clip reuse, automatic WAV fallback, and AbortSignal cancellation).
- Playwright E2E: **3/3 specs passing (4.1 m)** — `stage3-export.spec.ts` uploaded `synthetic-en-1col.pdf` via `<input type="file">`, downloaded and verified `synthetic-en-1col.md`, exported `synthetic-en-1col.mp3` via the self-hosted `mp3/mediabunny-mp3-encoder.worker.js` under strict `worker-src 'self'` CSP, verified MP3 headers and decoded the resulting MP3 in Chromium's native `AudioContext.decodeAudioData()` (mono, >15 s duration, non-silent RMS > 0.01), with 0 external JS/WASM requests and 0 console errors.

---

## Stage 4 — 3-Tier Visual Summarization for Tables & Figures (2026-11-28)

### 1. Architecture (`src/core/visual/`, `src/app/chrome-prompt-summarizer.ts`, `vlm.worker.ts`)
- **DOM-free `VisualSummarizer` interface (`src/core/visual/types.ts`)** with three priority tiers evaluated strictly in order:
  1. **Level 1 — Chrome Built-in Prompt API (`src/app/chrome-prompt-summarizer.ts`):** Runs on the main window (Chrome's `LanguageModel` API is not available in Web Workers), downloads **0 MB**, and explicitly checks `LanguageModel.availability({ expectedInputs: [{ type: 'image' }, { type: 'text', languages: [lang] }], expectedOutputs: [{ type: 'text', languages: [lang] }] })` so unsupported languages (e.g., Portuguese before Chrome ships multimodal `pt`) fall through cleanly without producing wrong-language summaries.
  2. **Level 2 — Opt-in Local VLM (`src/core/visual/vlm-summarizer.ts` + `src/core/workers/vlm.worker.ts`):** Strictly disabled by default (0 downloads until the user explicitly enables it in Settings, where the `~716–788 MB` download size is shown upfront). Runs inside an isolated Web Worker using `@huggingface/transformers@4.3.2` with self-hosted `ort-tf/` WASM and `VITE_MODEL_BASE_URL`. Resizes cropped visual PNGs to ≤448 px max edge before vision encoding.
  3. **Level 3 — Caption-only fallback (`src/core/visual/caption-summarizer.ts`):** Always available, 0 MB, reads only the PDF's own caption.
- **Selected VLM Candidate (`onnx-community/Qwen3.5-0.8B-ONNX-OPT`, Apache-2.0):**
  - Chosen over `SmolVLM2-500M` (weak PT support) and `FastVLM-0.5B` (Apple-sample-code license ambiguity, EN-centric).
  - Supports **201 languages including `pt-BR` and `en`**, runs natively via `qwen3_5` in `@huggingface/transformers@4.3.2` in non-thinking mode by default (`max_new_tokens: 110`, `do_sample: false`), using `embed_tokens: q4f16`, `vision_encoder: fp16`, `decoder_model_merged: q4f16` (~788 MB) on hardware WebGPU with `shader-f16`, and `q4` (~716 MB) on WASM / non-f16 fallback.
- **Grounded Prompts & Clear AI Attribution (`src/core/visual/prompts.ts`, `ReaderView.tsx`, `markdown.ts`):**
  - Prompts pass **both** the cropped PNG image and the PDF's extracted caption + reconstructed table cells (`tableRows` / `rawTableText`) so numbers stay grounded in PDF text rather than vision-only guesses.
  - `cleanSpokenSummary()` strips `<think>...</think>` blocks, Markdown formatting, AI label prefixes, and limits spoken output to at most two concise sentences.
  - AI summaries are always visually badged (`AI Summary` / `Resumo por IA`) in Reader view and exported as `> **AI Summary:** ...` in Markdown, never disguised as original author text.
- **Ahead-of-Reading Background Scheduling & Incremental Race-Condition Fixes (`src/core/visual/background-summarizer.ts`, `App.tsx`):**
  - `orderVisualBlocksAhead()` prioritizes tables/figures immediately ahead of the active reading block index before wrapping around.
  - Stable geometric keys (`visualBlockKey`: `pageIndex:type:x0,y0`) keep summary caching and attempt tracking immune to block ID renumbering across incremental `onPageReady` updates.
  - Aborted in-flight summarizations roll back their attempted key so retries never skip visuals; completed summaries write synchronously to `summaryCacheRef` before functional `setDoc` rehydration.
  - Removed unnecessary `programmaticScrollUntilRef` gating on `wheel` and `touchmove` listeners (`scrollIntoView()` never fires those user input events), making manual scroll pause auto-follow reliably even at 2×–4× speed.

### 2. Verification (Chromium 141 @ 360 px)
- `tsc --noEmit`: 0 errors.
- Vitest: **41/41 unit tests passing** across 10 test files (including grounded PT/EN prompt generation, `cleanSpokenSummary`, 3-tier priority & language availability, ahead-of-reading ordering, and abort-retry rollback).
- Vite build: `dist/assets/vlm.worker-BgGhh4SO.js` (527.5 KB); clean build in 5.21 s.
- Playwright E2E: **4/4 specs passing (3.6 m)** — `stage1-document.spec.ts` (27.4 s), `stage2-reading.spec.ts` (52.0 s), `stage3-export.spec.ts` (2.2 m), and `stage4-visual-summary.spec.ts` (1.2 s: verifies Chrome Prompt API language-availability gating for `en` vs `pt`, image Blob + extracted table cell prompt payload, `AI Summary` badges in UI and `> **AI Summary:**` in downloaded `.md`, caption-only fallback on `pt`, visible `716–788 MB` VLM opt-in button, 0 unprompted Hugging Face downloads, and 0 console errors).

---

## Stage 5 — Kokoro-82M Timestamped EN Voice, Offline Mode, Polish, Extension Plan & GitHub Pages (2026-11-29)

### 1. Kokoro License & Pure-JS G2P Decision (`src/core/tts/kokoro-phonemize.ts`)
- **Why we did NOT install `kokoro-js`:** Live npm inspection revealed `kokoro-js@1.2.1` pins outdated `@huggingface/transformers@^3.5.1` (conflicting with our v4) and depends on `phonemizer@1.2.1`, which wraps **eSpeak NG** (GPL-3.0) — violating our strict MIT / zero-GPL rule.
- **MIT replacement (`phonemize@2.0.1` via `phonemize/en-g2p`):** Pure JavaScript English G2P (MIT license; dependencies `number-to-words` and `pinyin-pro` are also MIT — **zero GPL**). Importing `EnglishG2P` directly from `phonemize/en-g2p` avoids bundling `anyascii.json` (saving 838 KB), supports both `en-US` and `en-GB` (RP) dialects, expands numbers/abbreviations, tags POS for homographs, and preserves per-word surface token ranges `[paddedStart, paddedEnd]` into Kokoro's padded `[0, ...tokenIds, 0]` sequence.
- **Native Word Timestamps (`durationsToWordTimings`):** `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (Apache-2.0, 24 kHz mono) outputs both `waveform` and `durations` (`dims: [1, N]`, ~600 samples / 25 ms per unit, including leading pad silence at index 0). Summing `durations[paddedStart..paddedEnd]` scaled strictly to `waveform.length / 24000` feeds exact native word timestamps straight into `applyNativeWordTimings()` (no heuristic alignment drift).

### 2. Kokoro Quantization Verification in Real Chromium 141 (WASM, 1 thread)

Benchmarked directly against `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` (`voices/af_heart.bin`) on both short (`Hello world.`) and medium (`How could I know? It's an unanswerable question.`) utterances:

| ONNX File | Precision | Size | Session Init | Short Synth / ZCR | Medium Synth / RTF / ZCR | RMS / Peak / Clip / NaN | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `onnx/model_quantized.onnx` | `q8` | 88.08 MiB | 751 ms | 1221 ms / **0.2374** | 2425 ms / 0.729 / **0.1953** | 0.0697 / 0.451 / 0% / 0 | **Rejected** — reproduces reported high-frequency static/buzzing (~2× normal ZCR) |
| `onnx/model_q8f16.onnx` | `q8f16` | **82.09 MiB** | 1458–1476 ms | 1364–1369 ms / **0.1129** | 2626–2659 ms / **0.802–0.812** / **0.1294** | 0.0706 / 0.500 / 0% / 0 | **Selected for WASM** — matches `fp16` clean ZCR (0.1294 vs 0.1302) & RMS (0.0706 vs 0.0711), smaller download, faster than real-time on 1-thread WASM |
| `onnx/model_fp16.onnx` | `fp16` | 155.67 MiB | 1442 ms | 2182 ms / **0.1093** | 4468 ms / 1.334 / **0.1302** | 0.0711 / 0.453 / 0% / 0 | **Selected for WebGPU (`shader-f16`)** — full half-precision reference |

### 3. Multi-Engine Routing, Offline Reliability, Polish & Bundle Hygiene
- **Composite Lazy Engine (`src/core/tts/multi-engine.ts`, `kokoro-engine.ts`, `kokoro.worker.ts`):** Routes cleanly between Supertonic 3 (default, 44.1 kHz, PT & EN) and Kokoro-82M (opt-in EN voices `Heart`, `Bella`, `Sarah`, `Adam`, `Michael`, `Emma`, `George` in a single `<optgroup>` Voice selector — zero extra UI clutter at 360 px). Neither engine downloads weights until a voice belonging to it is used; switching speech language to `pt` automatically falls back from Kokoro to Supertonic `F1`. Audio export (`audio-exporter.ts`) queries `sampleRateForVoice()` so MP3/WAV exports match 24 kHz for Kokoro and 44.1 kHz for Supertonic.
- **Offline Reopen Fix (`src/app/App.tsx`):** Reuses the warm `pdf.worker` across documents (calling `pdf:close` to destroy `PDFDocumentProxy` and release all canvases/bytes without re-fetching `pdf.worker.min.mjs`), enabling 100% offline reopening and synthesis once models are cached.
- **Bundle Deduplication (`vite.config.ts`):** Strips unused Vite-emitted `dist/assets/ort-wasm-*.wasm` duplicates (~69 MB raw) since every worker loads strictly from self-hosted `ort/` and `ort-tf/`, reducing `dist/` from ~158 MB to **98 MB** (main UI bundle `108.1 KB` gzipped, CSS `2.9 KB` gzipped).
- **Accessibility, i18n & Deployment:** Complete `en` and `pt-BR` coverage (including dynamic `<html lang>`, localized ARIA labels, `Escape` to close popovers/Settings, keyboard `Enter`/`Space` on file chooser, `.compact-select` bounded to prevent overflow at 360 px). Added [docs/extension-plan.md](extension-plan.md), finalized [README.md](../README.md) & [MODELS.md](../MODELS.md), and added [.github/workflows/deploy-pages.yml](../.github/workflows/deploy-pages.yml).

### 4. Verification (Chromium 141 @ 360 px)
- `tsc --noEmit`: 0 errors.
- Vitest: **47/47 unit tests passing** across 11 files (including MIT Kokoro G2P normalization, US/UK dialects, 510-token chunking, exact `durationsToWordTimings` math, and `MultiTtsEngine` lazy routing).
- Vite build: clean in 6.71 s (`dist/` = 98 MB, 0 unused `assets/ort-wasm-*.wasm` duplicates).
- Playwright E2E on final build:
  - `stage1-document.spec.ts` (Heron WASM, Layout overlay, scanned PDF, zero-storage privacy @ 360 px): **passed**.
  - `stage4-visual-summary.spec.ts` (Chrome Prompt API language check, image + table cells, AI Summary UI/Markdown badges, opt-in VLM @ 360 px): **passed (812 ms)**.
  - `stage5-kokoro-offline-polish.spec.ts` (Kokoro `q8f16` real synthesis with `data-timing-source="native"` word highlights, PT auto-fallback, `pt-BR` + dark theme + `Escape`, **100% offline** `context.setOffline(true)` reopen & playback, zero 404s, zero external JS/WASM, ≤2 px overflow @ 360 px): **passed (1.8 m)**.
### 5. Post-Deploy Real-User Refinements (2026-11-29)
- **Eliminated per-sentence `F1.bin` network fetches (`src/core/workers/supertonic.worker.ts`):** Passing a URL string for `speaker_embeddings` caused Transformers.js to `fetch()` + 302-redirect `voices/F1.bin` (52.3 kB) from Hugging Face on *every single sentence* (1–5 s latency per sentence and breaking offline Supertonic playback). Caching the decoded `Float32Array` once via `fetchModelArrayBuffer()` + worker RAM `Map` drops playback network requests to **0**.
- **Native Brazilian Portuguese (`pt-BR`) via Kokoro-82M (`src/core/tts/kokoro-pt-br-g2p.ts`):** Confirmed Supertonic 3 only exposes a single `<pt>` token whose corpus leans toward European Portuguese (`pt-PT`). Added a pure-JS **MIT** Brazilian Portuguese G2P (zero GPL / zero eSpeak NG: palatalized `ti`/`di` → `ʧ`/`ʤ`, vocalized coda `-l` → `w`, nasal diphthongs, Portuguese numbers/ordinals/acronyms) paired with Kokoro-82M's official `pt-BR` voices (`pf_dora`, `pm_alex`, `pm_santa`), making `kokoro:pf_dora` the default for Portuguese PDFs (genuine `pt-BR` accent, native word timestamps, and 2.5× smaller ~82 MiB WASM download).
- **Single Unified Loading & Instant Play (`src/app/audio-controller.ts`, `App.tsx`):** Added silent `prewarm()` triggered seamlessly right after Page 1 renders (in `heron` mode or when models are cached) under a single unified progress banner, pre-loading the voice model and pre-synthesizing sentence 1 so clicking Play starts audio immediately instead of triggering a frustrating second loading phase.
- **Self-Hosted Inline ORT Factory (`src/core/ort-wasm.ts`):** Pre-fetches `.wasm` with retries into `wasmBinary` + `{ wasm }` (no external `.mjs` URL) on single-threaded hosts, eliminating runtime dynamic `import('.../ort-wasm-simd-threaded*.mjs')` errors.
