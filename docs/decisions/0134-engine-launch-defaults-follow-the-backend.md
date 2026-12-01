# 0134 - The built-in engine's launch defaults follow its backend

**Date:** 2026-12-01
**Status:** Accepted

## Context

The built-in engine started every model with the same `llama-server` flags on
every machine: a q8_0 KV cache, llama.cpp's 512-token micro-batches and
`--spec-default` (the n-gram drafter). The q8_0 default came from a Metal
measurement (#3325), where it made decode faster. On an RTX 5090 (#3825) the
same flags left speed behind: q8_0 cost decode speed, 2048-token batches made
prompt processing 12-20% faster, and Qwen3.8's own MTP head took decode from
71 to 114 tok/s.

## Decision

The engine's defaults are chosen per backend, from the installed build's
recorded `backend`:

- **CUDA:** f16 KV cache (q8_0 only as the planner's fallback to keep a
  context), `--batch-size 2048 --ubatch-size 2048`, and
  `--spec-type draft-mtp,ngram-mod` for a model whose GGUF has an MTP head and
  sits wholly on the GPU.
- **Everything else** (Metal, Vulkan, ROCm, CPU, an external `llama-server`):
  the previous defaults, until measured on that backend.

A load that names a value keeps it. The backend is recorded once per process
when the install is read (`capacity::set_engine_backend`); the renderer mirrors
it from the engine status (`setEngineBackend`) so its readouts match.

## Reasons

1. **Measured, not assumed.** Each CUDA change has a flag-by-flag number on the
   pinned build; none was measured on Metal, where q8_0 is known to help.
2. **Memory stays honest.** f16 doubles the cache, so the planner keeps q8_0 as
   a fallback rather than shrinking the context, and MTP (about a gigabyte more)
   is only used when the whole model is on the GPU.

## Alternatives considered

- **One set of defaults everywhere.** Either keeps the CUDA loss or overrides
  the Metal measurement.
- **MTP on every backend.** LM Studio does, and it is likely to help on a Mac,
  but it is unmeasured there: left for a Mac run.
- **Re-plan every preset saved with q8_0.** Would also override a q8_0 the
  user chose. Instead only presets the planner wrote are planned again: they
  still carry `budgetFraction`, which the load drawer never saves (2026-12-01).
