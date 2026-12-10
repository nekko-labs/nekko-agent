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

On both phones, New chat and paired-computer chats group Add, model and effort, voice and Send on the first controls row. A thin divider separates folder and mode below; context and destination appear where applicable. Image and phone-only chats need not show unavailable tools.

The model list scrolls independently of its pinned effort slider. Its stops depend on the selected model. Increasing effort strengthens the filled portion and adds speed lines; Reduce Motion keeps the lines still. Android composer and model selection have emulator coverage. Native iOS and folded, unfolded and tabletop visual evidence remain pending.

## Bar items read as buttons ([#4645](https://github.com/nekko-labs/nekko-agent/issues/4645))

In the phone composer, the model name, the folder name and Asks first are lifted chips, not plain labels, in New chat and in a chat on both phones. Each is a 32pt pill with no outline and no fill, raised off the panel by a contact shadow, a soft ambient shadow and a faint top highlight, with a down caret. While its menu or sheet is open the chip shows an accent ring on an accent wash. Acceptance: the three controls are visibly raised in Light and in Dusk (dark), keep a 44pt (iOS) or 48dp (Android) touch target, and take their values from theme tokens (rule in the design system). The design is option 7 of `nekko-designs/phone-composer-affordance-design-v2.html`.

Implemented on both phones. Not lifted yet: the computer picker beside them ("Runs on"), the standalone effort dial and the context ring; on iOS the folder menu has no open state because it is a system menu. Device evidence is in the pull request.
