---
title: "Ways to run a model"
area: models
---

# Ways to run a model

**Issues:** #3496 (UI), #3497 (backend), umbrella #3987  
**Status:** UI and download channel implemented in PR #3999 (draft), not yet in a release. Loads that follow the saved choice are #3497. flyx (#3988) and Basalt (#3495) are separate PRs; until they land, flyx rows install an engine this version cannot yet start and Basalt reads "Not in this version of Nekko yet".

## What it is

"Ways to run" is a section on a supported model's detail page that shows every
tested combination of base model, engine and drafter for that model, with the
team's picks (Recommended / Fastest / Most reliable), measured numbers from
nekko-bench, and a one-press download button.

The section appears only for models that have at least one entry in the
run-option catalog (`crates/nekko-engine/src/run_options.rs`). Today that is
Qwen3.8-27B; more models follow.

In the installed library (#4084) the section leads a model's opened row and is
ordered for the engine in use: its ways first, fastest measured first, one line
naming a faster way on another engine, and the other engines' ways folded under
**On other engines**. See [Models library: a model opens in place](models-library-opens-in-place.md).
A model's page in Find new models lists every way in catalog order, as before.

## Combo id format

`<model>/<engine>/<drafter>` (lowercase)

- model keys: `qwen3.8-27b` (more to follow)
- engine ids: `llama`, `flyx`, `basalt`, `mlx`
- drafter ids: `none`, `mtp`, `dflash2`, `dspine`, `pack`

Examples: `qwen3.8-27b/flyx/dspine`, `qwen3.8-27b/llama/mtp`

## Catalog

Pinned in `crates/nekko-engine/src/run_options.rs`. Each entry includes:
- the base model's HF repo and file (or folder for folder downloads)
- the drafter's HF repo, file and sha256 (when pinned)
- which engine runs the combo
- whether it is runnable in this Nekko version

A changed bench feed can never cause Nekko to download or run anything new: the
catalog is the trust boundary.

## IPC channels

| Channel | Direction | Purpose |
|---|---|---|
| `engine:runOptions` | UI -> daemon | Combo catalog, filtered to a model key |
| `engine:downloadRunOption` | UI -> daemon | Queue base + drafter downloads |
| `bench:results` (`window.nekko.benchResults(refresh)`) | UI -> daemon | The nekko-bench feed, `{source, fetchedAt, hardwareClass, feed}`; called with `true` on open, which fetches at most every 6 h |

## Tags

| Tag | Meaning |
|---|---|
| Recommended | Nekko team pick for this model and GPU, from nekko-bench picks |
| Fastest | Highest decode speed measured for this GPU |
| Most reliable | llama.cpp + MTP: most stable, no separate downloads |

Tags come from the bench feed's picks for the machine's hardware class, and
only from them: with no feed there are no tags. A model-specific pick holds
combo ids. A `"*"` pick (any model on that hardware) holds engine ids; Recommended
and Fastest then resolve to that engine's fastest measured combo, Most reliable to
that engine's own MTP combo. Exactly one row, the Recommended one, has the filled
button; the others are quiet buttons. Risks (from the feed, at most three per way,
most important first) appear once, behind a single "Risks of each" disclosure.

## Download flow

Pressing Download on a row calls `engine:downloadRunOption(comboId)`:

1. Daemon finds the combo in the pinned catalog.
2. Checks `runnable: true`; if false, returns a refusal.
3. Builds and queues a download job for the base model GGUF (unless already on
   disk or already in the queue).
4. Builds and queues a download job for the drafter (unless already on disk or
   in the queue):
   - Single-file drafter (DFlash2): queued directly with sha256 verification.
   - Folder drafter (DSpine safetensors): catalog enumerates the repo files,
     then all are queued.
   - MTP: no separate drafter download.
5. Returns `{ ok: true, message }`. The UI shows the existing download progress
   via the downloads panel.

## Bench numbers

Each row shows one comparable example from the website workload of one run:
decode tok/s, the time for one website (the run's wall time over its prompts) and
average GPU watts. The heading names the GPU they were measured on. When the
machine's GPU was not measured, the nearest measured card's numbers are scaled to
it by memory bandwidth (this card's over the measured one's, from the hardware
table; `speedScale` on `bench:results`, by the measured GPU's name): the speed reads
"~159 tok/s", the time for a website scales with it, the measured card's power
draw is left out, and the speed's tooltip gives the measured figure and the ratio
(updated 2026-12-05, #4185). The heading says "Measured on <GPU>, scaled to your
GPU". Where the table does not know either card, the measured card's numbers are
shown as measured and the heading says "Measured on <GPU>, not your GPU". Results and picks are
matched against the machine's class (`nvidia-rtx-5090`, from `hardwareClassOf`),
spelled the same way in the feed (picks by prefix, `nvidia-rtx-50`). A way this version cannot run yet shows no numbers.

A way that needs an engine that is not installed (flyx) says "Installs flyx first
(<size>)", the size read from `engineInstallPreview`, never hard-coded; pressing
its button installs the engine, then queues the downloads. A base model already
on disk is left out of the size and noted in plain text.

## First-model preference question

After a user downloads their first local model (via the first-local-model flow),
Nekko shows a one-time preference question:

> "How do you want future downloads to run?"
> - Recommended (Nekko team pick)
> - Fastest
> - Most reliable

Each choice is a quiet radio row (Recommended selected to start, one filled
Continue button, a quiet Skip) with one comparable example from the same workload
and run, for the model just downloaded: "about 35 s a website, 397 tok/s, 545 W"
for flyx + DSpine, "about 73 s a website, 182 tok/s, 425 W" for the Nekko default
on an RTX 5090. With no feed there are no examples. The choice is saved to `settings.engine.preference`. The backend engines agent
reads it when planning which combo to load by default (#3497).

## States handled

| State | UI response |
|---|---|
| No combos for model | Section hidden |
| Combo runnable: false | "Not in this version of Nekko yet" instead of Download, no numbers |
| Bench feed unavailable | No numbers and no tags; the Nekko default keeps the filled button |
| GPU not in bench data | Nearest measured GPU's numbers, labelled "not your GPU"; tags from the nearest pick |
| Download already queued | Toast "Files already downloaded or queued." |

## Tests

- `apps/desktop/src/renderer/components/engine/runOptionNumbers.test.ts`: the example figures, the other-GPU fallback, engine picks resolving to combos.
- `FirstLocalModel.test.tsx`: the preference question is three radio rows, one primary button, with the feed's examples.
- `apps/desktop/scripts/run-options-sandbox.cjs` (with `run-options-fixture.tsx`): captures the real ModelDetail and preference step in Light and Dusk at 1280 and 390 px, and asserts the numbers, tags, single primary button, Basalt wording and no overflow against the feed.
- `crates/nekkod/src/downloads.rs`: the pinned revision, sha256 and size checks for run-option downloads.
- `packages/shared/src/benchmarks.test.ts` (from #3991): `hardwareClassOf`, `picksFor`, `resultsFor`.
