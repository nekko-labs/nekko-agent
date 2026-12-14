---
status: accepted; desktop flyout superseded by 0182
date: 2026-12-11
---

# 0180. Rail groups slide out as sub-panels, More is Extras, and a chat swipes right in two stages

## Context

[0170](0170-the-desktop-rail-groups-pages-under-code-and-more.md) had the desktop rail's groups open in place, pushing the rows below them down and growing the rail's shape. Philip found that choppy (2026-12-11, #4684), and on the phone wanted the rightward swipe on a chat, which pinned it, to open the side panel instead.

## Decision

- **Code and Extras slide a sub-panel out beside the desktop rail.** The rail itself never changes height. The sub-panel is for choosing, not a place to leave open: it closes on a choice, when the pointer leaves, on Escape and on a press elsewhere, so which groups were open is no longer remembered.
- **More is called Extras** on the desktop, the Local Web UI and both phones. Its stored id stays `more`, so saved orders and hidden items carry over.
- **Models sits above Code.**
- **On phones the groups still open in place**, where there is no room beside them: one expansion of the whole section, its rows indented under the head.
- **Swiping a chat right has two stages, each with its own haptic:** the first opens the side panel, the second, further along, pins the chat. A flick only ever opens the panel.

## Consequences

- Saved rail orders get Models above Code once (`navOrderVersion` 5), unless it already was.
- The second stage needs a longer swipe than the old pin did; Pin stays on touch and hold and as a screen reader action.
