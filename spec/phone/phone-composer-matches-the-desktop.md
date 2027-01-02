---
title: "Phone composer matches the desktop's (2026-11-10)"
area: phone
---

# Phone composer matches the desktop's (2026-11-10, [#2448](https://github.com/nekko-labs/nekko-agent/issues/2448))

## The desktop's box on the iPhone (2026-12-22, [#5417](https://github.com/nekko-labs/nekko-agent/issues/5417), [#5485](https://github.com/nekko-labs/nekko-agent/issues/5485))

`[implemented 2026-12-22 on iPhone and 2026-12-24 on Android (#5418); simulator and emulator only]`

**User intent.** Philip (2026-12-22): the phone's message box should match the desktop's on every point (the mic beside Send, the context bar instead of the ring, the Configurations chip), the sheet and the code should say *Configurations* so it is not confused with the *mode* (Chat, Photo, Video, Voice), and the effort slider and model list should match the desktop's model picker. In Simple, a configuration shows only its own icon and full name; Detailed adds the icons of what sets it apart. `[superseded on iPhone 2026-12-24: Philip, "for any mode, hide the icons in the configuration chiplet. Even advanced mode." The chip shows the configuration's icon, name and caret in every view; what sets it apart is only in its VoiceOver value.]` Design: `nekko-designs/phone-composer-configurations-design.html`.

- **Panel:** the message takes the full width. Under it: **+**, the mode chip, then the mic and Send. The mic stays beside Send while you type. Send turns into Stop while the agent works and nothing is typed. Send works while you dictate: one press stops, waits for the last words and sends ([Always-on dictation](../models/system-speech-models.md)).
- **Mode chip:** Chat, Photo, Video or Voice with a line on what each does. It replaces the Mode row in the + menu, and changes an open chat's mode in place.
- **Shelf** (the drawer under the panel): the configuration chip, the model chip with its effort as an underline, then context. Since 2026-12-23 the context count (*128k / 200k*) stands over its bar in Simple too ([#5570](https://github.com/nekko-labs/nekko-agent/issues/5570)), the model chip carries a usage bar under the effort, and New chat's computer and folder are in Configurations: see [the next section](#where-it-runs-usage-and-the-model-picker-2026-12-23). A line too long for the screen scrolls and fades at its end.
- **Configurations sheet:** an accent slider at the top left picks Simple or Advanced. Simple is Incognito, Folders, Approvals, Runs on, then a line naming what only Advanced shows that is set; it has no saved configurations, so no Revert, Update or Save. Runs on is read-only; Folders lists what is connected and opens its sheet (since 2026-12-25, [#5860](../context/chat-environment-folders-and-repositories.md#on-the-phones-2026-12-25-5860)). The sheet opens tall enough for all of Simple. Advanced has the saved configurations as pills, Approvals, then the rest. The switch is the iPhone's one *What shows* setting, so it applies to the whole app, not only the sheet. The model and effort are no longer here: they have their own chip.
- **New chat** picks a configuration before the chat exists: it starts in the starred one, sends the choice with the chat, and keeps it in the draft and in a prompt waiting for the computer. Creating, renaming and deleting configurations stay in an open chat.
- **Model picker** (look replaced 2026-12-23, next section): Recent and Starred first, then Cloud and Local. Each provider shows its current models with *Show more* for the rest (`ModelCuration`, a port of the desktop's `model-curation.ts`). The effort slider is pinned below, with the desktop's colour ramp and the level's name under it. Since 2026-12-24 ([#5615](https://github.com/nekko-labs/nekko-agent/issues/5615)) a small dot marks every level but the current one, on both sides of the handle and on both phones: Philip wanted the lower levels to stay visible so it is clear where to tap or slide to go back down. On the empty side they are faint ink. On the filled side they are dark on iPhone and a small copy of the handle on Android, so they stay clear of its speed lines.
- **An older computer** that sends no saved configurations: the chip in New chat names the Approvals level instead.
- **Android** has the same box, shelf and sheet, with 48 dp targets and Material sheets. An open chat's sheet had its Android form already ([#5486](https://github.com/nekko-labs/nekko-agent/issues/5486)).

Not built: the Fusion column ([#4479](https://github.com/nekko-labs/nekko-agent/issues/4479)) and starring a model from the picker. Not verified: a physical iPhone.

## A model that can't see photos (2026-12-29, [#6060](https://github.com/nekko-labs/nekko-agent/issues/6060))

`[implemented 2026-12-29 on iPhone and Android; simulator and emulator only]`

**User intent.** Philip (2026-12-29): chat models should be able to handle images, and the phones should warn about a model that can't, before the photo is sent.

With a photo in the box, New chat and an open chat say so under the photo when the picked model can't see it. The rule is the same on both phones (`PhotoNote`):

- **The model can't see:** "Qwen3 8B can't see photos." The button is *Use* another model on the same local server that can (a loaded one first). With none, the button opens the model picker.
- **A local model without its vision file** (`details.visionFile` is `missing`): it needs one more file, downloaded on the computer. Same buttons. The phone does not start the download.
- **The same, on a computer set to Always install** (`installForFiles`, which the phone reads and cannot change): it says the computer downloads the file first and then answers. No button.

A model whose provider doesn't say what it takes gets no note. Photo, Video and Voice chats don't show it, and Send is never blocked.

## Where it runs, usage and the model picker (2026-12-23)

`[implemented 2026-12-23 on iPhone and 2026-12-24 on Android; simulator and emulator only]`

**User intent.** Philip (2026-12-23), after using the box above: the computer and folder belong in the Configurations panel, not the composer; the model's effort should not wait for the picker to be opened; the context bar needs its numbers; the model chip should also show how close the account is to its limit, live but cheap; the picker should show the chosen account's limits under the effort, in the app's own look instead of the phone's default; and a swipe down inside the message should scroll it before it minimizes the composer. Designs: `nekko-designs/phone-composer-configurations-design-v2.html` and `nekko-designs/phone-model-picker-design.html`.

- **Computer and folder** ([#5567](https://github.com/nekko-labs/nekko-agent/issues/5567)): New chat's Configurations sheet starts with *Where it runs*, the computer and the folders, in Simple and Advanced. The composer has no line for them. A chat on this iPhone has the computer row only. The sheet opens at a height that fits all of Simple. Voice, Photo and Video chats have no Configurations sheet, so the iPhone's New chat keeps their computer menu.
- **Name and effort at once** ([#5568](https://github.com/nekko-labs/nekko-agent/issues/5568)): the model chip loads its provider's models itself, so its name and effort show without opening the picker. If the list doesn't arrive it asks again every 30 seconds while the chip is on screen.
- **Usage bar** ([#5571](https://github.com/nekko-labs/nekko-agent/issues/5571)): under the chip's stepped effort bar is a thin continuous one, the tightest limit that covers this model (the same choice as the limit line, `LimitLine.tightest`). Green below 75%, amber from 75% (or when the provider warns), red at the limit. No bar when the provider reports no limits. VoiceOver reads *Session limit 42% used*.
- **What it costs:** the computer already polls its providers and sends `limits:updated` when an answer changes. The phone reads the shared cache (`limits:get`) when a chip or picker appears, then again on that event for providers on screen only, at most once every 10 seconds per provider, with a 5 minute fallback. Nothing runs while no chip shows. A failed read keeps the last answer. One store holds the limits, so the chip, the picker and the limit line can't disagree.
- **Model picker** ([#5572](https://github.com/nekko-labs/nekko-agent/issues/5572), [#5573](https://github.com/nekko-labs/nekko-agent/issues/5573)): the app's own page: its paper, a search field (searching a computer's models adds All, Cloud and Local pills), with more than one Claude account a pill for each, then rows grouped by provider with the chosen model on an accent wash. A raised foot holds the effort slider and, under it, the limits of the chosen model's provider: its mark, name and account, then each limit's bar, percent and reset. Choosing a model from another provider or account changes them at once. The foot steps aside while the search keyboard is up. The picker for chats on this iPhone uses the same page; Android's phone-only chats keep their own list.
- **The account in use stays in view** `[implemented 2026-12-27 on iPhone, #5956; simulator only. Android: #5966]`: with several Claude accounts, the row of accounts scrolls to the one in use when the picker opens and when a model from another account is picked, Recent included, so its name is never cut off. Picking any model also ends a look at another account. Recent keeps a model once per account, and marks only the one on the account in use.
- **Swipe down in the message** ([#5574](https://github.com/nekko-labs/nekko-agent/issues/5574)): it scrolls the text until the first line shows; the next swipe minimizes the composer. Anywhere else in the composer it minimizes, as before.

**Android differs in one way:** a Photo or Voice form has no computer menu, so the computer is picked before switching to it.

**A picked configuration stays with its chat, on both phones** (Android since 2026-12-24, [#5670](https://github.com/nekko-labs/nekko-agent/issues/5670)). New chat's draft keeps the configuration and any Approvals set over it, and a chat waiting for the computer starts with both. On Android, New chat has the Configurations chip while the computer is offline too, once the phone has read that computer's list; before that it shows the folders as before. If the configuration was deleted on the computer meanwhile, Android's New chat starts in the starred one and says so. A waiting chat keeps the Approvals it was written with either way.

Tests: `ProviderWatchTests` (one read per interval, no reads for a provider not on screen), `NewChatChoicesTests`, `NewChatEntryTests.testSwipeDownInTheMessageScrollsItFirst`. On Android `ComputersRepositoryTest`, `ModelCurationTest`, `ComposerLayoutTest`, `ComposerEvidenceTest` and `ModeLineDeviceTest`. Not verified: a physical iPhone or Android phone, and a real provider's limits moving during a reply.

## Advanced Configurations has every desktop option (2026-12-24, [#5707](https://github.com/nekko-labs/nekko-agent/issues/5707))

`[implemented 2026-12-24 on iPhone and Android, for an open chat (#5707) and in New chat (#5724); simulator and emulator only]`

**User intent.** Philip (2026-12-24): the phone's Advanced view of Configurations should show every option the desktop's Advanced panel shows, and each should change the chat from the phone. Designs: `nekko-designs/configurations-panel-simple-detailed-design.html`, `nekko-designs/phone-composer-configurations-design-v2.html` and `nekko-designs/orchestration-mode-design-v2.html`.

**Before:** the phones' Advanced had the saved configurations, Approvals, a read-only *Where it runs*, the run settings as the model sheet's rows (including the retired Work mode, the superseded Orchestrate switch, Project rules and Privacy Shield, none of which the desktop panel shows), Tools, and one row *Skills, MCP servers and connectors: Set on the computer*. Missing were Skills, Saved prompt, Read other chats, MCP servers, Connectors, the three-way Orchestration mode, changing folders, and the reason a row is off.

- **Rows, in the desktop panel's groups** (`ModePanel.tsx`): *Environment*: Run on, Use worktrees, Folders, Memory (Everything, Project, Off). *Run with every chat*: Skills, Saved prompt. *Privacy*: Incognito, Read other chats, Internet access, Approvals, Tools, MCP servers, Connectors, and the chat's grants when it has any. *Approach*: Orchestration mode (No subagents, Swarm only, Optimized), Code mode. Then *Models*: Choose the model automatically and Cloud only, which the desktop has with its model picker.
- **Each reaches the run:** every choice is a `session:setOptions` key the computer already runs on (`approachSkills`, `savedPromptIds`, `disabledMcpServers`, `disabledConnectors`, `orchestrationMode`, `readOtherChats`, `memory`, `offline`, `incognito`, `gitIsolation`, `toolApproach`, `autoModel`, `cloudOnly`). The phone gate (`packages/shared/src/phone-access.ts`, golden `crates/nekko-remote/src/phone-access.json`) now lets the four new keys through, with `orchestrationMode` limited to its three values. `readOtherChats` joins the privacy keys that need the signed proof (`PHONE_GUARDED_OPTION_KEYS`), as `disabledMcpServers`, `disabledConnectors`, `memory` and `offline` already do, so the phone asks for Face ID or the screen lock. Folders use `session:setSupportingWorkspaces` and the picker the composer already has.
- **Lists:** `settings:get` gives a phone two new projections: `mcpServers` as id, name and enabled only (never a command, URL, header or environment), and `connectors` as the kinds that are connected. A computer without them shows *Update Nekko Agent on the computer* in the list. Skills come from `skills:listRunnable`, saved prompts from `settings.prompts`.
- **A row that can't change says why, in place** (the desktop's lock rules, `ChatConfigurationRules` in NekkoProtocol and the Android protocol module): Use worktrees in Sandbox or once the chat has started; Memory in Sandbox or incognito; Read other chats in Sandbox or incognito; Internet access with a cloud model; MCP servers and Connectors in Sandbox or offline; Saved prompt in Sandbox; Orchestration mode for Claude Code, agent apps, the computer's *No subagents* setting, or when the chat's settings rule subagents out; Code mode in Sandbox, for Claude Code and agent apps, and *Checking* until the provider list places the chat. An MCP server switched off on the computer for every chat shows, off, with that line.
- **What only the computer does:** set up a Sandbox; move a started chat to another computer or into or out of Sandbox (*Run on* says to start a new chat); change the main folder of a started chat (the Folders sheet names it as set when the chat starts); switch worktrees after the first message. New chat on the phone can still choose the computer, the main folder and worktrees: see below.
- **Dropped from Advanced** (the desktop panel no longer has them): Work mode, the Orchestrate switch, Project rules and Privacy Shield. A chat keeps whatever they were set to.

### In New chat, before there is a chat ([#5724](https://github.com/nekko-labs/nekko-agent/issues/5724))

New chat's Advanced is the same panel, on both phones (`AdvancedChatSettings` over `NewChatSettings` on iPhone, `AdvancedSettings` over `newChatUi` on Android).

- **What an open chat locks is open here,** as on the desktop: *Run on* is the computer menu, the main folder is picked in the Folders sheet, and *Use worktrees* can be switched. Sandbox still has to be set up on the computer; a starred Sandbox configuration starts there and says so. The other reasons for a row being off are the same rules as in an open chat.
- **The choices stay with the draft.** They are a set of changes over the picked configuration (`NewChatStart`), saved with the draft. Picking another configuration starts again from it. Changing the computer keeps the choices that mean the same on any computer and drops its folders, skills, saved prompts, MCP servers and connectors.
- **They reach the chat before its first message.** The phone creates the chat, reads what it started with, and sends only what differs. Any guarded key in a change needs the signed proof even when its value is the same, so a chat that already matches asks for nothing. Extra folders and guarded choices ask for Face ID or the screen lock when the chat is started; the proof is made then, for that chat, and never stored. If a setting can't be applied, the first message is not sent and the draft keeps everything.
- **A chat waiting for its computer** carries them too, extra folders included. If one needs the proof, the chat is not created until the phone is open and unlocked to give it. Refusing holds that chat only, with the reason and *Send now* to be asked again. *Edit* puts it back in New chat with every choice.
- **Simple** names what only Advanced shows (*Also set: no worktree, 1 skill*), and the configuration chip reads as edited.

**Known limits:** a phone can't read the computer's own defaults for a new chat, so with no saved configuration *Use worktrees* shows on until it is switched. If the proof is refused after the chat was created, an empty chat is left on the computer.

**Not yet:** Plugin-provided MCP servers are not in the phone's MCP list, since `settings.mcpServers` holds only the ones added in Settings. A chat on this iPhone keeps only where it runs.

Tests: `phone-access.test.ts` and `every_run_setting_is_checked_and_loosening_one_needs_a_proof` (the gate), `ChatConfigurationRulesTests` (NekkoProtocol), `ComposerConfigurationsEvidenceTests.testAdvancedShowsEveryDesktopOption` (iPhone, light and dark), `ChatConfigurationRulesTest` (Android protocol) and `ChatModesTest.orchestrateRunSetting` (Android, the manual evidence workflow). For New chat: `NewChatStartTests`, `NewChatSettingsTests`, `testNewChatAdvancedShowsEveryDesktopOption` and `testNewChatAdvancedHasEveryRowWhileOffline` (iPhone, run on a simulator); `NewChatStartTest`, `NewChatSettingsTest` and `OutboxJourneyTest.advancedSettingsStayWithTheDraftAndReachTheStartedChat` (Android, run on an emulator). Not verified: a physical phone.

## Returning to the phone app ([#4230](https://github.com/nekko-labs/nekko-agent/issues/4230))

After ten minutes or more in the background, opening either phone app normally opens New chat without sending anything or discarding the previous chat or draft. This also applies if the OS stopped the app while it was away. A shorter absence leaves normal navigation alone; following a chat link, notification, or share opens its requested destination instead. Folding, unfolding, or rotating the phone is not time away.

The native routing is implemented. Android's return policy has JVM test coverage; iOS and on-device lifecycle verification are pending.

## Paste and connection notices ([#4230](https://github.com/nekko-labs/nekko-agent/issues/4230))

On iOS, a copied URL pastes as text even when it includes a preview image; an image alone remains an attachment. On both phones, New chat shows connection help above the composer. A missing Cloud shortcut is not a pairing error: connection status comes from the selected computer, not Cloud fleet membership.

## Composer controls and effort

On both phones, New chat and paired-computer chats group Add, model and effort, voice and Send on the first controls row. A thin divider separates folder and mode below; context and destination appear where applicable. Image and phone-only chats need not show unavailable tools. Since 2026-12-17 the iPhone's chat screen uses the two-row box instead: + · message · one round button, then the mode, the model and the context ring as text on a second line, with the folder under the chat's title ([phone-composer-mode-line.md](phone-composer-mode-line.md)). New chat keeps its picker rows; on iPhone it and phone-only chat share [the mic's draft dictation and turn background](phone-composer-mode-line.md) with paired chats, without paired-chat voice commands.

The model list scrolls independently of its pinned effort slider. Its stops depend on the selected model. Increasing effort strengthens the filled portion and adds speed lines; Reduce Motion keeps the lines still. Android composer and model selection have emulator coverage. Native iOS and folded, unfolded and tabletop visual evidence remain pending.

## Bar items read as buttons ([#4645](https://github.com/nekko-labs/nekko-agent/issues/4645))

In the phone composer, the model name, the folder name and Asks first are chips, not plain labels, in New chat and in a chat on both phones. Each is a 32pt pill with a down caret, a tonal fill (`surface2` at 60%) and one soft contact shadow, with no outline and no top highlight. While its menu or sheet is open the chip shows an accent ring on an accent wash. Acceptance: the three controls read as buttons in Light and in Dusk (dark) without looking raised or outlined, keep a 44pt (iOS) or 48dp (Android) touch target, and take their values from theme tokens (rule in the design system, *Composer chips*). The design is option 13 of `nekko-designs/phone-composer-affordance-design-v3.html`.

Implemented on both phones (first as v2's option 7, a stronger lift with two shadows and a top highlight; softened to option 13 on 2026-12-17 after Philip found it too strong). The same change made New chat's other pickers chips too: Runs on (the computer), and on iOS the image model and the Nekko Cloud machine (no caret: it switches at once). The pull request role filters on both phones use the chip as well, the chosen one in its open state, instead of an outlined pill and a solid plum fill. Not chips: the standalone effort dial and the context ring. The iPhone chat screen's mode line (2026-12-17) replaced its chips with quiet text ([phone-composer-mode-line.md](phone-composer-mode-line.md)); New chat's chips stay. Device evidence is in the pull request.
