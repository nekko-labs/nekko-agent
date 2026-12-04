---
status: accepted
date: 2026-11-29
---

# 0129. Run AirLLM as a fourth managed engine, for Hugging Face checkpoints

## Context

People want to run models bigger than their graphics card. AirLLM (Apache-2.0,
`airllm` 4.0.1 on PyPI) does this by loading one transformer layer at a time
from disk, so a 70B model needs about 4 GB of graphics memory. The cost is
speed: every new token reads every layer from disk again. Its README gives no
tokens-per-second figures, only that a reply "can take a while".

AirLLM is a Python library. It has no server and no command-line tool. It reads
original Hugging Face weights (a `config.json` and `.safetensors` files), not
GGUF files or MLX quants. On first use it splits a model into one file per
layer, which takes about the model's size again in free disk (less with 4-bit
or 8-bit compression, which needs an NVIDIA card). On a Mac it runs through MLX
and handles Llama and Mistral-style models only.

Philip asked for users to be able to run it, and for the engines to be
explained and compared in the app and the docs. The speed check is left for
later (a tracked issue).

## Options considered

1. **A connected server, like Ollama, LM Studio or vLLM.** Nothing to build in
   the engine, but AirLLM has no server for us to connect to, so users would
   have to write one.
2. **A model download plus a setup step only, run by llama.cpp or MLX.**
   Neither of them can run AirLLM's layer streaming, so this isn't an option.
3. **A managed engine (a runtime), built like MLX.** We install it with a
   pinned `uv` into its own Python under the engine folder, serve it with a
   small OpenAI-compatible script of our own, and add a model format for
   Hugging Face checkpoints. Chosen: it reuses the install, download, load and
   supervision paths MLX already proved, and it never touches the user's own
   Python.

## Decision

- AirLLM is the runtime `airllm` beside `llama`, `diffusion` and `mlx`. It
  installs `airllm==4.0.1` with uv's `--torch-backend auto` (the PyTorch build
  for this NVIDIA driver, or the CPU one), plus `bitsandbytes` off the Mac and
  `mlx` on it. It is offered on Apple Silicon Macs and on x64 Windows and Linux.
  It is managed only: there is no AirLLM on PATH to find.
- Our script, `airllm_server.py`, is embedded in the engine and runs in that
  Python. It loads one model and answers `/health`, `/v1/models` and
  `/v1/chat/completions` (streaming, tools through the model's chat template,
  Hermes-style `<tool_call>` blocks parsed back into tool calls). It generates
  one reply at a time.
- A Hugging Face checkpoint (a `*ForCausalLM` `config.json` beside safetensors,
  not MLX) is a library row with `format: safetensors`. It is listed only where
  AirLLM runs. "Find new models" can search for these checkpoints, and they
  download as whole folders.
- The one-time layer split runs as part of the first load, not as a separate
  job. It is written under `<engine>/airllm/layers/<model>` (never into a
  borrowed folder such as the Hugging Face cache). A load is refused, with the
  numbers, when the disk cannot hold the split. A first load may take up to
  four hours. Deleting the model or uninstalling AirLLM removes its layers.
- The engine follows the file. The new engine picker in a model's Load settings
  lists every engine with an info icon and a side-by-side comparison, and
  explains what file each other engine needs. The docs page
  [Engines](../engines.md) holds the same comparison.

## Consequences

- People can load models far bigger than their card, and know before they
  start that replies will be slow.
- A second Python runtime to keep working. Its dependencies (PyTorch,
  `transformers`) are resolved at install time, not pinned by us, so a new
  architecture may need a newer `airllm` pin.
- We have no measured speed. The follow-up issue tracks timing it on an NVIDIA
  card and a Mac. If it is too slow even for background work, the answer is to
  hide the engine from chat and offer it only to automations, not to remove
  it.
- Spec: [Running models bigger than the GPU (AirLLM)](../../spec/models/airllm-engine.md).
