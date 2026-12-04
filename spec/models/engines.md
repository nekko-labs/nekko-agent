---
title: "Engines: see and pick what runs local models"
area: models
---

# Engines: see and pick what runs local models

**Intent.** Philip (2026-11-26, [#3492](https://github.com/nekko-labs/nekko-agent/issues/3492)): "put engines as an expandable area above the system models. For each engine section, let's have the engine options be selectable. We need to support effectively all the different ones available today (llama.cpp, mlx, omlx, basalt, squid5090). We should show the ones unsupported on the machine as disabled (a message like 'macos only' or 'nvidia 5090 only'), but still show it. We should default to the fastest for people, and in the list show 'most stable' vs 'fastest', so for example squid5090 should be fastest, but mlx is most stable. In addition to different engines, we should support different options for the model like DFlash 2."

An engine is the program that runs a model. Until this, which engine ran a model was implied by the model's file and never shown, and the MLX and image runtimes were install cards under Model server > Configure. Faster engines now exist for particular hardware; a person should see every one, which their machine can use, which is fastest, and be able to switch.

[Design canvas](../../nekko-designs/engines-design.html). Why "in use" is a preference: [decision 0138](../../docs/decisions/0138-the-engine-in-use-is-a-preference-not-a-switch.md).

## What a person sees

**The Engines block** `[implemented 2026-11-26, #3493; unit and daemon end-to-end tested; verified in a hidden, network-blocked renderer fixture at 1280 and 390 px, dark and light, for a Mac, Linux and Windows with an RTX 5090, and a PC without one; not yet pressed in a packaged app; no Blackwell machine checked]`

- **Models > Local model server > Engines** is a block above System models, folded until clicked or chosen in the side menu (**Engines**, above **System models**). Folded, its one line names the engine in use ("llama.cpp in use").
- Open, it has a group per kind of model. **Chat models** lists llama.cpp, MLX, oMLX, Basalt, flyx, squid5090 and AirLLM (installable where it runs, never ranked Fastest or Most stable and never the engine in use: a safetensors checkpoint is loaded on it by its format, decision 0129). **Photo and video models** lists stable-diffusion.cpp, where this machine has a build for it. Speech engines stay in System models, right below.
- **One engine in a group is in use**: its name is in the accent colour with a green dot and "In use". An installed engine that is not in use offers **Use**, and selecting the row does the same. An engine Nekko installed can be **Uninstalled** (the action appears on hover or focus; models are kept; the model server has to be stopped). An engine found on your PATH or pointed at by you says "your own install" and is never removed here.
- **An engine this machine can run and does not have** shows its download size and a download mark (the Gentleface download glyph). The fastest such engine above the one in use has the page's one primary button. `[implemented 2026-12-04, #4075; unit tested; verified in a hidden renderer fixture]`
- **Installing asks first.** Selecting the row or the download mark opens a confirmation, "Install flyx?", which says how much disk space it takes and lists what it downloads with each part's size (AirLLM: uv, then Python, PyTorch and airllm; flyx: one file), all read from the install preview, never a number written into the app. Its one line says whether dependencies come with it and that Uninstall removes them. Nothing downloads until **Install** is pressed; **Cancel**, Escape or a click outside closes it. Install then runs the same tracked, cancellable download as before, and the row says "Downloading…" until it lands. Philip (2026-12-04): "when they're not installed, have a little download icon and when they select, a confirmation modal pops up saying it will take this much disk space, and needs to install the dependencies."
- **An engine this machine cannot run stays in the list**, below the usable ones, its name faint, the reason in place of its description, and no button:

  | Engine | Says, when it cannot run here |
  | --- | --- |
  | MLX, oMLX | "macOS only"; on an Intel Mac, "Apple Silicon only" |
  | Basalt | "NVIDIA RTX 50 series only" |
  | flyx | "NVIDIA RTX 30 series or newer"; with an RTX 30+ GPU and driver < 580, "Requires NVIDIA driver 580 or newer" |
  | squid5090 | "NVIDIA RTX 5090 only"; with that card on Windows, "Linux only" |

- **Fastest** and **Most stable** mark one engine each, worked out among the engines this machine can run. Speed order: squid5090, Basalt, **flyx**, llama.cpp, oMLX, MLX. Stability order: MLX, llama.cpp, **flyx**, oMLX, Basalt, squid5090. One engine can hold both. With only one usable engine neither is shown: there is nothing to compare.
- llama.cpp ahead of MLX is measured: as Nekko runs it, with speculative decoding on, it returned a code edit 4.6x sooner than mlx-lm and decoded chat 1.6x to 6.7x faster ([benchmarks](../../docs/benchmarks.md), Apple M5 Max, Qwen3-8B). The other positions are not measured by us: squid5090 and Basalt go by what each project reports for its GPU family and by Philip's call, and oMLX sits beside MLX until it is benchmarked the same way.
- The image engine's build picker shows while it is not installed and this machine has more than one build to choose from.

**flyx** `[implemented 2026-12-03, #3988; unit, daemon-rig and real-GPU checked on an RTX 5090 under Windows; Linux build pinned but not run]`

- A third-party engine (enwove/flyx, Apache-2.0, pinned to v0.2.3, SHA-256 checked on install), newer and far less tested than llama.cpp. Windows and Linux x64, NVIDIA RTX 30 series (compute capability 8.0) or newer with driver 580 or newer. The row says "NVIDIA RTX 30 series or newer" when the card is too old and "Requires NVIDIA driver 580 or newer" when the driver is. The install is one binary of about 60 MB, its size read from the install preview.
- It is ranked: ahead of llama.cpp for speed, between llama.cpp and oMLX for stability (see the orders above), so on a card that can run it, it is Fastest and llama.cpp is Most stable. Once installed and with no choice made it is the engine in use; Use and Uninstall work as for the other engines.
- **What loads on it.** Only GGUF files of the architectures flyx's docs list at v0.2.3: `qwen35`, `qwen3`, `qwen4exp`, `inkling2_loop`. A GGUF of any other architecture (Llama, Gemma, ...) loads on llama.cpp even while flyx is in use, and the load log says so. A load whose `runOption` names a flyx combo goes to flyx whichever engine is in use. The model server starts with flyx as its only engine.
- **Drafters.** With nothing asked for, flyx runs its own default (the GGUF's MTP layer plus prompt lookup). A drafter is attached only when the load asks for it, by the run option's combo (`qwen3.8-27b/flyx/dspine`, `/flyx/dflash2`) or an explicit `draftModelId`, and only when it was made for the target. A DSpine drafter is recognised by `config.json` `architectures` containing `DSpineDraftModel`; the library lists the folder as `modality: "draft"`, never as an AirLLM checkpoint and never loadable on its own. It fits a Qwen-family GGUF whose block count (minus an MTP layer) equals the drafter's `num_target_layers`; the DFlash2 drafter fits stock Qwen3.8-27B only. A mismatch is refused with the reason and nothing is spawned.
- Not wired yet: vision projectors, LoRA adapters and llama.cpp's tuning settings are not passed to flyx.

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
- Third-party engines keep their own licenses: llama.cpp MIT, mlx-lm MIT, stable-diffusion.cpp MIT, oMLX Apache-2.0, Basalt MIT, squid5090 Apache-2.0. Each is added to the credits when Nekko first downloads or starts it.

## Acceptance

- On an Apple Silicon Mac with MLX and llama.cpp installed: llama.cpp is in use and marked Fastest; MLX is marked Most stable and offers Use; Basalt says "NVIDIA RTX 50 series only" and squid5090 "NVIDIA RTX 5090 only", both without a button.
- Pressing Use on MLX moves "In use" to it, saves the choice, survives a restart of the daemon, and Find new models then opens on MLX checkpoints.
- On Linux or Windows the Mac engines say "macOS only"; on Windows with an RTX 5090, squid5090 says "Linux only".
- Model server > Configure no longer has a Runtimes group; installing and removing MLX and the image engine happen in the Engines block.

## Engine-as-authority probe on model install (#4170)

**Intent.** When a model group finishes downloading, check whether the installed engine can actually read it, using the engine itself as the authority rather than a hand-kept table.

**Why.** Qwen4 35B A3B failed on llama.cpp b12658 with `unknown pre-tokenizer type: 'qwen4'` even though the GGUF header had no `minEngineBuild` key and the app table did not cover it. The probe catches incompatibilities the table misses, without requiring app updates for every new tokenizer type.

**Probe.** After every model group download, run `llama-tokenize -m <first_shard> -p hi --ids --verbose` (timeout 30s, no window). Exit 0 = engine can read it. Non-zero = cannot; `--verbose` output has the reason. The result is stored on the library row as `engineReads: { version, ok, reason }`.

- Skip when: non-llama modalities (image, audio, diffusion, Basalt, flyx, MLX), no engine installed, `llama-tokenize` absent next to the server binary, or external engine.
- ALL shards must be on disk before the probe runs (the probe binary may open later shards).

**On failure — engine older than pin.** If `engineReads.ok == false` and `builds::outdated_llama` says the installed engine is behind the pin, queue an engine-update job in the same download group ("Updating the engine for this model"). Re-probe when done. The group does not read as finished while the engine job runs.

**On failure — even pin fails.** If `engineReads.ok == false` on an engine at or newer than the pin, block the load with `Cause::EngineAge` and offer a one-click install of the newest llama.cpp release (not through the soak). Re-probe when done. If the newest release still fails, say so plainly.

**Verdict feeds load_check.** `load_check` rule 3: `engineReads.ok == false` with matching `engineReads.version` blocks a managed engine. A verdict from a different engine version is ignored. After any engine install, re-probe all models whose verdict is failing so rows clear themselves.

**Renderer.** Existing `engineAge` UI shows the probe verdict. Download group shows the engine-update step when it runs.

`[PR 1 (engine crate): implemented 2026-12-05, #4170 — probe function, EngineReads type, run_with_status on InstallIo, load_check rule 3, save_engine_reads in library, fake_llama_tokenize example binary, unit tests + real-hardware probe]`
`[PR 2 (daemon): probe on group completion, auto-update to pin, newest-release path — unimplemented]`
`[PR 3 (renderer + shared types): verdict in UI, engine-update step in downloads — unimplemented]`

### Acceptance

- b12658 + Qwen4 → `engineReads.ok = false`; model row blocked with `Cause::EngineAge`.
- b12969 + Qwen4 → `engineReads.ok = true`; model row unblocked.
- A verdict from a different engine version does not block the load.
- Probe skipped for image/MLX/Basalt/flyx models and external engines.
- After an engine update, failing verdicts are re-probed and clear themselves.
