---
title: "Hardware-aware model recommendations"
area: models
---

# Hardware-aware model recommendations

**What it is for.** A fresh install should be able to say "on this machine, run these", per task, with the speed to expect and the memory left over, before the user downloads anything. Today the Models page opens on a short curated list with a rough fit chip per model; it does not know which of them suits *this* machine best, or how fast any of them will be. This is part A of local-model scheduling: recommendations from the hardware. Part B (activity-aware background automations: idle detection, preemption, residency) is [Background automations yield to the user](../automation/background-automations-yield-to-the-user.md).

**Tasks.** Chat, coding, a small fast model for routing and classification, embeddings, and vision. Image generation is not in the first feed: it is measured in seconds per image on a different runtime (stable-diffusion.cpp), not tokens per second, and has its own rows, picked by memory alone (`imageTasks`, [Photo and Video models](photo-and-video-models.md)).

## Hardware profile `[implemented, unit- and daemon-tested; live-checked on Apple M5 Max]`

The daemon keeps a profile of the machine in `<data>/machine-profile.json` (`machine:profile`): OS and architecture, CPU model, logical and physical cores, total RAM and (Windows, since 2026-12-05) its peak bandwidth, whether memory is unified, each GPU's name, total memory and (Apple Silicon) core count, the compute backends it can run, the installed engine build, and free disk where models are kept. It records what the machine *has* (totals), never the free figures the fit planner reads per load. A saved profile answers immediately (1 ms against a 60 ms probe on the M5 Max, longer where `nvidia-smi` and `vulkaninfo` run) and is reused for a week; it is probed again sooner when the engine build changes, and on request (`{ refresh: true }`). Free disk is read fresh on every answer. Nothing in the profile leaves the machine.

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

## Expected speed `[implemented; updated 2026-12-05 (#4185): calibrated on CUDA, Vulkan (NVIDIA) and the CPU on an RTX 5090 and Ryzen 9 9950X3D, Metal on an M5 Max, older Macs' reading from public llama.cpp results]`

**What is shown** is one figure: the **average over a typical reply**, the reply's tokens over its whole time, reading the prompt included. A typical reply reads 1,000 new prompt tokens (the user's message and a file or tool result; the conversation before them is cached), then writes 500, 8,000 tokens into a conversation. It is what a person waits for. Hovering it shows its parts (`speed.rs`, `SpeedFigure.tsx`):

- **Whole reply:** the seconds it takes and the average.
- **Reading the prompt** (prefill): tokens/s and the seconds to the first word, with where the figure came from.
- **Writing** (decode): tokens/s at the start of a conversation and at the reply's point in it, with where the figure came from.
- **The hardware and calibration:** the device, backend, memory bandwidth (and whether it was read from the machine) and FP32 TFLOPS; a borrowed calibration names what it was measured on; a mixture of experts sized from its name says so; a build too big for the GPU says the speed is from system RAM.
- **What it leaves out:** speculative decoding, on by default, which writes replies that repeat text several times faster.

Decode at the start of a conversation is still what a task's speed target is held to (`tokensPerSecond`; chat wants 20 tok/s of writing). Where reading speed is unknown (no compute figure for the device) the figure is writing speed alone, and the hover says reading was not counted.

Where each part comes from:

- **Measured here:** the median of this machine's own replies with the file (below), for writing and for reading.
- **Measured:** the same file measured on the same class of hardware (and backend, where the row names one). Shown as is.
- **Estimated, writing:** every written token reads the weights it uses and the KV cache, and pays a fixed cost on top (kernel launches, sampling): it takes bytes ÷ (efficiency × bandwidth) + overhead. Both are a least-squares fit over a backend's measurements on three dense models (Gemma 4 E4B, Gemma 4 12B, Qwen3.8 27B, Q4_K_M, llama-bench, b12969), within 4% of each: CUDA 0.807 and 1.85 ms, Vulkan 0.755 and 1.91 ms, Metal 0.815 and 1.98 ms (b11429), CPU 0.526 and 2.94 ms. One efficiency alone could not fit both a 3 GB and a 16 GB model (the old 0.52 for CUDA under-promised 27B models by a third). Bytes per token come from the file: embedding tables are lookups, a mixture of experts reads only the experts a token is routed to. The KV cache read is every full-attention layer's cache plus a sliding-window layer's window: on Gemma 4 12B at 8k and 32k of context it predicts 137.8 and 131.1 tok/s where 140.0 and 133.5 were measured. Mixture-of-experts models use bandwidth less well and have their own efficiency (CUDA 0.848, Vulkan 0.573, Metal 0.587, from Qwen3.6 35B A3B); a backend without one scales its dense efficiency by CUDA's ratio, as a borrowed figure.
- **Estimated, reading:** prompt processing is bound by compute: two operations per active parameter per token, at efficiency × FP32 TFLOPS (the GPU's vendor figure at boost clock, single-issue on RDNA 3 and 4; for the CPU, physical cores × a nominal 160 GFLOPS). The efficiency is above 1 where llama.cpp runs quantized products on tensor or integer units: CUDA 2.09, Vulkan 1.86, CPU 1.73 (the lowest of each backend's measurements, 4096-token prompts on the GPU, 512 on the CPU), mixture of experts CUDA 1.04, Vulkan 0.86. Active parameters are bytes per token × 8 ÷ the quantization's bits per weight. Metal depends on the chip's generation: an M5's GPU has matrix units, and reads at 1.46 (our M5 Max run gives 1.61, llama.cpp's public M5 rows 1.46 to 1.70, the lowest used); M1 to M4 chips have none and read at 0.58, from llama.cpp's public Apple Silicon table (0.58 to 0.69 on every chip from M1 to M4 Max), which is not our measurement and so is marked rough. Apple does not publish most of its GPUs' TFLOPS: the table's are cores × 128 × 2 × an estimated clock, and Metal's efficiencies are fitted against those same figures, so the estimated clock cancels out.
- **Estimated, borrowed ("rough"):** a backend with no measurement of its own (ROCm/HIP) uses CUDA's, and says so. Vulkan was measured on an NVIDIA card, so on an AMD or Intel card its figures count as borrowed ("calibrated on Vulkan on NVIDIA"). The CPU was measured on Zen 5 with AVX-512: a CPU without it reads prompts slower than predicted.
- **System RAM:** on Windows its bandwidth is read from the memory modules (`Win32_PhysicalMemory`: the slowest module's transfer rate × the bus width, at most two 64-bit channels, so a workstation with more is under-counted); elsewhere 50 GB/s is assumed (dual-channel DDR4-3200, rounded down), and the hover says which.
- **None:** a GPU the table does not list (a laptop part, a workstation card) gets no speed rather than a guess, and is still recommended by fit.

The feed is format 2 since this change: an older daemon refuses a format-2 list rather than read the new efficiencies without their overhead and over-promise.

## Speed of every build on a model's page `[implemented 2026-12-05 (#4185); unit-, daemon- and renderer-tested]`

**Variants** on a model's page shows each GGUF build's average speed here beside its size, before anything is downloaded, with the same hover (`machine:speedEstimates`, from the builds' sizes and names; no header is read). A build is sized, best first:

- **The feed's own file:** its bytes per token, shape and any measurement.
- **A model the feed knows** (its id in the repository's or model's name, `unsloth/gpt-oss-120b-GGUF` builds `gpt-oss-120b`): the feed's share of the file a token reads, and its KV cache, applied to this file.
- **A mixture of experts named for its size** (`35B-A3B`): the active share of the file, marked rough.
- **Otherwise a dense model:** 95% of its file, with the KV cache read not counted (the hover says so).
- **No figure:** an unknown quantization's reading speed, a mixture of experts whose active share its name does not give (gpt-oss, Mixtral, `8x7B`), MLX and transformers builds (other engines), and a GPU outside the table.

A build too big for the GPU (bigger than 90% of the budget less 1 GiB for a typical reply's KV cache and the compute buffers; not the download chips' stricter rule, which keeps room for long conversations) is estimated as llama.cpp loads it, split: the share of its layers that does not fit is read from system RAM at that memory's pace, the rest from the card, one after the other, and the hover says how much is in RAM. Reading the prompt is split the same way. A class measurement (made with every layer on the GPU) is not used for a split build.

## Speeds measured here `[implemented 2026-10-23; unit-, router- and live-tested on an M5 Max; prefill added 2026-12-05, unit-tested]`

The engine router hears how fast each local chat or completion reply read its prompt and decoded: llama-server ends every reply (the body, or the last streamed chunk) with `timings`, and the router reads it from the last 8 KB that already went to the client, after the last byte, so nothing is held back (measured cost on a 4000-chunk stream: within ±1%, see `docs/perf-history.md`). A reply counts when it had the model to itself and generated at least 32 tokens. Samples are kept in `<data>/measured-speeds.json` per weights file and per machine (the roomiest GPU's name and the engine backend), the last 20 of each; a new GPU or engine build starts a file's record over. Reading speed is kept the same way from the same replies (`prompt_n` over `prompt_ms`), counting only a reply that read at least 256 new prompt tokens, since a short or cached prompt is all per-request overhead. Once a file has 3, the median replaces the feed's figure for that quant on this machine, both in what is shown ("98 tok/s here", the number of replies in its tooltip) and in whether the quant meets its task's speed target, so a model that runs slower here than estimated drops out of the pick. Nothing leaves the machine.

## On the Models page `[implemented 2026-10-23; renderer-verified in an isolated fixture, not yet in the packaged app]`

**Best for this machine** sits above the library and search (`RecommendedModels.tsx`). Its summary line names what the picks were made for: the device, the backend and the memory available to models ("NVIDIA GeForce RTX 4060 · Vulkan · 7.0 GB of GPU memory for models"; "No GPU found · CPU only · 12.0 GB of RAM for models"). Each task's row has the model and quant, a fit chip (fits, tight fit) whose tooltip gives the headroom, the memory it takes of the budget, the download size, the speed, and **Download**, which queues the exact quant (its weights and, for vision, its projector) through `engine:downloadModel`. A pick whose weights file is already in the library reads **Downloaded** instead. Speeds read `62 tok/s` (measured), `~117 tok/s` (estimated) or `~28 tok/s, rough` (efficiency borrowed from another backend), each with a hover breakdown (Expected speed, above); a GPU outside the table shows "speed unknown"; embeddings show none. A task below its speed target says "Slower than the 25 tok/s this task wants; the fastest that fits here". The block is open on a machine with no models and folded to its summary ("5 picks") once there are some, decided once so it never folds under the reader; **Check this machine again** probes the profile afresh. If the daemon cannot answer, the block is absent and the rest of the page works as before. Upgrade nudges are below.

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
