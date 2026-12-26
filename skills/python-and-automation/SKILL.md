---
name: Python, FastAPI & Local AI Automation
description: Fast Python 3.12 workflows with uv, ruff linting, FastAPI servers, and CUDA/ONNX troubleshooting.
tags: [python, fastapi, ruff, cuda, automation]
---

# Python & Local AI Automation Playbook

## 1. Linting & Code Quality
- Run `ruff check .` (pre-installed in Distragent's tools PATH) after editing any `.py` file for instant sub-50ms syntax, import, and bug checks.
- Prefer explicit UTF-8 encoding (`encoding="utf-8"`) when reading/writing files on Windows.

## 2. Local AI & CUDA Services
- Always pin compatible CUDA runtime wheels (e.g. `onnxruntime-gpu<1.24` for CUDA 12 + cuDNN 9 alongside `faster-whisper`/`ctranslate2`; remove CPU `onnxruntime` if pulled transitively so it does not shadow `CUDAExecutionProvider`).
- Use `soundfile` + NumPy for in-memory WAV decoding rather than spawning external `ffmpeg` or PyAV subprocesses.
- Expose a lightweight `GET /health` endpoint reporting active execution providers and loaded models.
