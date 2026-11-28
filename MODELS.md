# Models & Licenses

This project's application code is licensed under the **MIT License**. Machine learning model weights are downloaded at runtime from the Hugging Face Hub (configurable via `VITE_MODEL_BASE_URL`) and retain their own licenses listed below. No model that prohibits commercial use is included.

| Model | Purpose | Repository / Source | Precision & Size | License | Commercial Use |
| --- | --- | --- | --- | --- | --- |
| **Docling Layout Heron (fp32)** | Document layout analysis (RT-DETRv2, 17 classes) — WebGPU | [`docling-project/docling-layout-heron-onnx`](https://huggingface.co/docling-project/docling-layout-heron-onnx) (`model.onnx`) | fp32 (~171.2 MB) | Apache-2.0 | Yes |
| **Docling Layout Heron (int8)** | Document layout analysis (RT-DETRv2, 17 classes) — WASM fallback only | [`pivozavrus/docling-rs-models`](https://huggingface.co/pivozavrus/docling-rs-models) (`layout_heron_int8.onnx`, quantized from `docling-project/docling-layout-heron-onnx`) | int8 (~68.5 MB) | MIT / Apache-2.0 | Yes |
| **Supertonic 3 (ONNX / Transformers.js)** | Multilingual neural TTS (31 languages incl. `pt` and `en`, 10 preset voices `F1`–`F5`, `M1`–`M5`, 44.1 kHz mono) | [`open-world-group/Supertonic-3-ONNX`](https://huggingface.co/open-world-group/Supertonic-3-ONNX) (repackaged unchanged weights from [`Supertone/supertonic-3`](https://huggingface.co/Supertone/supertonic-3)) | WebGPU: fp16 (~200.5 MB)<br>WASM: `text_encoder` fp32 + `latent_denoiser` q8 + `voice_decoder` fp32 (~207.5 MB) | BigScience Open RAIL-M | Yes (subject to standard Open RAIL-M use-based restrictions) |
| **Qwen3.5 0.8B (ONNX, Opt-In VLM)** | Optional local visual summarization of tables & figures when Chrome Prompt API is unavailable (201 languages incl. `pt` and `en`, non-thinking mode) | [`onnx-community/Qwen3.5-0.8B-ONNX-OPT`](https://huggingface.co/onnx-community/Qwen3.5-0.8B-ONNX-OPT) (quantized from [`Qwen/Qwen3.5-0.8B`](https://huggingface.co/Qwen/Qwen3.5-0.8B)) | WebGPU (`shader-f16`): `embed_tokens` q4f16 + `vision_encoder` fp16 + `decoder_model_merged` q4f16 (~788 MB)<br>WASM / no-f16 fallback: `q4` (~716 MB) | Apache-2.0 | Yes |

## Planned / Upcoming Stages

- **Stage 5 (Second English Voice with Timestamps):** [`onnx-community/Kokoro-82M-v1.0-ONNX-timestamped`](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped) (Apache-2.0) — quantization to be verified in browser before pinning.

## Third-Party Runtime Dependencies (License Check)

All JavaScript and WebAssembly dependencies are MIT, Apache-2.0, BSD, ISC, MPL-2.0, or LGPL-2.0+ (MIT-compatible). No GPL dependencies (such as eSpeak NG or Piper) are used.

- **MP3 Encoding:** Powered by [Mediabunny](https://mediabunny.dev/) and `@mediabunny/mp3-encoder` (MPL-2.0), which bundles an unmodified SIMD WebAssembly build of the [LAME MP3 Encoder](https://lame.sourceforge.io/) 3.100 (LGPL-2.0+).
