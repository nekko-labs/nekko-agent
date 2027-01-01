---
title: "Engines: see and pick what runs local models"
area: models
---

# Engines: see and pick what runs local models

**Intent.** Philip (2026-11-26, [#3492](https://github.com/nekko-labs/nekko-agent/issues/3492)): "put engines as an expandable area above the system models. For each engine section, let's have the engine options be selectable. We need to support effectively all the different ones available today (llama.cpp, mlx, omlx, basalt, squid5090). We should show the ones unsupported on the machine as disabled (a message like 'macos only' or 'nvidia 5090 only'), but still show it. We should default to the fastest for people, and in the list show 'most stable' vs 'fastest', so for example squid5090 should be fastest, but mlx is most stable. In addition to different engines, we should support different options for the model like DFlash 2."

An engine is the program that runs a model. Until this, which engine ran a model was implied by the model's file and never shown, and the MLX and image runtimes were install cards under Model server > Configure. Faster engines now exist for particular hardware; a person should see every one, which their machine can use, which is fastest, and be able to switch.

[Design canvas](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/engines-design.html). Why "in use" is a preference: [decision 0138](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0138-the-engine-in-use-is-a-preference-not-a-switch.md).

## What a person sees

**The Engines block** `[implemented 2026-11-26, #3493; unit and daemon end-to-end tested; verified in a hidden, network-blocked renderer fixture at 1280 and 390 px, dark and light, for a Mac, Linux and Windows with an RTX 5090, and a PC without one; not yet pressed in a packaged app; no Blackwell machine checked]`

- **Models > Local model server > Engines** is a block above System models, folded until clicked or chosen in the side menu (**Engines**, above **System models**). Folded, its one line names the engine in use ("llama.cpp in use"); since 2026-12-07 that line stays when it is open. It is a raised panel like System models and the Model server (see [the Models page panels](server-model-browser-and-desktop-tray.md)).
- Open, it has a group per kind of model. **Chat models** lists llama.cpp, MLX, oMLX, Basalt, flyx, Bloomery, squid5090 and AirLLM (installable where it runs, never ranked Fastest or Most stable and never the engine in use: a safetensors checkpoint is loaded on it by its format, decision 0129). **Photo and video models** lists stable-diffusion.cpp, where this machine has a build for it. Speech engines stay in System models, right below.
- **One engine in a group is in use**: its name is in the accent colour with a green dot and "In use". An installed engine that is not in use offers **Use**, and selecting the row does the same. An engine Nekko installed can be **Uninstalled** (the action appears on hover or focus; models are kept; the model server has to be stopped). An engine found on your PATH or pointed at by you says "your own install" and is never removed here.
- **An engine this machine can run and does not have** shows its download size and a download mark (the Gentleface download glyph). The fastest such engine above the one in use has the page's one primary button. `[implemented 2026-12-04, #4075; unit tested; verified in a hidden renderer fixture]`
- **Installing asks first.** Selecting the row or the download mark opens a confirmation, "Install flyx?", which says how much disk space it takes and lists what it downloads with each part's size (AirLLM: uv, then Python, PyTorch and airllm; flyx: one file), all read from the install preview, never a number written into the app. Its one line says whether dependencies come with it and that Uninstall removes them. Nothing downloads until **Install** is pressed; **Cancel**, Escape or a click outside closes it. Install then runs the same tracked, cancellable download as before, and the row says "Downloading…" until it lands. Philip (2026-12-04): "when they're not installed, have a little download icon and when they select, a confirmation modal pops up saying it will take this much disk space, and needs to install the dependencies."
- **An engine this machine cannot run stays in the list**, below the usable ones, its name faint, the reason in place of its description, and no button:

  | Engine | Says, when it cannot run here |
  | --- | --- |
  | MLX, oMLX | "macOS only"; on an Intel Mac, "Apple Silicon only" |
  | Basalt | "NVIDIA RTX 50 series only" |
  | flyx | "NVIDIA RTX 30 series or newer"; with an RTX 30+ GPU and driver < 580, "Requires NVIDIA driver 580 or newer" |
  | Bloomery | "NVIDIA RTX 30 series or newer"; with an RTX 30+ GPU and driver < 580, "Requires NVIDIA driver 580 or newer"; on Linux arm64 without a GB10, "DGX Spark only on Arm"; on Apple Silicon it is listed as "Not in this version of Nekko yet" |
  | squid5090 | "NVIDIA RTX 5090 only"; with that card on Windows, "Linux only" |

- **Fastest** and **Most stable** mark one engine each, worked out among the engines this machine can run. Speed order: squid5090, **flyx**, **Bloomery**, llama.cpp, oMLX, MLX. Stability order: MLX, llama.cpp, **flyx**, **Bloomery**, oMLX, squid5090. (Basalt is in neither order; see below.) One engine can hold both. With only one usable engine neither is shown: there is nothing to compare.
- llama.cpp ahead of MLX is measured: as Nekko runs it, with speculative decoding on, it returned a code edit 4.6x sooner than mlx-lm and decoded chat 1.6x to 6.7x faster ([benchmarks](../../docs/benchmarks.md), Apple M5 Max, Qwen3-8B). The other positions are not measured by us: squid5090 and Basalt go by what each project reports for its GPU family and by Philip's call, Bloomery by its own published numbers against llama.cpp on one RTX 5090 (Qwen4-35B-A3B: prefill +40.9%, decode +19.7%), and oMLX sits beside MLX until it is benchmarked the same way.
- The image engine's build picker shows while it is not installed and this machine has more than one build to choose from.

**flyx** `[implemented 2026-12-03, #3988; unit, daemon-rig and real-GPU checked on an RTX 5090 under Windows; Linux build pinned but not run]`

- A third-party engine (enwove/flyx, Apache-2.0, pinned to v0.2.3, SHA-256 checked on install), newer and far less tested than llama.cpp. Windows and Linux x64, NVIDIA RTX 30 series (compute capability 8.0) or newer with driver 580 or newer. The row says "NVIDIA RTX 30 series or newer" when the card is too old and "Requires NVIDIA driver 580 or newer" when the driver is. The install is one binary of about 60 MB, its size read from the install preview.
- It is ranked: ahead of llama.cpp for speed, between llama.cpp and oMLX for stability (see the orders above), so on a card that can run it, it is Fastest and llama.cpp is Most stable. Once installed and with no choice made it is the engine in use; Use and Uninstall work as for the other engines.
- **What loads on it.** Only GGUF files of the architectures flyx's docs list at v0.2.3: `qwen35`, `qwen3`, `qwen4exp`, `inkling2_loop`. A GGUF of any other architecture (Llama, Gemma, ...) loads on llama.cpp even while flyx is in use, and the load log says so. A load whose `runOption` names a flyx combo goes to flyx whichever engine is in use. The model server starts with flyx as its only engine.
- **Drafters.** With nothing asked for, flyx runs its own default (the GGUF's MTP layer plus prompt lookup). A drafter is attached only when the load asks for it, by the run option's combo (`qwen3.8-27b/flyx/dspine`, `/flyx/dflash2`) or an explicit `draftModelId`, and only when it was made for the target. A DSpine drafter is recognised by `config.json` `architectures` containing `DSpineDraftModel`; the library lists the folder as `modality: "draft"`, never as an AirLLM checkpoint and never loadable on its own. It fits a Qwen-family GGUF whose block count (minus an MTP layer) equals the drafter's `num_target_layers`; the DFlash2 drafter fits stock Qwen3.8-27B only. A mismatch is refused with the reason and nothing is spawned.
- Not wired yet: vision projectors, LoRA adapters and llama.cpp's tuning settings are not passed to flyx.

**Bloomery** `[implemented 2026-12-12, #4751; unit and daemon-rig tested; installed through a real daemon on an RTX 5090 under Windows (the sm120a build picked, unpacked, the quantizer dropped, in use once installed); a real load through the daemon not yet completed (the card was held by another model, so the load ran out of graphics memory and said so in Bloomery's words); Linux, the sm86 build and the DGX Spark not run]`

- A third-party engine (midagedev/bloomery, MIT, pinned to v0.4.6, SHA-256 checked on install) that runs mixture-of-experts GGUF models bigger than the card: it splits the routed experts across graphics memory, RAM and NVMe and keeps the most-routed ones on the card. A drop-in `llama-server` (OpenAI and Anthropic APIs). Newer and far less tested than llama.cpp; its own Windows build is called a preview by its authors.
- **Which build.** Windows x64 and Linux x64 get the `sm120a` build when every card is Blackwell (compute capability 12.0) and the `sm86` build otherwise (RTX 30 and 40 series); Linux arm64 gets `sm121a`, the DGX Spark's. The pick reads the oldest card's compute capability from `nvidia-smi`; with no reading it takes `sm86`, as Bloomery's own installer does. Only the server binary (about 97 to 128 MB) is kept: the archive's quantizer is deleted after unpacking. The confirmation shows that unpacked size and the archive's download size, both from the install preview.
- **Needs** an NVIDIA RTX 30 series card or newer (compute capability 8.6) and driver 580 or newer. It is ranked: between flyx and llama.cpp for speed, after flyx for stability. So on a card flyx runs, flyx keeps Fastest and the primary Install; on the DGX Spark, where flyx has no build, Bloomery is Fastest. Once installed, with no choice made and flyx not installed, it is the engine in use.
- **What loads on it.** A GGUF, when Bloomery is the engine in use or the model's own engine (its setup's **Engine** row offers Bloomery beside llama.cpp and flyx). A run option names its own engine and wins. **Bloomery decides which files it serves** ([decision 0181](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0181-bloomery-decides-which-files-it-serves.md)): Nekko keeps no list of architectures for it. A file no Bloomery server reads (a Gemma, a Llama) is refused by Bloomery in under a second (`unsupported`, exit 65); Nekko then loads it on llama.cpp, says so in the log, and sends that file straight to llama.cpp for the rest of the daemon's run. Any other failure (memory, the driver) is reported in Bloomery's own words and not retried elsewhere.
- **How it starts.** `-m <file> --host 127.0.0.1 --port <port> --ctx-size <n>`, nothing else: flags beyond these differ between Bloomery's servers. The context is always named, as for llama.cpp (the model's own, capped at 65,536 tokens, or the one chosen): left to itself Bloomery sizes one up to 262,144 tokens, which its Windows build failed to map on an RTX 5090. It runs with `HF_HUB_OFFLINE=1` and `BLOOMERY_CACHE` inside its own engine folder, so a load never reaches Hugging Face and Uninstall removes its caches.
- **Overload protection** watches system memory while it loads, not the card's: Bloomery fills the card on purpose, measuring the free memory itself and keeping its own 256 MB, and refuses a card that cannot take the model (exit 80) or is busy (exit 81). Measured on an RTX 5090: a model that fits whole takes only what it needs (26 GB of 32 GB for Qwen3.6-35B-A3B at 32,768 tokens).
- **Not passed to it:** a LoRA adapter (the model loads on llama.cpp, and the log says why), a separate draft model (Bloomery drafts with the file's own MTP layer or prompt lookup; the log says the draft was not attached), llama.cpp's tuning settings. A vision projector beside the model is found by Bloomery itself.
- **Not built:** Bloomery's Apple Silicon server (`bloomery-serve-metal`, which also reads MLX folders) is not started by Nekko yet, so on a Mac the row says "Not in this version of Nekko yet". Its speed has not been measured by us.

**Which engine is in use**

- With no choice made: the fastest usable engine that is installed. With nothing installed, none is in use and the fastest one Nekko can install carries the primary Install.
- **Use** saves the choice (`settings.engine.chatEngine`), on this computer only: a phone or another computer cannot change it. A choice this machine cannot run, or one that is not installed, is ignored until it can be honoured; it never blocks a load.
- **In use is a preference, not a switch.** Nekko loads a model on the engine in use whenever that engine can run it. A model only another engine can run still loads on that one: a GGUF file runs on llama.cpp while MLX is in use.
- What follows the engine in use today: **Find new models** opens on MLX checkpoints when it is MLX (or oMLX), on GGUF otherwise. On a Mac that never chose, llama.cpp is in use, so nothing changes for anyone until they press Use on MLX.

**Engines Nekko cannot start yet** `[partly implemented]`

- oMLX ([#3494](https://github.com/nekko-labs/nekko-agent/issues/3494)) and squid5090 ([#3495](https://github.com/nekko-labs/nekko-agent/issues/3495)) are listed, and on a machine with the right hardware say "Not in this version of Nekko yet". They are never in use, never marked Fastest or Most stable, and have no button.
- squid5090 publishes no downloads (a Zig and CUDA source build), so it starts as an engine you build and point Nekko at.
- **Basalt is now a managed engine** `[implemented, #3495]`. On RTX 50 series hardware, Nekko can install Basalt v0.6.2 (Windows x64 and Linux x64), load `.basalt` packs from the library, and run them via `basalt serve --config <json>`. The install also fetches the pinned CUDA 13 runtime (llama.cpp b12751's cudart asset, sha256 checked) into Basalt's own folder. A `.basalt` pack always loads on Basalt by its format. Basalt is in neither the speed nor the stability order: it is never chosen automatically, never labelled Fastest or Most stable, and is the engine in use only when the person presses Use. The pinned pack is `jesdga/Qwen3.8-27B-Basalt` at commit `10c9a90e0bf9e0809c37ae439c735647b835b74e` (Apache-2.0). The Recommended, Fastest and Most reliable preference is a separate change (#3497).

**Model options and run options catalog** `[partly implemented, #3496, #3987]`

- A model that has a DFlash or DFlash 2 drafter offers it when loading; the drafter guesses a few words ahead and the model checks them, with the same answers. Models without one show no such row.
- **Run options catalog** `[implemented, #3987 PR 1]` The daemon maintains a pinned catalog of every supported combination of model, engine and drafter (combo id: `<model>/<engine>/<drafter>`). Each entry names what to download (Hugging Face repo, file or folder, sha256 for single-file downloads, size in bytes) and carries a short label. The catalog is exposed via `engine:runOptions` and shared TypeScript types (`RunOption`, `ComboId`, `RunEngineId`, `DrafterId`). Current model: `qwen3.8-27b`. Current combos:

  | Combo id | Label | Runnable |
  | --- | --- | --- |
  | `qwen3.8-27b/llama/none` | Base | Yes |
  | `qwen3.8-27b/llama/mtp` | Base + MTP (Nekko default) | Yes |
  | `qwen3.8-27b/llama/dflash2` | Base + DFlash2 | Yes |
  | `qwen3.8-27b/flyx/mtp` | Base + MTP (flyx) | Yes |
  | `qwen3.8-27b/flyx/dflash2` | Base + DFlash2 (flyx) | Yes |
  | `qwen3.8-27b/flyx/dspine` | Base + DSpine | Yes |
  | `qwen3.8-27b/basalt/pack` | Basalt NVFP4 pack | Yes (requires Basalt installed and RTX 50 series) |

  DSpine (`tencent/Qwen3.8-27B-DSpine-b16`, Apache-2.0, folder download, ~3.8 GB) is declared in the catalog; it runs on flyx (#3988).
- **DFlash2 auto-attach on CUDA** `[implemented, #3987 PR 1]` A GGUF load on a CUDA engine that names no draft model and whose stock Qwen3.8-27B target is fully on the GPU attaches the DFlash2 head automatically when it is in the library and there is room for it. Choosing **None** in the load drawer (saving `draftModelId: ""`) keeps it off. The daemon also downloads the head (1.1 GB) in the background after the first stock Qwen3.8-27B model download, once per library that lacks the head; the download goes through the "models" connection so the **Connections** switch (or a blocked setting) suppresses it. After the first queue attempt the daemon records `dflash2HeadQueued: true` in engine settings and will not re-download even if the user deletes the head -- that deletion is treated as a deliberate choice. The LM Studio-converted variant (`Qwen_Qwen3.8 27B`, 65 layers with the MTP layer kept) is recognised as the same target.

**First run and recommendations** `[planned, #3497]`

- The first-local-model screen, Recommended models and Find offer models for the engine in use. Today first run always installs llama.cpp and a GGUF.

## Boundaries

- Nothing is downloaded until Install is pressed in the confirmation. Every engine download goes through the same tracked, cancellable download jobs as before, and respects the Connections switch.
- The engine list is decided by the daemon from the OS, the processor and the graphics cards' names as the GPU probe reports them. No engine is run to find out.
- Third-party engines keep their own licenses: llama.cpp MIT, mlx-lm MIT, stable-diffusion.cpp MIT, oMLX Apache-2.0, Basalt MIT, squid5090 Apache-2.0, flyx Apache-2.0, Bloomery MIT. Each is added to the credits when Nekko first downloads or starts it.

## Acceptance

- On an Apple Silicon Mac with MLX and llama.cpp installed: llama.cpp is in use and marked Fastest; MLX is marked Most stable and offers Use; Basalt says "NVIDIA RTX 50 series only" and squid5090 "NVIDIA RTX 5090 only", both without a button.
- Pressing Use on MLX moves "In use" to it, saves the choice, survives a restart of the daemon, and Find new models then opens on MLX checkpoints.
- On Linux or Windows the Mac engines say "macOS only"; on Windows with an RTX 5090, squid5090 says "Linux only".
- Model server > Configure no longer has a Runtimes group; installing and removing MLX and the image engine happen in the Engines block.
- On Windows with an RTX 5090 and llama.cpp installed, Bloomery is listed below flyx with a quiet download mark; its confirmation names `bloomery-0.4.6-windows-x86_64-cuda-sm120a.zip`. Once installed (and flyx not), it is the engine in use, and a Qwen3.6-35B-A3B GGUF loads on it; a Gemma GGUF loads on llama.cpp after Bloomery refuses it, and its next load goes straight to llama.cpp.
- On an RTX 2080, Bloomery says "NVIDIA RTX 30 series or newer"; on an Apple Silicon Mac, "Not in this version of Nekko yet", without a button.

## The engine checks a new model at install (#4170)

`[implemented 2026-12-05; engine and daemon tests (probe, verdict, auto-update inside the model's download group, re-check after an engine install, newest-release install past decoy tags), renderer unit tests, hidden-window evidence; the vocab-only probe run on real hardware against b12658 (fails on Qwen4) and b12969 (reads it); not yet run end to end through a real Hugging Face download and engine update]`

**User intent.** A model newer than the engine should not install cleanly and then fail at load with an unrelated error (Qwen4 35B A3B on b12658 was blamed on a "missing" file, #4163). Installing a model should check whether the engine can run it and, when an engine update fixes that, make the update part of the install.

**What ships.**

- **The check.** When every file of a model download is on disk, the managed llama.cpp engine runs a vocab-only load of the model (`llama-tokenize -m <first file> -p hi --ids --verbose`): the header, architecture and tokenizer, no weights, about a second on the CPU. It waits for the whole group because the load opens every shard. The verdict is kept on the library row with the engine version it was taken with (`engineReads: { version, ok, reason }`).
- **An engine that cannot start gives no answer** `[fixed 2026-12-29, #6050; unit-tested]`: on Linux without a library llama.cpp needs (`libgomp.so.1`, missing from slim containers and some minimal installs), the check never runs, so nothing is saved about the model. Before, it was saved as "not supported" and kept blocking the model after the library was installed; answers saved that way are now ignored. Loading the model names the missing library and, for `libgomp.so.1`, the Debian and Ubuntu package.
- **Older engine: updated as part of the install.** If the engine cannot read the model and is older than the app's pinned llama.cpp build, the engine update joins the model's own download group ("Updating the engine for <model>"), so the model reads as installing until the engine is ready. The model is checked again once it lands.
- **Pinned engine still cannot read it: explained, and offered.** The Model server card says the model needs a llama.cpp build newer than Nekko Agent ships and offers **Get newest llama.cpp**: the newest published `b<number>` release with a build for this machine, newer than the installed one (never a pre-release or another tag). It is never installed automatically, because it has not had the seven days of use the runtime updater waits for. The model is checked again once it lands; if that build cannot read it either, the row keeps saying so.
- **Load and rows.** A failing verdict taken with the engine now in use blocks the load (the Load button, loads on start, the phone and the CLI) with a reason that names the fix: Update when the engine is behind the pin, the newest-release offer when it is not. A verdict from another engine version is ignored. After any engine install, models with a failing verdict are checked again, so they clear on their own.

**Boundaries.** Only the managed engine is checked or updated; a `llama-server` the user supplied may be a fork and is left alone. Only chat, vision, embedding and draft rows are checked; image, audio and other runtimes never are. A check that cannot run (no `llama-tokenize` beside the server, a spawn failure, a timeout) records nothing and blocks nothing. Nothing leaves the machine except the GitHub requests an engine install already makes.

**Acceptance.**

- b12658 with Qwen4 35B A3B: the verdict fails with the unknown pre-tokenizer reason, and the engine update is queued inside the model's download group.
- After the update to a build that reads it, the verdict clears and the model loads.
- At the pin, a model the engine cannot read offers the newest release; installing it records that release's tag in `engine.json` and clears the verdict.
- An image or audio model, an external engine, or a check that could not run never blocks a model or starts an engine update.

Design record: [decision 0146](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0146-engine-as-authority-probe-on-model-install.md).
