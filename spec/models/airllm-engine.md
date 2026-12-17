---
title: "Running models bigger than the GPU (AirLLM) and comparing engines"
area: models
---

# Running models bigger than the GPU (AirLLM) and comparing engines

Requested 2026-11-29. Decision: [0129](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0129-airllm-is-a-managed-engine-for-checkpoints.md). Docs: [Engines](../../docs/engines.md).

## Intent

Someone with a small graphics card wants to run a model far bigger than it, and is willing to wait. AirLLM does that by streaming one layer at a time from disk. People should also be able to see which engine runs a model, why, and how the engines compare, without leaving the app.

## Behavior

- **AirLLM is a fourth managed engine** `[implemented 2026-11-29; engine unit, library, catalog and load tests; not installed or run against a real model]`. It sits under Model Server › Configure › **Runtimes**, beside MLX. It is offered on Apple Silicon Macs and on x64 Windows and Linux. Before installing, it shows the version (`airllm 4.0.1`), the build (NVIDIA or Apple Silicon) and the download size (about 2.6 GB with PyTorch, about 600 MB on a Mac). Install fetches a pinned `uv` as a tracked download, makes a Python under the engine folder and installs AirLLM into it. Nothing goes to the user's own Python or PATH. Uninstall removes the runtime and every model's prepared layers. Models are kept.
- **Hugging Face checkpoints are models of their own** `[implemented 2026-11-29; library tests]`. A folder with a `config.json` naming a `*ForCausalLM` architecture beside `.safetensors` weights, and not an MLX checkpoint, is a library row with the **Safetensors** format. This covers folders in the Hugging Face cache and in any added folder. These rows are listed only where AirLLM runs. On a Mac, a model that isn't Llama or Mistral-style says why it can't run here instead of offering Load. Deleting one through the app also deletes its prepared layers.
- **Find new models searches checkpoints** `[implemented 2026-11-29; catalog test; not run against Hugging Face live]`. Where AirLLM runs, the catalog format choice includes **Safetensors (AirLLM)**. A checkpoint downloads as one folder (weights, config, tokenizer, templates) into `<models>/safetensors/<owner>_<repo>/`. Gated repos use the Hugging Face token already in settings.
- **The first load splits the model once** `[implemented 2026-11-29; load tests with a scripted daemon]`. Before the first load, the engine checks that the disk with the engine folder can hold the split: about the model's size, about 55% of it with 8-bit compression, about 30% with 4-bit. If not, the load is refused with both numbers. The split is written under `<engine>/airllm/layers/<model>`, never into a borrowed folder, and is reused on later loads. A first load may run for up to four hours. Every other load keeps the usual ten-minute limit.
- **Load settings for a checkpoint** `[implemented 2026-11-29; renderer tests and hidden-window evidence; not checked in the packaged app]`: compression (None, 8-bit, 4-bit; NVIDIA only, hidden on a Mac) and the prompt window (default 8,192 tokens, or the model's own limit if smaller). The llama.cpp-only settings are hidden, as they are for MLX. One line warns that replies take seconds to minutes per token, and that the first load splits the model once. Changing compression on a loaded model reloads it (a separate split per compression).
- **Serving** `[implemented 2026-11-29; script self-test; not run against AirLLM]`. Our script answers `/health`, `/v1/models` and `/v1/chat/completions` through the usual model-server proxy. Replies stream token by token on NVIDIA. A reply that offers tools, and any reply on a Mac, arrives whole. Tools go through the model's chat template, and `<tool_call>` blocks come back as tool calls. One reply is generated at a time. A request that names no output limit may run until the prompt window is full (it stopped at 1,024 tokens until 2026-12-02).
- **The engine picker** `[implemented 2026-11-29; renderer tests (option states, keyboard, info without selecting) and hidden-window evidence in Light, Dusk and at 390 px; not checked in the packaged app]`: at the top of every model's Load settings (GGUF and MLX too), an **Engine** row with a rich dropdown lists llama.cpp, MLX-LM and AirLLM. The engine that runs this model's file is selected. The others are listed with what file they need, because the engine follows the file. Each engine has an info icon that opens a side-by-side comparison (what it runs, where, how it works in Nekko Agent, what it's best for, tradeoffs) with a link to the docs page.

## Privacy and security

- Installing reaches GitHub (uv), PyPI, uv's Python mirror and, off the Mac, PyTorch's index. The network switch applies to each one, as it does for MLX.
- The script listens on 127.0.0.1 only and runs with `HF_HUB_OFFLINE=1`, so a load never reaches Hugging Face.
- The layer split is written only under the engine folder. Borrowed model folders stay read-only.

## Not built

- The speed has not been measured (a follow-up issue).
- AirLLM installed by the user outside the app is not detected.
- Vision input: picture parts are dropped from the prompt.
- Splitting ahead of time as a separate download-list job (it happens on the first load).
- Phones have no model library, so nothing changes there.
