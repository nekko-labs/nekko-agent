# 0146: Engine probes a model on install rather than consulting a hand-kept table

Date: 2026-12-05. Status: accepted.

## Context

When a model group finishes downloading, Nekko Agent needs to know whether the installed engine can actually read it. Before this decision, compatibility was detected by two mechanisms:

1. `minEngineBuild` in the GGUF header — the model author's declaration of the minimum build.
2. A hand-kept `minEngineBuild` table in the codebase — a fallback for models that did not carry the header key.

Qwen4 35B A3B (arch `qwen4exp`, tokenizer `qwen4`) exposed a gap: it failed on llama.cpp b12658 with `unknown pre-tokenizer type: 'qwen4'` even though the GGUF header did not carry a `minEngineBuild` key, and the app table did not know about it. PRs #4163/#4165 moved the managed-engine pin to b12969 and improved the error message, but the underlying problem — a probe that depends on what the author remembered to record and what the app team remembered to add — remained.

## Decision

**Use the engine as the authority.** After every model group download completes, run a vocab-only probe:

```
llama-tokenize -m <first_shard> -p hi --ids --verbose
```

- Exit 0 means the engine can read the model.
- Non-zero means it cannot; `--verbose` output contains the reason (e.g. `unknown pre-tokenizer type: 'qwen4'`).

The probe result is stored on the library row as `engineReads: { version, ok, reason }`, keyed by engine version. `load_check` reads it and blocks a managed engine when `ok` is false and the stored version matches the one in use. A verdict from a different engine version is ignored — it clears itself after the next probe.

**Auto-update to pin if behind.** When the probe fails and `builds::outdated_llama` says the installed engine is older than the pin, queue an engine install within the same download group so the user sees one coherent progress item. Re-probe after the engine update.

**Offer newest release if the pin still fails.** When the probe fails on an engine at or newer than the pin, record the verdict and offer a one-click install of the newest llama.cpp release (not through the 7-day soak). Re-probe after.

**Probe is skipped for:** non-llama modalities (image, audio, diffusion, Basalt, flyx, MLX), no engine installed, `llama-tokenize` absent next to the server binary, and external (user-supplied) engines.

## Alternatives considered

**Keep the hand-kept `minEngineBuild` table.** Rejected: requires the app team to track every new tokenizer type or architecture, lags behind llama.cpp, and fails silently when the author forgets the header key.

**Use `llama-server --no-mmap` to load the model for a single token.** Rejected: too heavy — it loads weights into memory and would need GPU layers to match the user's settings. The tokenizer probe is CPU-only vocab-only: fast, safe, and reproducible.

**Block the load based solely on `--verbose` output at load time.** Already done by `explain_load_error`. The probe adds the same check at install time, before the user tries to load, so the error message is shown proactively rather than after a failed launch.

**Re-probe on every app start.** Rejected: re-probe only when the engine version changes (a new install clears all failing verdicts and re-probes them). Stable verdicts are persistent across restarts.
