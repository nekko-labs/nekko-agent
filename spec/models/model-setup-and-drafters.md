---
title: "Models: a model's setup (variant, engine, draft), downloadable drafters, Decision models as a panel"
area: models
---

# Models: a model's setup (variant, engine, draft), downloadable drafters, Decision models as a panel

**Issue:** #4492 · **Status:** `[implemented 2026-12-09; unit-tested (draftModels.test.ts, DecisionModels.test.tsx, modelKinds.test.tsx, catalog_checks.rs); not yet checked in the packaged app]`

## Why

Philip, 2026-12-09, looking at a DFlash2 drafter (`exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit`) opened in the list:

> the model page needs some simplification. I can't press the dflash2 drafter model. even if I don't have the base model yet, it should be downloadable. We should connect it to matching base models that show in the list. model search should default to all model file types. also include draft as a type. draft models should show under the corresponding compatible base models as a configuration near the top along with the engine. Instead of a parent engine selector at the models settings area, it should be selectable within each model to be loaded. so a user can select a combination of model, draft model, engine, etc. We should make models and decision models have a similar card style as the other sections. expandable subsections also need corresponding design. add more space between models and decision models. decision models needs a visual redesign with our updated design style.

## What it does

**A model's setup.** A model on this machine opens to its setup first: **Variant** (when the family has several files), **Engine** and **Draft model**, side by side, each a small label over its pick. Each pick is saved to that variant's load settings, so the load drawer below it, a chat and the engine starting all use the same combination.

- **Supported engines** lists the available runtimes for a chat model and explains disabled choices. GGUF supports llama.cpp, flyx and Bloomery; MLX, AirLLM and Basalt read their respective formats. Install a missing supported engine after confirmation. Select an installed engine for a downloaded variant. Before downloading a model you can compare engines and install one, but only a local variant has a saved choice. Estimated tokens per second distinguish engine benchmarks from shared file estimates; unavailable speeds are not invented. Unset, a model loads on the engine in use (the Engines block still sets that default). The load honours the model's choice over a run option's and the global one (`engine` in the load settings; a change of engine reloads).
- **Draft model** lists the drafts on disk that the load can use with this model (the stock Qwen3.8-27B DFlash2 pairing, GGUF DFlash heads named for this model, same-family small drafts). A draft named for this model that cannot load with it yet (an MLX DFlash2 head outside the stock pairing) is listed, disabled, with "this pairing cannot load yet". Hugging Face draft downloads appear after the base files, tagged Draft model. Installed companions distinguish Draft model from LoRA adapter. A LoRA changes behavior, not necessarily speed.
- In the desktop chat picker, changing the context and choosing a draft in quick succession saves both changes, even if the library has not finished refreshing. A failed drawer edit is retried with the next drawer save without replacing a newer Model Setup choice already saved for the same field. `[implemented; renderer regression-tested in both edit orders and for rejected saves; not checked in the packaged app]`
- The **Runs on** line above the whole list is gone.

**Drafters.** A drafter repository is a **Draft model** (DFlash2 draft when its name says DFlash) rather than "Requires a base model".

- **Add-ons (speed boosters) (#4996, #5008).** Search results show the number of optional draft models beside each matching model, downloaded or not. Open the model and expand a repository under **Add-ons (speed boosters)** to choose its files. Draft weights never count toward the base model’s size, fit or build choices. A matched catalog draft does not also take a standalone row, unless you filter to Drafts or search without a matching base in view. A name match suggests a download, not a guarantee the engine can run that pairing.
- It downloads on its own, whether or not its base is on this machine (**Download draft**). When the stock base can be offered, **Download both** stays.
- Opened in the list, it names the base models in the list it is made for ("Speeds up Qwen4 35B A3B"), each a link that opens that model. When none is in the list, it offers a search for its base.
- **A model's draft can be chosen in the chat's model picker,** under Draft model in its [details](../desktop/model-picker-tool-categories-artifacts-tab-and-wall-polish.md#one-list-with-details-6382), with what our tests found for speed and answers.
- **The chat's model picker shows the pairing, not the draft.** A draft a base runs with is not a row of its own in the picker: the base's row says "Draft: <name>" beneath it (the server lists what each model loads with, `config.draftModelId`), and the draft's own row — which cannot be picked alone — is hidden. A draft no listed base claims keeps its row, so nothing disappears (Philip, 2026-12-18: "the draft models shouldn't show up like in the photo if they're not selectable. the row should be the model with it's configuration including the drafter"). `[implemented 2026-12-18; unit-tested (ModelPicker.test.tsx, modelPickerInteractions.test.ts); not yet checked in the packaged app]`
- Once on disk, a draft sits under the base it is named for. A draft and a base are matched by name: the repo's name without its owner, draft words and build suffixes (`exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit` and `Qwen4-35B-A3B-Instruct-Q4_K_M` are both `qwen4-35b-a3b`). A base matches when the draft's name appears in it as whole words, so a folder that kept its owner (`alexcovo_Qwen4-35B-A3B-OBLITERATED-MLX-4bit-text`) still counts. A search result that groups a drafter repo with its base never turns the base into a draft. Two drafts with the same name show their quantization or size in the Draft model menu. The match only points; the load still validates the pairing. The stock Qwen3.8-27B head keeps its exact-target check.

**Search.** The format picker defaults to **All formats**: a search asks Hugging Face for GGUF, and MLX and Safetensors where this machine runs them, and alternates the answers, each repository once. With no search the starter list is GGUF as before. **Drafts** joins the kind tabs.

**A model's page from Hugging Face.** The stat tiles, tag chips and details grid are one faint line (size, downloads, likes, updated, license, a Hugging Face link). Builds follow. **About this repository** and **Model card** are folds.

**Panels and folds.** **Models** and **Decision models** are fold panels like Engines and the Model server, Models open by default, Decision models a section's gap (40) below it. Every subsection on the page that folds (Other sizes and builds, About this repository, Model card, and Decision models' own) is one shape: a quiet row with a turning chevron, its label and a faint summary, like Model folders.

**Decision models** keep what they do, in the current design: one line of help; each model a row (name, a dot and "Loaded" when it is, what is on disk, its description, then precision, Download or Load, Unload, Delete), no bordered cards or chips; **Your own exports**, **TypeSafe Jev** and **Try it** are folds with a summary each (folder count, whether a key is saved, what is ready to try).

## Privacy and data

A search with All formats sends the same query to Hugging Face once per format (up to three times two requests). A drafter downloads only its own files unless Download both is pressed. Nothing else leaves the machine.

## Not in this change

- MLX DFlash2 heads other than the stock Qwen3.8-27B pairing still cannot load (mlx-vlm's pairing check); they download and pair by name only.
- The phone apps' model screens keep their own layout.
