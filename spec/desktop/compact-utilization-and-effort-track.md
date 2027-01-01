---
title: "Compact Utilization rows and the coloured effort track"
area: desktop
---

# Compact Utilization rows and the coloured effort track

User intent (Philip, 2026-12-18): the Utilization panel takes too much vertical space; show each window on one short line. The model menu's Effort slider is too wide and flat: make it shorter, give every level its own colour, use a better handle with a gap on both sides of the line, and use partial divider lines in the model menu instead of full-width borders. Design: `nekko-designs/utilization-and-effort-slider-design.html` (option B, and the "Every level" frame).

## Utilization: one line per quota window `[implemented; unit-tested; renderer-verified in an isolated fixture]`

- Each quota window is one row: label, a short bar, the percentage, and a short reset (`1h 26m`, `12h 36m`, `6d 6h`). Rows line up in columns within an account.
- "Current session" and "This week" read as **Session** and **Week** on the row. The row's tooltip and the meter's accessible name keep the full window name.
- The long reset sentence with the exact local date moved to the row's tooltip (and stays in the row's screen-reader text). A window at 0% with no reset time says **Idle**; a reset that has passed says **Due**.
- The percentage drops the word "used" visually (screen readers still hear it). Plans shown as remaining (ChatGPT) keep "left" on the row.
- Bar and percentage colours follow the existing usage thresholds (success, warning above 60%, danger from 80%).

## Effort track in the model menu `[implemented; unit-tested; renderer-verified in an isolated fixture]`

- A 200px stepped track replaces the full-width native slider. The native range input stays on top, transparent, so keyboard, pointer, screen readers and the existing sandboxes still drive it.
- Each level takes a colour from a cool-to-hot ramp (sky, indigo, violet, pink, amber), spread over however many levels the provider reports. The fill runs from the lowest level's colour to the current one, and the level name takes a tint of it. The top two levels (when there are four or more) glow under the fill.
- The handle is a thin 4px pill, taller on hover and focus, with a 4px gap in the line on both sides. Small dots mark the remaining stops on the empty side.
- The composer's effort popover keeps its own slider; this change is the model menu row only.

## Partial dividers in the model menu `[implemented; renderer-verified in an isolated fixture]`

The divider above the Effort row and the lines between model columns (side by side or stacked) stop 12px short of the menu's edges instead of running border to border.

## Dragging the effort track keeps up with the pointer (#5227) `[implemented 2026-12-18; unit-tested; not yet checked in the packaged app]`

Philip: "changing the new model's effort slider is very slow and laggy." Each step of a drag used to write the chat's effort, wait for it, then write and reload the app-wide setting before the slider moved, and every step queued its own pair of round trips, so the handle trailed the pointer and replayed each step after it. Now the track (and the composer's effort popover, which shares the hook) shows the picked level at once, one write runs at a time, and a pick made while one is running replaces the one waiting: a drag across five levels writes the first and the last, and the app-wide effort is written once, for the last. A failed write puts the slider back on the saved level and shows the error. The context-change notice fires once per drag instead of once per step.
