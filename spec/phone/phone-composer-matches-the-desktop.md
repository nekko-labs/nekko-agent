---
title: "Phone composer matches the desktop's (2026-11-10)"
area: phone
---

# Phone composer matches the desktop's (2026-11-10, [#2448](https://github.com/nekko-labs/nekko-agent/issues/2448))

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
