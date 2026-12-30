---
title: "iPhone: All, Cloud and Local tabs on the model picker (2026-11-05)"
area: phone
---

# iPhone: All, Cloud and Local tabs on the model picker (2026-11-05)

## Standalone choices on a paired phone

The computer omits draft-only helpers and rows claimed as a base model's draft from the phone's model list, including the Model Server load choices. A saved favorite cannot restore a missing helper. Choose the full model; its saved pairing remains intact. A name containing “draft” does not disqualify an ordinary model. The engine still refuses a draft-only file requested directly. This requires an updated host. Native interaction verification is pending.

**User intent:** Philip asked (2026-11-05) for the phone's model selection to get the desktop picker's top-level groups as a segmented slider, so the list can be narrowed to all cloud or all local models, matching the desktop.

**Status `[implemented 2026-11-05 on the native iPhone app; the filter logic (NekkoKit `ModelScope`) has unit tests passing in the Linux Swift container; the SwiftUI views compile and run only on the macOS CI (Native iOS), where the UI test `ModelTabsTests` switches the tabs over a seeded computer (`-uiTestModelTabs`: one cloud provider, one local) and checks each tab's rows; this iPhone's own picker is not driven by a test; Android implemented 2026-11-07 (#2113), see below]`**

**What the desktop does** (`apps/desktop/src/renderer/components/agent-console/ModelPicker.tsx`): a "Model source" group at the top of the picker, opening on All every time. Since #4478 it is three segments, **All**, **Cloud**, **Local**, and Fusion is a switch in the picker's third row instead of a segment (it had four, with **Fusion**, before). Cloud and Local filter the providers by `isLocalProvider` (`LOCAL_PROVIDER_KINDS`: llama.cpp, Ollama, LM Studio, vLLM), and the starred, recent and default rows follow the filter. Every segment stays on offer when it has nothing to list; the list then says there are no models.

**On the iPhone:**

- Both pickers, the computer's (`ModelPicker`: New chat, a chat's model chip, Model and effort) and this iPhone's (`PhoneModelPicker`, for chats that run on the iPhone), show a segmented control pinned under the title: **All**, **Cloud**, **Local**, in the desktop's order and words. There is no Fusion: the phone never offers Auto.
- It opens on **All** each time, as the desktop does. Switching only filters the list; it never picks a model or changes the chat.
- **Cloud** lists the providers that are not local model servers, **Local** the ones that are (`PublicProvider.isLocal`, the same kinds as the desktop). *Starred on your computer* follows the tab. Search works within the tab.
- An empty tab stays selectable and says so: *No local model servers on this computer.* or *No cloud providers on this computer.* On this iPhone every provider is a cloud API (local servers need a computer), so its Local tab says *Local models run on a computer. Start the chat on a computer to use them.*
- Accessibility: the control is labelled *Model source* (identifier `modelPicker.scope`); the empty-tab line is `modelPicker.emptyScope`. New strings are in `Localizable.xcstrings` in the app's seven languages.

**Computer details (#2053, in progress):** The Models section starts collapsed and shows a count. Expanding it offers **All**, **Cloud** and **Local** filters, using the computer's provider kinds; an empty group says so. This is separate from choosing a model in the picker. The iOS source is implemented, but native build and visual verification for this change are in progress. Android parity is tracked under [parent #2053](https://github.com/nekko-labs/nekko-agent/issues/2053) until a separate issue exists.

**Acceptance:** with a computer that has a cloud provider and a local one, Cloud shows only the cloud provider's section and its stars, Local only the local one's, All both; picking a model in any tab picks it as before.

**Privacy and security:** none new. The filter reads the provider kinds the phone already receives (`providers:list`); nothing is sent or stored.

**Android (#2113, 2026-11-07)** `[implemented; JVM tests (ModelScopeTest: order and default, each tab's providers by kind, empty tabs, stars and search within the tab); seen on an API 37 Pixel 10 Pro emulator through a debug-only fixture (`ModelTabsEvidenceActivity`, one cloud provider and one local), All, Cloud and Local tapped; not yet against a paired computer or on a physical phone]`: the computer's model list (`ModelList`, used by New chat and by a chat's Model and effort sheet) has a Material segmented button row (`SingleChoiceSegmentedButtonRow`) above it: **All**, **Cloud**, **Local**, in the same order and words, opening on All each time it is shown. The filter is `ModelScope` (`data/ModelChoice.kt`), by `LocalProviders` (the same kinds as the desktop). Starred rows and search follow the tab; an empty tab stays selectable and says *No local model servers on this computer.* or *No cloud providers on this computer.* The row is labelled *Model source* for TalkBack (test tag `modelPicker.scope`; the empty line is `modelPicker.emptyScope`). Strings are in all seven languages, taken from the iPhone's catalog. Android has no picker for models on the phone itself, so the iPhone's phone-picker Local note has no Android counterpart.

**Evidence:** the iPhone's screenshots come from the macOS CI run's UI-test attachments; Android's are in the description of the PR that closed #2113 (captured from the debug fixture).

**Rows say what the provider reported (2026-11-17, #2925):** each row now shows a local model's parameters and size, or a cloud model's context window, folds dated snapshots under their model, and shows the provider's limits under its name. See [iphone-new-chat-connect-checklist.md](iphone-new-chat-connect-checklist.md#model-picker-size-context-folded-snapshots-and-limits-2925). Android: [#2950](https://github.com/nekko-labs/nekko-agent/issues/2950).
