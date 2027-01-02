---
title: "Fusion routing and model capability tiers"
area: chat
---

# Fusion routing and model capability tiers

Implemented and locally verified in [PR #2737](https://github.com/nekko-labs/nekko-agent/pull/2737), tracking [#2731](https://github.com/nekko-labs/nekko-agent/issues/2731). Design: [editable canvas](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fusion-router-design.html).

## Intent and permission

Choosing a ChatGPT model must not silently choose a local provider for its delegates. Model selection, provider-switching permission, and relative model capability are independent.

- A pinned model (or a Fusion chat limited to its own provider: an Auto chat from before #4527, or an offline or incognito one) keeps automatic replies and subagents on that configured provider/account.
- **Fusion** explicitly enables both existing per-chat flags: `autoModel: true` and `autoProviderSwitch: true`. Both must be true booleans; missing flags, stale switching flags on a pinned model, and the global subagent preference do not grant permission.
- The daemon requires Fusion for *every* change of configured provider, including cloud-to-cloud, local-to-local, agent-supplied targets, saved exact routes, and resuming a child. It checks the persisted parent and target before discovery/creation/admission. A same-provider exact model remains allowed without Fusion.
- Cloud-only, offline/incognito, endpoint/provider/model validation, and sandbox restrictions still win. Fusion does not clear privacy settings. Explicit cross-provider picks in a non-Fusion chat fail visibly without starting a child or silently replacing that exact route.
- Automatic local preferences in a non-Fusion chat resolve on the current provider instead. The Subagents control explains this effective boundary.
- Picking a concrete model while Fusion is on saves the chat’s explicit primary without changing either flag. While Fusion is off, a concrete pick clears stale switching permission. The primary is tried before automatic ranking when available and permitted, and can be cleared without turning Fusion off. No privacy setting is changed.

## Photos in a chat

`[implemented 2026-12-29 in the shared desktop/Local Web UI renderer; unit tests; not yet seen in a packaged app]` An ordinary chat handles photos. Image mode exists for the controls that make and edit pictures, not for looking at them.

- When the message being sent, or any earlier user message in the chat, has a photo, Fusion passes over models known not to take images, including the chat's primary model.
- A model whose inputs are unknown stays eligible. If nothing that can see is available, Fusion picks as it would without the photo.
- Permissions do not change: a photo never lets an offline, incognito or single-provider chat leave its provider.

## In the model picker (#4527)

`[implemented 2026-12-09 in the shared desktop/Local Web UI renderer and the daemon; unit tests and an isolated Electron fixture at 1200px and 390px; not yet seen in a packaged app]` Design: [model-picker-fusion-column-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/model-picker-fusion-column-design-v2.html). Supersedes the Fusion row of #4478 ([decision 0169](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0169-fusion-is-the-model-pickers-third-column-and-the-default-for-new-chats.md)).

[V3 design](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/model-picker-automatic-design-v3.html) supersedes the labels below the original design. Implemented in the shared picker and phone model lists; packaged and iOS verification pending. Fusion Router remains the engine, with no migration or changes to routing.

- **Configure without picking.** Desktop and Local Web UI offer a separate sliders action for writable rows on this computer’s Model Server. Open the exact model’s library entry and use the Models controls for draft, supported engine, context, parallel sessions and applicable advanced load settings. Edits save for this model across chats, not just the current chat. Opening the editor does not write, select or reload. Only an explicit load or reload changes the running copy. Never target a same-named model on another computer. External and read-only rows keep inspection only. Native iOS and Android use the paired computer’s Model Server only. Listing controls and saving a patch (`engine:modelSetup`) both require Change with a fresh signed proof and the computer’s existing **Connected devices choose model settings** switch. The server returns runtime-specific controls, usable installed engines and draft choices without exposing library paths. It validates changed fields against the current library, merges them into the preset in one library turn, and leaves unrelated fields intact. Offer flyx only for supported architectures. Exclude adapter weights from standalone models and draft choices. When changing the engine or draft, validate the resulting pair together, including any existing LoRA adapter, before saving either change. Clearing a field restores the engine default. For GGUF, parallel slots, GPU layers and advanced load controls apply to llama.cpp only. Preview controls and draft choices for the selected engine (including Auto) without writing. Keep compatible pending edits and let the user switch back or explicitly discard incompatible ones before saving. When switching away from Bloomery, allow an unavailable retained draft to be replaced or set to None in the same save. Validate edits against the resulting runtime, including when the same patch selects or clears an engine. An explicit None for draft disables speculative decoding on llama.cpp, flyx and MLX. Bloomery manages speculation itself and does not offer a draft control. The phone does not issue load commands. Older and locked computers still allow inspection of existing model facts. Live hardware and paired-device verification remain release QA.
- **Phone load controls.** Use the Model Server split-track slider, not number entry, for total context, parallel slots and GPU layers. Show the current value and endpoints. Context starts at 4k or the smaller limit, steps through 10k multiples and ends at the exact computer limit. Keep a saved custom stop. Auto clears only that setting. Do not invent recommendations. Keep advanced controls and model details collapsed while editing.
- **Inspect without picking.** Local rows prioritize names over paths. Hover or focus a model on desktop, or open Details from its configuration or a read-only row’s info button on touch screens. Inspection must preserve selection, favorites and routing. Show the full path, total and active parameters, maximum and configured contexts, quantization and saved load settings only when reported. Never infer missing values, request file contents or expose arbitrary configuration. Phone sheets scroll in short or folded layouts.

- **Layout.** `[superseded 2027-01-02, #6382]` **Automatic** is the first row of [one list](../desktop/model-picker-tool-categories-artifacts-tab-and-wall-polish.md#one-list-with-details-6382), with its switch on the row and these settings as its details. Before: Cloud, Local and **Automatic** side by side (the popover grows to 1000px when the window allows, else 760px with Cloud and Local stacked in one column beside Fusion). Under 600px the three stack in one scroll, **Automatic first**. A picker with only one kind of model shows that kind beside Fusion.
- **Search.** One full-width field. The **All / Cloud / Local** filter appears inside it only while there is a search term; searching sets the Fusion column aside so the matches get the room. Clearing the term puts the filter back to All.
- **Off.** The heading reads **Automatic** with a "Recommended" note. The title is **Let Nekko decide**, with the **Automatic for this chat** switch off; below it, that Nekko reads each prompt and sends it to the best agents and models for the job, lighter work going to subagents. The **Approach** shows (so its choice is visible before turning Fusion on), then "Change what Fusion uses ›".
- **On.** The title reads **Nekko decides** with a switch to turn it off. Then the **Approach** as a 2×2 choice: Balanced, Economical, Quality first, Capacity fallback. With local models present, **Lead** and **Subagents** each offer **Cloud / Local**, each followed by one status line saying what that preference means on this computer now (below). Without local models: "Nekko uses your cloud models", with "Get a local model ›". Then **Models Nekko can use** (N of M) and a link to the tier settings.
- **Starting pool (#4804).** Enabling Fusion seeds each unset role with eligible starred models, the five most recently used model choices, and current capable releases. For Qwen, prefer generation before size. Already customized roles, including an explicit “all,” are not overwritten. The model picker’s **Show more** reveals previous versions and other less common entries per account; search always matches the full catalog. The current choice, default, recent and starred models remain directly accessible.
- **Models Nekko can use** opens in place of the column: one list grouped by provider, a **Lead** and a **Subagents** column of checkboxes. Each column's header box sits right of its label, lined up with the row boxes, and ticks or clears the whole column (mixed when some are ticked). A model too weak for a role has that box disabled, with why ("Small · subagents only", "Too small for agent work"); an unclassified one reads "No tier yet · Set one ›". In a column beside the models, the list fills the height the picker has and is the only part that scrolls, so the last model and the footer always stay reachable. With every Lead box cleared, the footer warns that Fusion cannot pick a model. Applies to every Fusion chat.
- **Label.** The composer says **Auto**. The shared picker preserves the next model (Auto → Haiku), explicit primary (Auto · Sonnet) or restriction (Auto · ChatGPT only); fixed chats show their model. A restricted chat offers “Use every provider” as before. No data migration: such a chat has `autoModel` without `autoProviderSwitch` (`fusionMode` = `provider`), and routes with `pickFusion` over its own provider's pool, falling back to the old same-provider pick when no model there is classified.
- **Default.** A new top-level chat starts on Fusion (`autoModel` and `autoProviderSwitch` true) unless the saved chat defaults say otherwise: picking a primary while Fusion is on does not change the default for future chats. Offline chats never start on Fusion across providers.
- Turning Fusion off keeps the explicit primary if set, otherwise it chooses a concrete model on the chat’s provider.
- Offline and incognito chats keep Fusion on their own provider; the off switch cannot be enabled, and "Use every provider" absent, with the reason ("Offline chats stay on this computer", "Incognito chats stay on one model").
- Pickers that cannot route (a workflow step, the new-window and bulk model pickers) show no Fusion column.
- Phones: [#4479](https://github.com/nekko-labs/nekko-agent/issues/4479) (iPhone), [#4480](https://github.com/nekko-labs/nekko-agent/issues/4480) (Android).

### Is a local model strong enough? (#4527)

Preferring local only helps when a local model can do the job, so the preference is a preference, never a downgrade:

| Role | Needs | Otherwise |
| --- | --- | --- |
| Lead (drives the chat) | A local model at **Medium** or above (`LEAD_MIN_CAPABILITY`). A cloud model of any classified tier can lead. | Cloud leads. The column says which local model is too small ("No local model can lead yet: Qwen 8B is too small to drive a chat. Cloud leads until one can.") with "Find a model that fits this computer ›". |
| Subagents | A local model at **Small** or above (`SUBAGENT_MIN_CAPABILITY`). | Subagents run on cloud, and the column says so. |
| Either | A capability tier, suggested or set by the user. | An unclassified model takes no role until it has one. |

The gate is the capability tier alone. Speed is not part of it yet: `ModelInfo` carries no measured tokens per second for the routing code, so a strong-but-slow local model can still lead. Measured speed as a second gate is planned, not implemented.

Storage, in `AppSettings.fusion`:

- `lead: 'cloud' | 'local'` (missing: cloud; a saved `strategy: 'local-first'` reads as Balanced with a local lead, and choosing a lead side rewrites it to Balanced).
- `excluded: { lead?: string[]; subagents?: string[] }` of `providerId::modelId`. A list of what is *out*, so a newly added model takes part by default.
- Subagents' side maps onto the existing global choice: Local is `auto-local`, Cloud is `auto-same-provider`; either clears a saved exact subagent model. The daemon skips models in `excluded.subagents` when the chat is on Fusion. **Same model as the chat** is no longer offered (a saved one still works and still shows).

## Strategies

`AppSettings.fusion.strategy` applies to Fusion chats in the shared desktop/local-web renderer; selecting a strategy does not enable Fusion on any chat. Invalid/missing values use `balanced`.

| Strategy | Ranking |
| --- | --- |
| Balanced | Rules classify a quick task as Small or above, a complex task as Medium or above. Prefer the closest suitable tier, then known per-turn cost. |
| Economical | Same task suitability floor; prefer the lowest known per-turn cost first, then the closest tier. Unknown prices are not assumed free. |
| Quality first | Prefer the strongest available classified tier, then known cost. |
| Local first | No longer offered (#4527): it reads as Balanced with **Lead: Local**. Within the tier the task needs, the chosen lead side ranks first. |
| Capacity fallback | Keep the current provider while healthy; when spent, blocked, or under subscription pressure, look for a ready lower-risk route at or above the home model’s capability. |

Eligibility precedes ranking: enabled and permitted providers, chat-capable model, model availability, provider limits, privacy restrictions, the existing restriction against overflowing onto Claude Code, the Lead list (`fusion.excluded.lead`), and the local lead floor (a local model below Medium never leads). Loaded status, favorites and the home provider break remaining ties deterministically. A route reason names strategy, task complexity, capability, provider and loaded status when applicable. A Fusion pool with no eligible classified model returns no pick, not a fabricated runnable route.

These are deterministic rules. No extra classifier call, telemetry or credential disclosure is introduced. Existing same-provider Auto quality profiles and messaging Auto's legacy ranking remain unchanged unless the user explicitly assigns a model tier.

### Subscription pressure (#4801)

Desktop and Local Web UI’s Fusion lead reads one active-profile aggregate from the daemon at dispatch, scoped to the actual subscription used by each in-flight turn. It excludes the sending chat, incognito turns and idle chats, deduplicates overlapping turns per chat and sign-in, and shares load across provider entries with the same sign-in reference. Work scales with live turns only; there is no history scan, provider request, new polling loop, or token-by-token accounting. It is an advisory snapshot, not a concurrency reservation or a view of activity outside this daemon.

Fusion combines the tightest fresh quota window applicable to the model with the count of other running chats. It uses three risk bands: `max(0, percentUsed − 65) + 8 × min(4, otherChats)` with boundaries at 15 and 30. Missing, stale and reset windows do not contribute to the soft signal, but active chats still do. Pressure does not make a model ineligible and never bypasses existing eligibility or task suitability. Balanced and Economical prefer lower pressure within the chosen lead side before cost or closest tier; Quality first uses it within the strongest tier. Capacity fallback stays home unless a suitable lower-risk route exists. If the daemon cannot supply counts, selection continues with cached usage alone. An available explicitly chosen Fusion primary still runs first; pressure ranks fallback candidates when the primary cannot serve. Pinned models and headless/native routing are unchanged.

## Capability scale

Settings → Agents → **Fusion routing → Model capability tiers** lists chat models by provider and offers search, override and reset.

| Tier | Meaning |
| --- | --- |
| Small | Lightweight requests and focused workers; suggested for Haiku/mini/nano/flash and small parameter-count models. |
| Medium | Everyday coding/synthesis; suggested for Sonnet and medium parameter-count models. |
| Large | Harder multi-step work; suggested for Opus and larger models. |
| Frontier | Optional top capability tier; suggested for Fable and very large parameter-count models, or explicitly assigned. |

This is a workload-relative heuristic, not benchmark evidence or a promise that parameter count determines intelligence. Shared `model-tiers.json` supplies the same suggestion rules to TypeScript and Rust. Small variants are matched before their parent family. The UI distinguishes **Suggested**, **Your classification**, and **Unclassified**. Unknown models are excluded from explicit tier routing until classified; an exact pick can still use one. Reset deletes the user override rather than persisting today's guess.

Storage: `fusion.modelTiers` maps `providerId::modelId` to `small | medium | large | frontier`. Provider/account-scoped keys prevent one provider's classification from changing another's same-named model. Existing settings without this object require no migration.

## Subagents

The global choices are now named Lighter model (`auto`), Prefer cloud (`auto-same-provider`), Prefer local (`auto-local`) and an exact model; Same model as the chat (`inherit`) is no longer offered but still honored when saved (#4527). `orchestration.subagentTier` adds `small | medium | large | frontier | smaller` (missing means smaller). A tier target selects that tier, then the nearest smaller eligible tier, never automatically exceeding the parent's capability. Loaded status breaks ties, rather than silently replacing a requested Medium with a loaded Small. Default Auto only considers already-loaded local models; prefer-local may use an unloaded model, but only in Fusion. With no eligible automatic choice, the parent model is inherited; exact picks never fall back.

Legacy default same-provider Auto keeps its established top-family downshift (including the closest-family/name preference) when no tier settings exist. Explicit tier targets and classifications use the new scale. Claude Code uses its existing `CLAUDE_CODE_SUBAGENT_MODEL` mechanism: Small → Haiku, Medium → Sonnet, Large/Frontier → Opus, capped by the parent's tier. A Frontier alias is not invented for the installed CLI.

## Verification and scope

#4804 is implemented in the shared desktop/Local Web UI picker; the native phone pickers are unchanged (tracked above). Isolated renderer evidence uses synthetic catalogs; it is not a live inference or packaged-app check.

Acceptance includes both-flag truth tables, stale flags, explicit and saved routes, Cloud-only, resume after consent removal, provider-scoped classification/reset, small variants, unknown/non-chat models, all strategies, and local Small versus Medium targets. UI evidence uses synthetic production-component fixtures at matching 1200px/390px light/dark viewports with a disposable profile, denied external network and no real user data.

All 4,611 shared/desktop TypeScript tests, desktop build/typecheck, both daemon permission/tier regressions, six subagent tests and messaging/turn contract suites pass. Thirty-six isolated Electron assertions pass; narrow light/dark and wide layouts plus recorded scroll frames were inspected. Sixteen PNGs and two GIFs are published with verified URLs in PR #2737. One unrelated context-preview token golden fails identically on base, tracked in [#2736](https://github.com/nekko-labs/nekko-agent/issues/2736), with its assertion unchanged. No live cloud/local inference or packaged-app verification is claimed. Native phone clients do not expose these controls. Headless messaging continues its same-provider Auto route; the new cross-provider strategy controls belong to the shared renderer, not a new engine-wide headless scheduling service. A model-based classifier and measured latency/benchmark-driven tiering remain planned extensions, not implemented options.
