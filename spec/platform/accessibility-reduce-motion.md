---
title: "Accessibility: Reduce motion (2026-12-11)"
area: platform
---

# Accessibility: Reduce motion

Issue: [#4675](https://github.com/nekko-labs/nekko-agent/issues/4675). Android: [#4680](https://github.com/nekko-labs/nekko-agent/issues/4680). Design: [research-sources-and-streaming-gradient-design-v4.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/research-sources-and-streaming-gradient-design-v4.html) (frames 7 to 10).

## Intent

Some people find motion on screen distracting or physically uncomfortable. Every animation in Nekko already respects the operating system's reduced-motion preference, but someone may want a calm Nekko without changing the whole OS. Settings gets an **Accessibility** section with one control, **Reduce motion**:

- **Match system** (the default, and what an unset setting means): follow the OS preference, exactly as before.
- **Always**: keep Nekko still even when the OS does not ask.

There is deliberately no "Never". An app setting must not undo an OS request for less motion, so the choice can only add reduction.

## Where it lives

- **Desktop:** Settings > Look and layout > **Motion and fun**, its first row (its own Accessibility section until 2026-12-25). The Customize page's "Text size and accessibility" link lands on it (before this the link pointed at an anchor that did not exist). Settings search finds it by "reduce motion", "accessibility", "animation" and similar words.
- **iPhone:** Settings > Appearance > **Accessibility** (the row shows the current choice), a page with Match iPhone and Always and a footer saying what it affects.

## What it covers

Reduced means: the OS asks, or the setting is Always. Under it:

- Every CSS animation and transition on the desktop collapses the way the OS rule already did (animations end on their first frame, transitions are instant, smooth scrolling is off).
- Every place that checked the OS preference in code (panel exits, the pixel-dot background, the agent card glide, the wall, the plan sheet, the splash, icons that play on hover, and the rest) now asks one shared helper instead, and hears a change to the setting live.
- On the iPhone every view that read the system's Reduce Motion reads one app value instead, so the setting reaches the same places.
- The [streaming reply text](../chat/streaming-reply-text.md) word fade is off.

Settings that already decide for themselves keep doing so: **Agent activity animation** still decides on its own, as its description says.

## Acceptance

- Unset and Match system behave exactly like before this change.
- Always reduces motion with the OS preference off, on desktop and iPhone, and switching it takes effect without a restart.
- With the OS preference on, neither choice brings motion back.
- The setting is per device: the desktop's choice lives in its settings file, the iPhone's on the phone. It is not synced.

## Status

`[implemented 2026-12-11; desktop unit-tested (helper, CSS rule, section, search); iPhone app compiled; not yet checked on a device]`
