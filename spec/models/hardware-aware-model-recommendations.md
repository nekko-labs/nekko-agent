---
title: "Hardware-aware model recommendations"
area: models
---

# Hardware-aware model recommendations

**What it is for.** A fresh install should be able to say "on this machine, run these", per task, with the speed to expect and the memory left over, before the user downloads anything. Today the Models page opens on a short curated list with a rough fit chip per model; it does not know which of them suits *this* machine best, or how fast any of them will be. This is part A of local-model scheduling: recommendations from the hardware. Part B (activity-aware background automations: idle detection, preemption, residency) is [Background automations yield to the user](../automation/background-automations-yield-to-the-user.md).

**Tasks.** Chat, coding, a small fast model for routing and classification, embeddings, and vision. Image generation is not in the first feed: it is measured in seconds per image on a different runtime (stable-diffusion.cpp), not tokens per second, and has its own rows, picked by memory alone (`imageTasks`, [Photo and Video models](photo-and-video-models.md)).

## Hardware profile `[implemented, unit- and daemon-tested; live-checked on Apple M5 Max]`

The daemon keeps a profile of the machine in `<data>/machine-profile.json` (`machine:profile`): OS and architecture, CPU model and cores, total RAM, whether memory is unified, each GPU's name, total memory and (Apple Silicon) core count, the compute backends it can run, the installed engine build, and free disk where models are kept. It records what the machine *has* (totals), never the free figures the fit planner reads per load. A saved profile answers immediately (1 ms against a 60 ms probe on the M5 Max, longer where `nvidia-smi` and `vulkaninfo` run) and is reused for a week; it is probed again sooner when the engine build changes, and on request (`{ refresh: true }`). Free disk is read fresh on every answer. Nothing in the profile leaves the machine.

## The recommendations feed `[implemented: bundled snapshot; online refresh planned]`

A feed built offline and shipped with the app (`crates/nekko-machine/src/model-feed.json`), from an editorial source (`crates/nekko-machine/feed/source.json`) by `node scripts/model-feed.mjs`:

- **Editorial:** which models, in which order of preference, for which task; each task's context length and minimum useful speed (chat 20 tok/s, coding 25, routing 60, vision 15; embeddings have none, since decode speed is not what they wait on).
- **From the files themselves:** each quant's exact download size (Hugging Face's tree), and from the GGUF header (fetched with range requests, a few MB, never the weights) the bytes one decoded token reads and the KV cache per token of context, layer by layer.
- **Hardware table:** memory bandwidth per GPU (NVIDIA RTX 20-50 and GTX 16, AMD RX 6000-9000, Intel Arc, Apple M1-M5), from vendor specifications. Variants that share a name are separated by GPU cores (Apple Max chips) or memory (RTX 3060 8 GB and 12 GB). Laptop parts never match desktop rows.
- **Calibration and measurements,** each with its source (below).

The client never searches, scrapes or benchmarks anything to make a recommendation. Community benchmarks may inform the editorial source; they are not read at runtime.

**Online refresh** `[implemented 2026-11-18 (#2916): daemon and release step unit-tested with test keys, and a list signed by the release script verified by the daemon; no real release key exists, so no release publishes a list and no user gets one today]`. A release can carry a newer `model-feed.json` beside its update feed file, signed with the release signing key. On each update check nekkod fetches it, verifies it and recommends from it, the way the Claude policy override is handled (`crates/nekkod/src/model_feed.rs`). See [decision 0002](../../docs/decisions/0002-bundled-model-feed-with-measured-calibration.md).

- **Used only when** the signature verifies, the list's format is the one this daemon reads, its version is newer than the built-in list's, and its serial is above the last one applied. Anything else leaves the list in use as it was. While the release key is the all-zero placeholder, every signed list is refused.
- **Kept** in the data directory (`model-feed.signed.json`) and verified again at each start. After an app update whose built-in list is the newer one, the saved one is no longer used.
- **What it can bring without a release:** chat models, new quants or repositories of a picture family the engine already knows, a different order of candidates, and measured picture times per hardware class.
- **What it cannot:** a picture or video family whose text encoder and VAE the engine does not name (`acquire.rs`). Such a model is left out of the list and off its tasks, since it would download and not start.
- **Boundary:** the list names Hugging Face repositories and files only. Where a download comes from stays the engine's, and an unsigned or altered list is never read.
- **Published by the release:** `scripts/sign-model-feed.mjs` signs the list the release ships and the release workflow uploads it as `model-feed.json` beside the update feed, once, from the Linux job. Its serial follows the list's version (`YYYY-MM-DD.N`). While the built-in key is the placeholder nothing is published, since no app would accept it; once a real key is built in, a missing or mismatched secret fails the release. A list between releases is the same file signed and uploaded to the latest release by hand: there is no workflow for it yet.
- **Said in Models:** Best for this machine ends with "From an updated model list (version), newer than the one this version shipped." when the list came from an update check, and "From the model list shipped with this version (version)." otherwise (`feedSource` on `machine:recommendations`).
- **Still to do:** a real release signing key; a workflow to publish a list between releases.

## Picking `[implemented, unit-tested over six reference machines]`

`machine:recommendations` answers, per task, the pick, whether it is below the task's speed target, and every candidate at the quant it would be offered at.

- **Budget.** A discrete GPU: the roomiest single card's total memory less 1 GiB for the display and other programs (cards are never pooled). Apple Silicon: the share of unified memory macOS lets the GPU use by default, two thirds up to 36 GB and three quarters above. No usable GPU, or an engine built for the CPU: RAM less 4 GiB for the OS and apps. When nothing fits a small GPU, the task falls back to the CPU budget.
- **Memory need.** Weights (plus the image projector for vision) + KV cache at the task's context + the planner's compute-buffer allowance. The KV cache is counted per layer: recurrent layers of hybrid models (Qwen3.5 and later) keep none, sliding-window layers (Gemma 4, gpt-oss) stop at a window plus one micro-batch per sequence (the engine's one-slot load runs `llama-server`'s four unified sequences), layers that share another layer's cache add nothing. This is the engine planner's own formula (`kv_cache_bytes` with a `KvLayout`), so the recommendation and the fit bar agree. Checked against llama.cpp's own allocation at 32k context: Gemma 4 12B 512 + 1440 MiB, Qwen3.5 4B 1024 MiB, Qwen3.6 35B A3B 640 MiB, exactly. The total is conservative by about 9% (9.8 GB projected for Gemma 4 12B at 32k, 8.9 GB of weights, cache and compute buffers in llama.cpp).
- **Choice.** Candidates in the feed's order of preference; for each, the best quant that fits comfortably (≤ 75% of the budget) and is fast enough, else one that fits tightly (≤ 90%) and is fast enough, so a comfortable Q4 beats a Q8 at the edge. The pick is the first candidate that qualifies. If none is fast enough, the fastest that fits, flagged as below the target speed.

## Expected speed `[implemented; calibrated on Apple Silicon (Metal) and NVIDIA (CUDA) only]`

Decode tokens/s at the start of a conversation, with where the number came from:

- **Measured:** the same file measured on the same class of hardware. Shown as is.
- **Estimated:** decode is bound by memory bandwidth, so efficiency × bandwidth ÷ bytes read per token. Bytes per token come from the file: embedding tables are lookups, and a mixture-of-experts model reads only the experts a token is routed to. Each backend's efficiency is the lowest its measurements give, so estimates under-promise. Mixture-of-experts models use bandwidth less well and have their own efficiency: on Metal, Qwen3.6 35B A3B measured 108 tok/s where the dense efficiency would have promised 140 (0.46 against 0.60). A backend with no MoE measurement scales its dense efficiency by that ratio, as a borrowed figure.
- **Estimated, borrowed:** a backend with no measurement of its own (Vulkan, ROCm/HIP, CPU) uses CUDA's efficiency, and says so. CPU-only machines also use an assumed 50 GB/s (dual-channel DDR4-3200, rounded down), because memory bandwidth is not probed.
- **None:** a GPU the table does not list (a laptop part, a workstation card) gets no speed rather than a guess, and is still recommended by fit.

## Speeds measured here `[implemented 2026-10-23; unit-, router- and live-tested on an M5 Max]`

The engine router hears how fast each local chat or completion reply decoded: llama-server ends every reply (the body, or the last streamed chunk) with `timings`, and the router reads it from the last 8 KB that already went to the client, after the last byte, so nothing is held back (measured cost on a 4000-chunk stream: within ±1%, see `docs/perf-history.md`). A reply counts when it had the model to itself and generated at least 32 tokens. Samples are kept in `<data>/measured-speeds.json` per weights file and per machine (the roomiest GPU's name and the engine backend), the last 20 of each; a new GPU or engine build starts a file's record over. Once a file has 3, the median replaces the feed's figure for that quant on this machine, both in what is shown ("98 tok/s here", the number of replies in its tooltip) and in whether the quant meets its task's speed target, so a model that runs slower here than estimated drops out of the pick. Nothing leaves the machine.

## On the Models page `[implemented 2026-10-23; renderer-verified in an isolated fixture, not yet in the packaged app]`

**Best for this machine** sits above the library and search (`RecommendedModels.tsx`). Its summary line names what the picks were made for: the device, the backend and the memory available to models ("NVIDIA GeForce RTX 4060 · Vulkan · 7.0 GB of GPU memory for models"; "No GPU found · CPU only · 12.0 GB of RAM for models"). Each task's row has the model and quant, a fit chip (fits, tight fit) whose tooltip gives the headroom, the memory it takes of the budget, the download size, the speed, and **Download**, which queues the exact quant (its weights and, for vision, its projector) through `engine:downloadModel`. A pick whose weights file is already in the library reads **Downloaded** instead. Speeds read `62 tok/s` (measured), `~117 tok/s` (estimated) or `~28 tok/s, rough` (efficiency borrowed from another backend), each with a tooltip saying which; a GPU outside the table shows "speed unknown"; embeddings show none. A task below its speed target says "Slower than the 25 tok/s this task wants; the fastest that fits here". The block is open on a machine with no models and folded to its summary ("5 picks") once there are some, decided once so it never folds under the reader; **Check this machine again** probes the profile afresh. If the daemon cannot answer, the block is absent and the rest of the page works as before. Upgrade nudges are below.

**Updated 2026-11-20** `[implemented; unit- and daemon-tested, renderer-verified in the isolated fixture]`. Best for this machine now leads **Find new models** (the Models page's second half) as plain rows, always open, and is not shown on On this machine; it is gone once a search starts. Each row adds what the user asked to see before a download:

**Updated 2026-12-03** `[implemented; unit-tested]`. Best for this machine is no longer above the search in Find new models: it is a tab after **Video** in the kind tabs (All, Chat, Pictures, Video, Best for this machine), offered in Find only. Choosing it shows the picks under the tabs, full width, in place of the model list and Model Details; typing a search shows the list again. Find opens on **All**.

**Updated 2026-12-04** `[implemented; unit-tested]`. With [one list and one search](models-one-list.md) the tab is always offered. It shows the picks in place of the list, under any downloads in progress, and an empty library opens on it.

- **Parameters**, read from the model's name ("27B parameters", "30B parameters, 3B active" for a mixture of experts, "4B effective parameters" for Gemma's E models), left out when the name does not say.
- **A memory meter** against the budget: the weights in the accent colour, then the context and working buffers in Petrol, with "18.3 GB of 30.8 GB at 16k context".
- **The context that fits**: "Context: Up to 88k fits in this GPU · 256k max", or "All of it fits" when the model's whole window does. The daemon answers it per quant (`fitContextTokens`: the longest context, in whole thousands and at most the model's own `maxContextTokens`, whose weights + KV cache + buffers stay within the budget, by the same memory formula as the pick).
- **Quants** opens a table of every quant of that model (`quants` on each option): its weights, its memory at the task's context, the context that fits, and its fit (Fits, Tight, Too big), the pick highlighted, each with its own Download (none for Too big; Downloaded for one already in the library). While a quant downloads, the pick's row shows only a spinner (its status and percent on hover), because the pick's heading above already shows the progress and a **Cancel** (✕) beside Downloading…; any other quant's row shows the full view, progress and Cancel in the row. Cancelling deletes the files the download wrote (not files another download of the same model uses, such as a shared vision projector, nor files kept from an earlier attempt), and the row goes back to a plain Download that starts again from zero.

The fit is a dot and a word now, not a filled chip, and Download is a quiet accent button, so a page of picks has no stack of primaries.

## Upgrade nudges `[implemented 2026-10-23; unit-, daemon- and renderer-tested]`

"A better coding model now fits your 16 GB GPU." The daemon remembers the picks a user has seen, per task, with the feed and machine they were made for (`<data>/recommendations-seen.json`). A pick changes when a newer app ships a newer feed, or when the machine changes (a new GPU, a GPU build of the engine). A nudge is only news: the user already has a model for that task (a feed candidate's weights file is in the library), it is not the new pick, and the new pick ranks above it in the feed's order. A step down is never a nudge. The first recommendation ever has nothing to compare with and only remembers. On the Models page the nudges are one card above the block, shown whether the block is open or folded: one task names it ("A better coding model now fits your 16 GB GPU"; "...is in this version's list for..." when the feed, not the machine, changed), several are "Better models now fit your 16 GB GPU", each with the model it would replace and **Download**. **Not now** keeps every current pick as seen, so the card goes and comes back only for a later change. Without the online refresh (planned), feed changes arrive with app updates.

## Acceptance

- On a fresh install the Models page recommends a working model set for Windows/NVIDIA, Windows/AMD on Vulkan, Apple Silicon and CPU-only, with the expected speed shown. **Status:** the daemon side is implemented, and unit tests hold a complete, fitting set for a reference machine of each kind (RTX 5090, RTX 4060 on Vulkan, RX 7900 XTX on Vulkan, M2 16 GB, M5 Max 128 GB, CPU-only 16 GB). Live on real hardware: only the M5 Max so far (`node scripts/itest-recommendations.mjs`). The Models page shows them (above); verified in an isolated renderer fixture with the daemon's answers for an M5 Max, an RTX 4060 on Vulkan and a CPU-only machine, not yet in the packaged app on those machines. Windows/AMD has no machine to verify on: its speeds are borrowed and must be measured before the feature is called done there.
- No change to existing perf gates: the profile is read on request only, nothing runs at startup.

## Privacy

The profile and the recommendations are computed and kept on the machine. Building the feed contacts Hugging Face from a developer's machine, never from the app. Sharing measured speeds back to improve the feed is a later, opt-in step and does not exist yet.
