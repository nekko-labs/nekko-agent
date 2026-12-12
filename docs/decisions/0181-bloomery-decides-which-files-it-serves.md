---
status: accepted
date: 2026-12-12
---

# 0181. Bloomery decides which GGUF files it serves, and Nekko always names its context

## Context

Bloomery (midagedev/bloomery) is added as a managed engine (#4751). Like flyx it reads GGUF files, and only some of them: each of its servers serves the files whose `general.architecture` its row lists, and some rows also read the file itself before they decide. flyx is gated by a list of architectures written into Nekko (`FLYX_GGUF_ARCHES`), which has to be kept in step with flyx by hand.

Bloomery refuses a file no server of its own reads quickly and by name: `"code":"unsupported"`, exit 65, with "is a gemma4 file, which no seat serves", in about 0.4 s on an RTX 5090 under Windows (0.4.6). Its `--dry-run` takes only catalog names, not a local file, so it cannot be asked ahead of a start.

Left without a context, Bloomery sizes one up to 262,144 tokens. On that machine its Windows build then failed to load Qwen3.6-35B-A3B (`DriverError(208, "resource already mapped")`); with `--ctx-size 32768` the same file loaded in 6 s.

## Decision

- **Bloomery is the authority on what it serves.** Nekko keeps no architecture list for it. A GGUF bound for Bloomery is started on it; if Bloomery refuses the file as `unsupported`, Nekko loads it on llama.cpp, says so in the log, and remembers the file so later loads go straight to llama.cpp until the daemon restarts. Every other failure is Bloomery's to explain and is not retried elsewhere: falling back on a memory or driver failure would hide it.
- **Nekko always names the context** (`--ctx-size`), with the same rule as llama.cpp: the one chosen, else the model's own capped at 65,536 tokens. It passes nothing else beyond the file, host and port, since the other flags differ between Bloomery's servers.
- **Bloomery plans the card, so overload protection leaves the card to it.** Bloomery measures the card's free memory when it starts, places the experts to fill it with a 256 MB reserve of its own, and exits 80 or 81 when the card cannot take them. Nekko's guard stops a load that leaves under 500 MB of graphics memory free, which a model bigger than the card would do by design. While Bloomery loads, Nekko watches system memory only.

## Consequences

- A newer Bloomery that serves more architectures needs no change in Nekko to use them.
- The first load of a file Bloomery does not serve costs one refused start (under a second) before llama.cpp. The memory of refusals is per daemon run, so a Bloomery update is asked again after a restart.
- Bloomery cannot plan the largest context a card holds for a model, as it would on its own; a person who wants a longer one sets it in the model's load settings.
