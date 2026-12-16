---
status: accepted
date: 2026-12-15
---

# 0185. Plugins are desktop only: phones have no plugin list, switch or plugin themes

## Context

Decision [0179](0179-phones-list-switch-plugins-and-use-their-themes.md) let a paired phone list the computer's plugins, turn them on or off, and draw the colours of the Style themes that are on. The phone part shipped in #4340 and #4341 for Android and iPhone.

Plugins run on the computer, and the phone was only ever a remote for a short list of them. Davide decided on 2026-12-15 that a phone should not show or change anything about plugins.

## Options considered

1. **Keep the phone part of 0179.** Rejected by the decision.
2. **Keep the phone's switch and drop its list, or keep only the themes.** Still shows a plugin surface on the phone, and a switch is the riskiest part of it.
3. **Remove the phone's plugin surface entirely**: the gate's allowance, the views, the plugin themes and their cache, the plugin event and the screens. The desktop and the CLI keep their plugin calls.

## Decision

Option 3 (Davide, 2026-12-15). The phone gate refuses `plugins:list`, `plugins:setEnabled` and `plugins:contributions`, and the computer's `plugins:changed` event is no longer relayed to a phone. A phone draws no plugin theme and no plugin theme colour. A saved plugin theme draws the phone's default, Match this phone on Android and Match my computer on iOS, with no error. A plugin theme id that the computer sends in its appearance is dropped on iOS and not drawn.

The computer still refuses `plugins:setEnabled` from a paired computer (`COMPUTER_ACCESS.refused`). The engine's own check that a remote caller cannot turn on a Full access plugin stays in place.

## Consequences

- A plugin that misbehaves is stopped at the computer. A phone cannot turn it off.
- A skill that a plugin brings still appears in a phone's skill list, now with no source label on Android.
- The phone's plugin strings, screens and wire types are gone. The phone gate tests pin the refusal.
- Spec: [spec/platform/plugins.md](../../spec/platform/plugins.md) and [spec/phone/phone-access-classes-and-relay-replay-protection.md](../../spec/phone/phone-access-classes-and-relay-replay-protection.md). Issue: #5059.
