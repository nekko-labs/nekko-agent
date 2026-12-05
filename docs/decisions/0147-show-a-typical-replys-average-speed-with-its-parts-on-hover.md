---
status: accepted
date: 2026-12-05
---

# 0147. Show a typical reply's average speed, with its parts on hover

## Context

The Models page showed one speed: decode tokens/s at the start of a conversation, for the 16 models in the bundled feed only, from `efficiency x bandwidth / bytes per token` ([0002](0002-bundled-model-feed-with-measured-calibration.md)). People asked for a speed on every build and every way to run a model, as a rough guide for choosing one. Three things stood in the way:

- Decode alone is not what a person waits for. Reading the prompt (prefill) comes first, and on a CPU it can take longer than writing the reply.
- One efficiency could not fit models of different sizes. On an RTX 5090 with llama.cpp b12969, Gemma 4 E4B, Gemma 4 12B and Qwen3.8 27B (Q4_K_M) decode at 249, 147 and 77 tok/s. Their bytes per token put a single efficiency anywhere from 0.45 to 0.69, while a fixed cost per token plus a bandwidth term fits all three within 4%.
- Vulkan, ROCm and the CPU had no measurements of their own and borrowed CUDA's.

## Options considered

1. **Keep decode, add it to every build.** Simple. But it promises a CPU build a speed its replies never reach, and gives no way to explain why two builds differ.
2. **Show decode and prefill side by side.** Exact, but two numbers on every row. Most people do not know which one matters to them.
3. **Show the average over a typical reply, with decode, prefill and the rest on hover.** One number that is what a person waits for, with the parts a hover away. It needs an assumption about the reply, which the hover states.

## Decision

Option 3. A typical reply reads 1,000 new prompt tokens and writes 500, 8,000 tokens into a conversation. The average is its reply tokens over the whole reply's time. Decode at the start stays in the answer as `tokensPerSecond`, and task speed targets are still held to it. Writing is modelled as `bytes / (efficiency x bandwidth) + overhead` per backend, with the KV cache read included. Reading is modelled as `efficiency x FP32 TFLOPS / (2 x active parameters)`. Both are fitted on llama-bench runs and recorded in `feed/source.json`. The feed's format goes to 2, so an older daemon refuses a list whose efficiencies it would misread.

## Consequences

- Every GGUF build on a model's page, and the recommendations, show the same figure and the same breakdown. Builds outside the feed are sized from the feed's knowledge of their family, their name (`35B-A3B`), or their size, and the roughest are marked rough.
- The figure leaves out speculative decoding, which Nekko turns on by default and which helps most on replies that repeat text. The hover says so. Folding it in needs per-workload acceptance rates we do not have.
- The typical reply is an assumption: an agent turn that reads a 30k-token file is slower than shown, and a short chat is faster. If people read the figure as a promise, the hover's wording is the place to fix it, not the number.
- Reading on M1 to M4 Macs (public llama.cpp results), AMD and Intel GPUs (Vulkan measured on NVIDIA), and CPUs without AVX-512 are not our measurements and say so ("rough"). Each new measurement is a row in `calibration.*.basis`.
- See [Hardware-aware model recommendations](../../spec/models/hardware-aware-model-recommendations.md), "Expected speed".
