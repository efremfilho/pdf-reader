# Models & Licenses

This project's application code is licensed under the **MIT License**. Machine learning model weights are downloaded on demand at runtime from the Hugging Face Hub (configurable via `VITE_MODEL_BASE_URL`) into the browser's Cache Storage and retain their respective licenses listed below. **No model prohibiting commercial use and no GPL runtime dependency are used.**

## Machine Learning Models

| Model | Purpose | Repository / Source | Verified Precision & Size | License | Commercial Use |
| --- | --- | --- | --- | --- | --- |
| **Docling Layout Heron (fp32)** | Document layout detection (RT-DETRv2, 17 classes) — WebGPU | [`docling-project/docling-layout-heron-onnx`](https://huggingface.co/docling-project/docling-layout-heron-onnx) (`model.onnx`) | `fp32` (~171.2 MB) | Apache-2.0 | Yes |
| **Docling Layout Heron (int8)** | Document layout detection (RT-DETRv2, 17 classes) — WASM only | [`pivozavrus/docling-rs-models`](https://huggingface.co/pivozavrus/docling-rs-models) (`layout_heron_int8.onnx`, quantized from `docling-project/docling-layout-heron-onnx`) | `int8` (~68.5 MB) | MIT / Apache-2.0 | Yes |
| **Supertonic 3 (ONNX)** | Default multilingual neural TTS (31 languages incl. `pt` & `en`, 10 voices `F1`–`F5`, `M1`–`M5`, 44.1 kHz mono) | [`open-world-group/Supertonic-3-ONNX`](https://huggingface.co/open-world-group/Supertonic-3-ONNX) (repackaged unchanged weights from [`Supertone/supertonic-3`](https://huggingface.co/Supertone/supertonic-3)) | WebGPU: `fp16` (~200.5 MB)<br>WASM: `text_encoder` fp32 + `latent_denoiser` q8 + `voice_decoder` fp32 (~207.5 MB) | BigScience Open RAIL-M | Yes (subject to standard Open RAIL-M use-based restrictions) |
| **Kokoro-82M v1.0 Timestamped (ONNX)** | Brazilian Portuguese (`pt-BR`: `pf_dora`, `pm_alex`, `pm_santa`, default for PT) & opt-in English (US & UK) TTS with native per-word `durations` timestamps (24 kHz mono) | [`onnx-community/Kokoro-82M-v1.0-ONNX-timestamped`](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped) (exported from [`hexgrad/Kokoro-82M`](https://huggingface.co/hexgrad/Kokoro-82M)) | WebGPU (`shader-f16`): `fp16` (`model_fp16.onnx`, ~163.2 MB)<br>WASM: `q8f16` (`model_q8f16.onnx`, ~86.1 MB) | Apache-2.0 | Yes |
| **Qwen3.5 0.8B (ONNX, Opt-In VLM)** | Opt-in local visual summarization of tables & figures when Chrome Prompt API is unavailable (201 languages incl. `pt` & `en`, non-thinking mode) | [`onnx-community/Qwen3.5-0.8B-ONNX-OPT`](https://huggingface.co/onnx-community/Qwen3.5-0.8B-ONNX-OPT) (quantized from [`Qwen/Qwen3.5-0.8B`](https://huggingface.co/Qwen/Qwen3.5-0.8B)) | WebGPU (`shader-f16`): `embed_tokens` q4f16 + `vision_encoder` fp16 + `decoder_model_merged` q4f16 (~788 MB)<br>WASM / no-f16: `q4` (~716 MB) | Apache-2.0 | Yes |
| **Chrome Built-in Prompt API (Gemini Nano)** | Level 1 visual summarizer when natively provided by Chrome (`LanguageModel` with image input) | Browser built-in (0 MB app download) | Managed by Chrome | Chrome browser terms | N/A (OS/browser component) |

## Third-Party Runtime Dependencies (License Audit)

All bundled JavaScript and WebAssembly dependencies are MIT, Apache-2.0, BSD, ISC, MPL-2.0, or LGPL-2.0+ (MIT-compatible). **Zero GPL dependencies** (such as eSpeak NG or Piper) are included:

- **PDF Parsing & Rendering:** `pdfjs-dist` (`6.5.438`, Apache-2.0) — self-hosted legacy worker.
- **Neural Inference Runtimes:** `onnxruntime-web` (`1.31.1`, MIT) and `@huggingface/transformers` (`4.3.2`, Apache-2.0) — self-hosted WASM/WebGPU runtimes.
- **English G2P Phonemizer (for Kokoro):** `phonemize` (`2.0.1`, MIT; subpath `phonemize/en-g2p`, pure JS, no eSpeak NG / GPL). Dependencies `number-to-words` and `pinyin-pro` are also MIT.
- **MP3 Encoding:** `mediabunny` + `@mediabunny/mp3-encoder` (`^1.66.5`, MPL-2.0), bundling an unmodified SIMD WebAssembly build of [LAME](https://lame.sourceforge.io/) 3.100 (LGPL-2.0+), self-hosted under `mp3/`.
- **UI:** `react` & `react-dom` (`19.3.1`, MIT).
