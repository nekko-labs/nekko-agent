---
title: "Models library: a model opens in place, under the engine in use"
area: models
---

# Models library: a model opens in place, under the engine in use

**Issue:** #4084 · **Design:** `nekko-designs/models-page-design-v4.html`, direction A  
**Status:** `[implemented; renderer-verified in an isolated fixture (model-rows-sandbox); not yet checked against a real engine]`

## Why

Philip, 2026-12-04: "It's confusing having a second click on the right side after seeing a model and I think the page has expanded in style to have more focus on the engine in use, the model bundles with drafters for example, and the different options for models based on performance too." Of three directions (open in place, a page per model, an engine grid) he chose the first for the library.

## Choosing a model (#5008)

The [v5 design](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/models-page-design-v5.html) replaces the flat list. A model opens from its whole header, with a turning chevron and a short summary. File actions live inside, not a second time in the header. Downloads show file sizes and estimated fit without requiring users to understand quantization. Optional speed boosters are separate from the base download.

For an empty library with a recommended Chat model, start with that model, what to try, its download size and fit warnings. Hardware details, other file sizes and recommendations for other tasks are available on demand. Without a Chat pick, keep the full list. This uses the existing recommendations, not a new ranking or automatic download.

## What it does

**On this machine** is one column. The list's own right-hand **Model Details** pane is gone.

- **The engine in use leads the list.** One line above the filter: "Runs on", the engine and its version, its label (Most stable, Fastest here), and the memory it has (for example "48.0 GB unified memory"). With more than one installed chat engine the name is a picker, and choosing one puts it in use for every model, as the Engines block's Use does. AirLLM is never offered there: a checkpoint loads on it by its format. When this machine can run a faster engine it has not installed, the line says "<engine> is faster here" and that link opens the Engines block.
- **A model opens under its own row.** Selecting a family opens it in place; selecting it again, or another family, closes it (one open at a time). What it opens to, in order:
  1. **Ways to run on <engine in use>**, for a model Nekko has measured (today Qwen3.8-27B; see [Ways to run a model](run-options.md)). The ways on the engine in use lead, fastest measured first. When a way on another engine is faster, one line says so ("On flyx this model runs at 397 tok/s with DSpine."), and every other engine's ways are folded under **On other engines (n)**. With no feed, or no way on the engine in use, the ways keep the catalog order as before.
  2. What the first variant needs on the GPU (the VRAM bar), above the files so it is read before choosing one to load (Philip, 2026-12-06).
  3. **On this machine** (one file) or **n variants on this machine**: the variant rows, each with its own Load and settings, and installed drafter and LoRA companions under their base as before. The first variant (the one in memory, else the largest) opens with its settings already showing: a closed row did not read as something to click (Philip, 2026-12-06: "the loaded model is hard to know it's a button. let's just expand by default"). Its row still closes and reopens them. The label reads at the size of the rows under it, not smaller ([design system](../../docs/design-system.md#type): 14 / 600 on a page). A draft already installed beside a base it runs with is not a row of its own: the base's row names the pairing ("Draft: <name>") and the two load together; a draft with no base here stays a row, saying what it needs. Each section shows its first 12 rows and a **Show more** button, so a big library mounts a page, not every row (Philip, 2026-12-18: "we show too many items on the left panel at once. let's show maybe the top 12 of each section, then a show more button").
  4. **Other sizes and builds**, folded: the publisher's other quantizations, with a picker when the family comes from more than one repository. When Ways to run is shown above, this list does not repeat it, and its Download buttons stay quiet so the page keeps one primary button.
- ~~**Find new models is unchanged:** its list and details stay side by side, since a search result is read before it is chosen.~~ Superseded 2026-12-04 by [one list and one search](models-one-list.md): a model not downloaded yet opens in place too.

## Not in this change

- **Choosing a way so Load uses it.** The design has a radio per way that sets what Load loads. Loads do not follow a saved way yet (#3987), so each way keeps its Download or Use button.
- **The row line naming its drafter and speed** ("Q4_K_M + DSpine · 397 tok/s"). It needs the same saved way.
- Directions B (a page per model) and C (an engine grid) were not built.

## Privacy and data

No new data, permission or network use. The engine picker writes the same `chatEngine` setting the Engines block writes.

## Tests

- `apps/desktop/src/renderer/components/engine/openInPlace.test.ts`: which engines the line offers, the faster engine it names, the ways' order on the engine in use, and which families have measured ways.
- `apps/desktop/scripts/model-rows-sandbox.cjs` (real renderer, hidden window): a model opens directly under its row with no side pane, one at a time, with its variant's settings already open; the engine line's picker, label and faster link; a measured model's ways lead with the engine in use, fastest first, the faster line and the fold; picking an engine saves it; no overflow at 390 px. Captures Light, Dusk and 390 px.
