---
title: "Models: one list and one search, downloads first, folders folded above"
area: models
---

# Models: one list and one search, downloads first, folders folded above

**Issue:** #4148 (search: #4143) · **Status:** `[implemented 2026-12-04; unit-tested (modelsOneList.test.tsx, downloadGroups.test.tsx, catalog search tests); not yet checked in the packaged app]`

## Why

Philip, 2026-12-04: "I want to unify the search for new models and search for existing. update the place holder text to search for new models or installed ones. The search results should show the matching installed ones first, then the rest. For downloading ones, let's remove the separate section and just have the ones downloading show up first in the list with the downloading state." And: "move model folders to be a collapsible section before the model list. we can make the folder rows a little more streamlined, and they should expand to show simple rows of the models detected from it."

In the same request: a search for "qwen 4" found no Qwen4 build, the day after Qwen4-35B-A3B came out with GGUFs from unsloth, bartowski, lmstudio-community and ggml-org.

## What it does

The Models section under the Model server is one column, in this order:

1. **Model folders**, folded, with a one-line summary ("4 folders · 1 more found"). Opened, the rows start right away with no intro line. Each folder is one row: its name (Nekko Agent, LM Studio, Ollama, Custom folder…), its path under it, and on the right what it holds ("12 models · 140 GB", "Off", "Not on disk"). Other folders have a switch (scan it or not) and an X that removes the row from the list (it never deletes files, so it is not a trash can) `[updated 2026-12-05]`; Nekko Agent's own folder ("Downloads go here") has neither. A folder opens to simple rows of the models the library found in it: name, quantization, size. Under the rows: **Add a folder** (a path field), then **Also on this machine** for recognised folders the list does not cover yet, each with Add. Path editing in place is gone: remove a folder and add the new path.
2. ~~**The engine in use** line, as before.~~ `[removed 2026-12-09, #4492]` Each model now picks its engine in its own setup row; see [Models: a model's setup, and drafters](model-setup-and-drafters.md).
3. **One search field and one line of filters** `[updated 2026-12-07]`. The field has a search glyph, the placeholder "Search for new models or installed ones", and, where more than one applies, the format picker inside it at its end as a word with a caret: **All formats** by default (a search asks each format this machine runs and alternates the answers), or GGUF, MLX or Safetensors alone `[updated 2026-12-09, #4492]`. Under it, one line: the kind tabs (All, Chat, Pictures, Video, Drafts, Best for this machine) on the left, and on the right the count and the sort (Recent, Name, Size, as a word with a caret, when more than one model is on disk). On a narrow window the count and sort wrap under the tabs. Request (Philip): "simplify the search area a bit. the model type doesn't need to be full width, we don't need a dedicated row for the sorting, etc."
4. **The list:**
   - **Downloads lead**: every model download still going (queued, downloading, checking) and every failed one, newest first, as rows with the state and percentage on the right, a progress bar, the size and speed, and a cancel (or, once failed, dismiss) button. A download of several files folds its files under "n files". A finished download leaves the list; the model's own row takes over. A search filters downloads by name and repository too.
   - **Then the models on this machine** that match, in the chosen sort, each opening in place as in [Models library: a model opens in place](models-library-opens-in-place.md).
   - **Then, with a search, the models on Hugging Face** that are not on this machine, under **From Hugging Face** (under Pictures or Video with no search, the set-up picks under **Set up by Nekko**). These rows open in place too, to their ways to run (where measured) and their builds, each with Download, with a picker when a family comes from several repositories. Picture and video remixes stay behind **Show n more from Hugging Face**.
   - The count, on the tabs' line, says "n on this machine", plus "Searching Hugging Face…" or "n on Hugging Face" once there is a search. It is not shown under Best for this machine.
5. **Best for this machine** shows the picks in place of the list (downloads still lead). An empty library opens on it, with "Add a file I already have" under it.

The **Downloads** and **Folders** tabs and the **On this machine / Find new models** switch are gone, and so is Find's side-by-side Model Details pane. Copy that pointed at "Models → Downloads" (Photo's setup) now points at the top of the Models list.

**Searching for a new release.** The catalog asks Hugging Face for the most downloaded and the trending matches at once and alternates the two lists, each repository once (`crates/nekko-engine/src/catalog.rs`, `interleave_search`). Download counts trail a release by days, so the trending list is what brings a model from this week into the 20 results.

**Sorting the Hugging Face results** `[implemented 2026-12-24, #5766; unit-tested and checked in the isolated renderer; not yet checked in the packaged app]`. With a search, the **From Hugging Face** heading carries its own sort, separate from the one for installed models: **Best match** (the default, the alternating order above), **Newest** (when the repository was published, not last updated) and **Most downloads**. Request (Philip): "we need sorting for online model searching. (best match, newest, most downloads)".

- The sort is sent to Hugging Face, so it picks which 20 results come back, not just their order on screen. With several formats, the answers are merged by date or downloads.
- Under Newest and Most downloads each row leads with the figure it is placed by ("added 3 days ago", "1.7M downloads"). A family takes its newest or most downloaded repository.
- The choice lasts while the page is open. The sort stays on screen when it finds nothing, so it can be changed back.
- Newest shows whatever was just published, including repositories nobody has downloaded yet.

## Supersedes

Where older spec files say **Find new models** or **On this machine** as a half of the page (engines, AirLLM, hardware-aware recommendations, run options, the Models page rework), they now mean this one list: a search covers both, and every format this machine runs (since 2026-12-09).

## Privacy and data

No new data or permission. A search sends the same query to Hugging Face as before, in two requests instead of one.

## Not in this change

- A download is its own row, not merged into its family's row with a progress state.
- Removing a folder still has no Undo.

## Model source picker

Tracking: [#4814](https://github.com/nekko-labs/nekko-agent/issues/4814). `[implemented in the shared renderer; isolated renderer and component checks passed; packaged-app verification pending]`

- **Source** defaults to **Hugging Face**, with **Docker Hub**, **ModelScope**, and **Kaggle Models** as alternatives. Hugging Face keeps in-app search and downloads.
- An alternative shows **Browse <source>** and opens that provider’s model catalog in a separate tab or the system browser. No search text, credentials, or private data are sent when changing the selection. The page still filters installed models and download rows by the text in the search field and no longer requests Hugging Face catalog results or details while an alternative is selected in this list.
- Format filtering belongs to the in-app catalog; it does not appear to apply to the external sites. These are browsing links, not native download integrations. Download from the provider and add compatible files to a configured model folder. The provider controls any login and file access.
- This picker does not change onboarding or model recommendations. Searching and installing directly from the alternate providers, including the no-Hugging-Face first-install test, is separate work.
