---
title: "Phone composer matches the desktop's (2026-11-10)"
area: phone
---

# Phone composer matches the desktop's (2026-11-10, [#2448](https://github.com/nekko-labs/nekko-agent/issues/2448))

## The desktop's box on the iPhone (2026-12-22, [#5417](https://github.com/nekko-labs/nekko-agent/issues/5417), [#5485](https://github.com/nekko-labs/nekko-agent/issues/5485))

`[implemented 2026-12-22 on iPhone and 2026-12-24 on Android (#5418); simulator and emulator only]`

**User intent.** Philip (2026-12-22): the phone's message box should match the desktop's on every point (the mic beside Send, the context bar instead of the ring, the Configurations chip), the sheet and the code should say *Configurations* so it is not confused with the *mode* (Chat, Photo, Video, Voice), and the effort slider and model list should match the desktop's model picker. In Simple, a configuration shows only its own icon and full name; Detailed adds the icons of what sets it apart. `[superseded on iPhone 2026-12-24: Philip, "for any mode, hide the icons in the configuration chiplet. Even advanced mode." The chip shows the configuration's icon, name and caret in every view; what sets it apart is only in its VoiceOver value.]` Design: `nekko-designs/phone-composer-configurations-design.html`.

- **Panel:** the message takes the full width. Under it: **+**, the mode chip, then the mic and Send. The mic stays beside Send while you type. Send turns into Stop while the agent works and nothing is typed. Send waits while dictation is still running.
- **Mode chip:** Chat, Photo, Video or Voice with a line on what each does. It replaces the Mode row in the + menu, and changes an open chat's mode in place.
- **Shelf** (the drawer under the panel): the configuration chip, the model chip with its effort as an underline, then context. Since 2026-12-23 the context count (*128k / 200k*) stands over its bar in Simple too ([#5570](https://github.com/nekko-labs/nekko-agent/issues/5570)), the model chip carries a usage bar under the effort, and New chat's computer and folder are in Configurations: see [the next section](#where-it-runs-usage-and-the-model-picker-2026-12-23). A line too long for the screen scrolls and fades at its end.
- **Configurations sheet:** an accent slider at the top left picks Simple or Advanced. Simple is Incognito, Folders, Approvals, Runs on, then a line naming what only Advanced shows that is set; it has no saved configurations, so no Revert, Update or Save. Folders and Runs on are read-only. The sheet opens tall enough for all of Simple. Advanced has the saved configurations as pills, Approvals, then the rest. The switch is the iPhone's one *What shows* setting, so it applies to the whole app, not only the sheet. The model and effort are no longer here: they have their own chip.
- **New chat** picks a configuration before the chat exists: it starts in the starred one, sends the choice with the chat, and keeps it in the draft and in a prompt waiting for the computer. Creating, renaming and deleting configurations stay in an open chat.
- **Model picker** (look replaced 2026-12-23, next section): Recent and Starred first, then Cloud and Local. Each provider shows its current models with *Show more* for the rest (`ModelCuration`, a port of the desktop's `model-curation.ts`). The effort slider is pinned below, with the desktop's colour ramp and the level's name under it. Since 2026-12-24 ([#5615](https://github.com/nekko-labs/nekko-agent/issues/5615)) a small dot marks every level but the current one, on both sides of the handle and on both phones: Philip wanted the lower levels to stay visible so it is clear where to tap or slide to go back down. On the empty side they are faint ink. On the filled side they are dark on iPhone and a small copy of the handle on Android, so they stay clear of its speed lines.
- **An older computer** that sends no saved configurations: the chip in New chat names the Approvals level instead.
- **Android** has the same box, shelf and sheet, with 48 dp targets and Material sheets. An open chat's sheet had its Android form already ([#5486](https://github.com/nekko-labs/nekko-agent/issues/5486)).

Not built: the Fusion column ([#4479](https://github.com/nekko-labs/nekko-agent/issues/4479)) and starring a model from the picker. Not verified: a physical iPhone.

## Where it runs, usage and the model picker (2026-12-23)

`[implemented 2026-12-23 on iPhone and 2026-12-24 on Android; simulator and emulator only]`

**User intent.** Philip (2026-12-23), after using the box above: the computer and folder belong in the Configurations panel, not the composer; the model's effort should not wait for the picker to be opened; the context bar needs its numbers; the model chip should also show how close the account is to its limit, live but cheap; the picker should show the chosen account's limits under the effort, in the app's own look instead of the phone's default; and a swipe down inside the message should scroll it before it minimizes the composer. Designs: `nekko-designs/phone-composer-configurations-design-v2.html` and `nekko-designs/phone-model-picker-design.html`.

- **Computer and folder** ([#5567](https://github.com/nekko-labs/nekko-agent/issues/5567)): New chat's Configurations sheet starts with *Where it runs*, the computer and the folder, in Simple and Advanced. The composer has no line for them. A chat on this iPhone has the computer row only. The sheet opens at a height that fits all of Simple. Voice, Photo and Video chats have no Configurations sheet, so the iPhone's New chat keeps their computer menu.
- **Name and effort at once** ([#5568](https://github.com/nekko-labs/nekko-agent/issues/5568)): the model chip loads its provider's models itself, so its name and effort show without opening the picker. If the list doesn't arrive it asks again every 30 seconds while the chip is on screen.
- **Usage bar** ([#5571](https://github.com/nekko-labs/nekko-agent/issues/5571)): under the chip's stepped effort bar is a thin continuous one, the tightest limit that covers this model (the same choice as the limit line, `LimitLine.tightest`). Green below 75%, amber from 75% (or when the provider warns), red at the limit. No bar when the provider reports no limits. VoiceOver reads *Session limit 42% used*.
- **What it costs:** the computer already polls its providers and sends `limits:updated` when an answer changes. The phone reads the shared cache (`limits:get`) when a chip or picker appears, then again on that event for providers on screen only, at most once every 10 seconds per provider, with a 5 minute fallback. Nothing runs while no chip shows. A failed read keeps the last answer. One store holds the limits, so the chip, the picker and the limit line can't disagree.
- **Model picker** ([#5572](https://github.com/nekko-labs/nekko-agent/issues/5572), [#5573](https://github.com/nekko-labs/nekko-agent/issues/5573)): the app's own page: its paper, a search field (searching a computer's models adds All, Cloud and Local pills), with more than one Claude account a pill for each, then rows grouped by provider with the chosen model on an accent wash. A raised foot holds the effort slider and, under it, the limits of the chosen model's provider: its mark, name and account, then each limit's bar, percent and reset. Choosing a model from another provider or account changes them at once. The foot steps aside while the search keyboard is up. The picker for chats on this iPhone uses the same page; Android's phone-only chats keep their own list.
- **Swipe down in the message** ([#5574](https://github.com/nekko-labs/nekko-agent/issues/5574)): it scrolls the text until the first line shows; the next swipe minimizes the composer. Anywhere else in the composer it minimizes, as before.

**Android differs in one way:** a Photo or Voice form has no computer menu, so the computer is picked before switching to it.

**A picked configuration stays with its chat, on both phones** (Android since 2026-12-24, [#5670](https://github.com/nekko-labs/nekko-agent/issues/5670)). New chat's draft keeps the configuration and any Approvals set over it, and a chat waiting for the computer starts with both. On Android, New chat has the Configurations chip while the computer is offline too, once the phone has read that computer's list; before that it shows the folders as before. If the configuration was deleted on the computer meanwhile, Android's New chat starts in the starred one and says so. A waiting chat keeps the Approvals it was written with either way.

Tests: `ProviderWatchTests` (one read per interval, no reads for a provider not on screen), `NewChatChoicesTests`, `NewChatEntryTests.testSwipeDownInTheMessageScrollsItFirst`. On Android `ComputersRepositoryTest`, `ModelCurationTest`, `ComposerLayoutTest`, `ComposerEvidenceTest` and `ModeLineDeviceTest`. Not verified: a physical iPhone or Android phone, and a real provider's limits moving during a reply.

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
