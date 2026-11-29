# Chrome Manifest V3 Extension Migration Plan

This document describes how the current web application is structured so it can be wrapped as a **Chrome Manifest V3 (MV3) Extension** with minimal glue code and zero rewrites of the core document, layout, TTS, export, or visual-summarization pipelines.

---

## 1. Architectural Invariants Already in Place

Every MV3 constraint was built into the codebase from Stage 0:

1. **Strict `core/` vs `app/` separation:**
   - `src/core/` has **zero** DOM, `window`, or React dependencies. Every algorithm (PDF extraction, Docling Heron layout, recursive XY-cut, table grid reconstruction, Markdown export, Supertonic 3 & Kokoro TTS engines, silence-trimmed / native word timing, streaming MP3/WAV export, and VLM summarization) runs cleanly inside Web Workers or an MV3 Offscreen Document.
2. **Single typed worker protocol (`src/core/worker-protocol.ts`):**
   - All inference and media work already communicates through typed, structured-clone / transferable message unions (`PdfWorker*`, `LayoutWorker*`, `TtsWorker*`, `AudioExportWorker*`, `VlmWorker*`).
   - In the extension, `src/app/worker-clients.ts` simply swaps direct `new Worker(...)` transport for a `chrome.runtime.Port` bridge to the Offscreen Document using the **exact same message types**.
3. **Zero remote scripts, zero remote WASM, zero `blob:` workers:**
   - Production CSP is already `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'`.
   - `pdfjs-dist`, `onnxruntime-web` (`ort/`, `ort-tf/`), and Mediabunny's LAME MP3 encoder worker (`mp3/`) are 100% self-hosted in `dist/`.
   - Relative asset paths (`base: './'` + `resolveAppAssetUrl()`) resolve identically under `https://...github.io/pdf-reader/` and `chrome-extension://<id>/`.
4. **Side Panel ready (`360 px` width):**
   - All views (Empty screen, Reader, Layout debug overlay, Settings drawer, and floating `PlayerBar`) are tested at `360 × 800 px` in Playwright E2E tests.
5. **Pluggable `DocumentSource` (`src/core/document-source.ts`):**
   - The pipeline reads PDFs only through `DocumentSource` (`id`, `name`, `readBytes()`), currently backed by `FileDocumentSource` and `BufferDocumentSource`.
6. **Zero document persistence:**
   - Document bytes, extracted text, cropped images, and synthesized audio live exclusively in transient memory and are cleared on close. Only model weights (Cache Storage) and tiny UI preferences persist.

---

## 2. Target Extension Directory Layout

When building the extension target (as a separate Vite entry / build mode `vite.extension.config.ts`):

```text
extension/
  manifest.json            # Manifest V3 declaration
  background.ts            # Service worker: sidePanel toggle + offscreen lifecycle
  offscreen.html           # Hosts offscreen.ts (AUDIO_PLAYBACK + WORKERS)
  offscreen.ts             # Owns audio playback + existing src/core/workers/*
  sidepanel.html           # Loads src/app/main.tsx inside the 360px Side Panel
  active-tab-source.ts     # Implements DocumentSource for the active tab's PDF
```

No files inside `src/core/` need modification.

---

## 3. Minimal `manifest.json` (Manifest V3)

Request the smallest possible permission set — **never** `<all_urls>` or broad `host_permissions` for user web browsing:

```json
{
  "manifest_version": 3,
  "name": "Local Neural PDF Reader",
  "version": "1.0.0",
  "description": "100% local in-browser PDF reader with neural voice and synchronized highlights.",
  "permissions": [
    "activeTab",
    "sidePanel",
    "offscreen"
  ],
  "host_permissions": [
    "https://huggingface.co/*",
    "https://*.hf.co/*",
    "https://cdn-lfs.huggingface.co/*",
    "https://cdn-lfs-us-1.huggingface.co/*",
    "https://cdn-lfs-eu-1.huggingface.co/*"
  ],
  "action": {
    "default_title": "Read this PDF aloud"
  },
  "side_panel": {
    "default_path": "sidepanel.html"
  },
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "content_security_policy": {
    "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none';"
  }
}
```

- `activeTab`: grants temporary read access strictly to the current tab when the user clicks the extension icon (and never passively monitors browsing).
- `sidePanel`: opens the `360 px` Reader UI beside the active PDF tab.
- `offscreen`: enables a single offscreen document for continuous neural audio playback and Web Workers even if the user collapses the Side Panel or switches tabs.
- `host_permissions`: restricted strictly to model weight hosts (or the user's custom `VITE_MODEL_BASE_URL`).

---

## 4. Opening the Active Tab's PDF (`ActiveTabPdfDocumentSource`)

Implement `DocumentSource` (`src/core/document-source.ts`) for Chrome tabs displaying a PDF:

1. User clicks the extension action icon → `background.ts` opens the Side Panel (`chrome.sidePanel.open({ tabId })`) and reads `tab.url` via `activeTab`.
2. **HTTP/HTTPS PDF (`tab.url` ends with `.pdf` or `document.contentType === 'application/pdf'`):**
   - Execute a one-shot read inside the active tab (with `activeTab` grant) or fetch with `credentials: 'include'` from the page context so authenticated/intranet PDFs stay strictly local and reuse the user's session without exporting cookies.
   - Transfer the `ArrayBuffer` directly into `ActiveTabPdfDocumentSource.readBytes()`.
3. **Local `file://` PDFs:**
   - If the user has not enabled *"Allow access to file URLs"* in `chrome://extensions`, gracefully prompt them to either toggle that switch or drop the PDF directly onto the Side Panel dropzone (which already works via `FileDocumentSource`).
4. **Non-PDF tabs:**
   - The Side Panel opens on the familiar dropzone screen so the user can drop any local PDF file directly.

---

## 5. Persistent Audio & Workers via Offscreen Document

Because Chrome MV3 Service Workers are ephemeral (suspended after ~30 s idle) and cannot play `<audio>` or host long-lived WebGPU sessions:

1. `background.ts` ensures a single offscreen document exists via:
   ```ts
   await chrome.offscreen.createDocument({
     url: 'offscreen.html',
     reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK, chrome.offscreen.Reason.WORKERS],
     justification: 'Run local ONNX layout/TTS workers and play synchronized audio while reading PDFs.',
   });
   ```
2. `offscreen.ts` instantiates the existing workers (`pdf.worker.ts`, `heron.worker.ts`, `supertonic.worker.ts`, `kokoro.worker.ts`, `vlm.worker.ts`, `audio-export.worker.ts`) and owns the `SynchronizedAudioPlayer` audio elements.
3. The Side Panel connects over `chrome.runtime.connect({ name: 'reader-ui' })`:
   - Receives live `PlayerSnapshot` ticks (active sentence ID, active word, elapsed/remaining clock) to drive `ReaderHighlighter` (`CSS.highlights`) inside the Side Panel DOM.
   - Sends control events (`play`, `pause`, `seek`, `setSpeed`, `setVoice`, `closeDoc`).
   - Closing the Side Panel keeps audio playing uninterrupted; reopening it immediately re-syncs to the active sentence and word.
   - Clicking **Close** releases all PDF bytes, audio blobs, and closes the offscreen document when idle.

---

## 6. Built-in Chrome Prompt API in Extensions

- Chrome's built-in Prompt API (`LanguageModel` with image input) is exposed to Chrome Extension pages (available natively since Chrome 138).
- `src/app/chrome-prompt-summarizer.ts` runs directly inside the Side Panel window (or Offscreen Document window) and checks `LanguageModel.availability({ expectedInputs, expectedOutputs })` with the document's language — preserving the exact 3-tier priority:
  1. Chrome Prompt API (0 MB download)
  2. Opt-in `Qwen3.5-0.8B` local VLM in `vlm.worker.ts`
  3. Caption-only fallback

---

## 7. Bundle Size & Web Store Packaging Notes

- Keep the extension package lean:
  - Vite already strips unused `dist/assets/ort-wasm-*.wasm` duplicates (~69 MB saved) and prunes deprecated `jsep`/`jspi` ORT builds.
  - Because `onnxruntime-web@1.31.1` (root) and `@huggingface/transformers`'s nested ORT currently ship separate `ort/` and `ort-tf/` directories (~82 MB uncompressed / ~20 MB compressed total), unifying onto a single ONNX Runtime version once `@huggingface/transformers` updates its peer/nested pin will cut another ~40 MB raw (~10 MB compressed) from the Chrome Web Store `.zip`!
  - All ML model weights remain downloaded on demand into the extension origin's `Cache Storage` (never bundled inside the `.zip`), and the existing **Clear downloaded models** button clears them cleanly.
  - No synthetic test PDFs need to be bundled in the extension build (only in the web demo build).
