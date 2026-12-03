# Run Options Spec

**Issues:** #3496 (UI), #3497 (backend), umbrella #3987  
**Status:** shipped in this branch (UI only); backend preference wiring is #3497

## What it is

"Ways to run" is a section on a supported model's detail page that shows every
tested combination of base model, engine and drafter for that model, with the
team's picks (Recommended / Fastest / Most reliable), measured numbers from
nekko-bench, and a one-press download button.

The section appears only for models that have at least one entry in the
run-option catalog (`crates/nekko-engine/src/run_options.rs`). Today that is
Qwen3.8-27B; more models follow.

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
| `engine:benchResults` | UI -> daemon | Bench feed (bench-feed branch PR #3991) |

## Tags

| Tag | Meaning |
|---|---|
| Recommended | Nekko team pick for this model and GPU, from nekko-bench picks |
| Fastest | Highest decode speed measured for this GPU |
| Most reliable | llama.cpp + MTP: most stable, no separate downloads |

Tags come from the bench feed's picks for the machine's hardware class. When no
bench feed is available (channel absent) or no picks match the GPU, only "Most
reliable" is shown (always `llama/mtp`).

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

Numbers come from `engine:benchResults` (not yet merged; bench-feed PR #3991).
When the channel is absent or returns null, the numbers column is hidden and
the section renders without measurements.

Hardware class matching uses prefix walks: "nvidia-rtx-5090" matches picks
keyed at "nvidia-rtx-50", "nvidia-rtx", "nvidia", etc., taking the most
specific match.

## First-model preference question

After a user downloads their first local model (via the first-local-model flow),
Nekko shows a one-time preference question:

> "How do you want future downloads to run?"
> - Recommended (Nekko team pick)
> - Fastest
> - Most reliable

The choice is saved to `settings.engine.preference`. The backend engines agent
reads it when planning which combo to load by default (#3497).

## States handled

| State | UI response |
|---|---|
| No combos for model | Section hidden |
| Combo runnable: false | "Coming soon" instead of Download |
| Bench feed unavailable | Numbers column hidden |
| GPU not in bench data | "No numbers for your GPU"; tags from nearest class |
| Download already queued | Toast "Files already downloaded or queued." |

## Tests

`packages/shared/src/__tests__/benchmarks.test.ts`:
- `hardwareClassOf` converts GPU names correctly
- `picksFor` returns exact match, then longest prefix fallback, then null
- `resultsFor` returns exact match then prefix fallback
