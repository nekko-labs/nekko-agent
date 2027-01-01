---
title: "Full-pane dot wave and loading skeletons"
area: desktop
---

# Full-pane dot wave and loading skeletons

[Dot wave implemented 2026-11-02; pixel skeletons implemented 2026-11-04, replaced by hairline skeletons 2026-12-04. Verified in the isolated hidden Electron fixture on Windows at 125% scaling. Packaged builds, macOS and Linux unverified.]

## Empty-agent dot wave

User intent: the wave behind a new, empty agent read as slow and broken. It was one 720×360 image centred in the pane, so a tall or narrow agent window showed a cut-off band, and it crept 1px every ~0.6s, which looked stuck. It also landed on fractional device pixels at Windows display scaling, so dots came out uneven.

Supersedes the bounded-texture paragraph of [Quiet empty-agent decoration](../brand/mascot-polish-onboarding.md); everything else there (where the wave appears, first-send removal, the cat) is unchanged.

- The wave covers the whole agent pane at any size, on a 9px dot pitch drawn at whole device pixels so dots stay crisp and evenly sized at fractional display scaling.
- `[Revised 2026-11-04, #1663 and its follow-up]` It flows like water rather than sliding: every dot's brightness is recomputed each frame (15 a second, Travis's original pace) from Travis's original swell, `sin(x/110 - t*1.4 + sin(y/150 + t*0.5) * 1.6)`, with continuous time. The inner term shifts each row's phase, so neighbouring rows crest at different moments and the field undulates instead of moving as one block. Dots stay on the grid; only their brightness changes. Experimental themes run at half speed. This replaces the 2026-11-02 dot-matrix stepping (one whole column about every 190ms), which read as too slow, uneven and monotone down the whole pane. The wave's clock survives a pause, so it resumes where it stopped.
- The dot colour runs `from` to `to` across the pane and stays put while the wave moves through it. Each dot column is painted in its own slice of that gradient, so a frame touches only the dots: no full-canvas pass. This keeps a frame to about a third of the raster work of #1663's per-dot tint, measured in a microbenchmark (see `docs/perf-history.md`).
- It still stops while the app is unfocused or hidden, while the pane is hidden or scrolled out of view, and under reduced motion (where it holds one still frame). The Background animation switch still removes it.

## Loading skeletons

`[Revised 2026-12-04: hairline outlines that type in replace the pixel dissolve.]` User intent: the pixel dissolve read as static noise fighting the text it stood in for. Philip picked option "7 + 8d" from [the options canvas](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/skeleton-loaders-design-v2.html): outlines that type in, each lighting up in the accent as it starts. The earlier page-level cover on rail-view switches is still gone: each view mounts directly, and any panel still waiting for its data shows its own skeleton where that data will go.

- Every loading placeholder is a 1px outline in the shape of what is loading (the bubbles and lines of a chat, rows of a list, lines of a file), in the ink colour at 14%, so it is faint on every theme.
- Each piece types in left to right, flashes the theme accent as it starts, settles back to the hairline, holds, then clears and goes again on a 3.2s cycle. The pieces of one skeleton start 120ms apart in reading order, so a chat types in question, then reply, then the next exchange.
- A picture that is loading (a photo in a reply, a Library tile preview, a design being generated, an image being generated) is an inset outline inside its card that draws top to bottom instead, with the same accent flash.
- Reduced motion, and an inactive app, show the whole outline standing still. It is pure CSS, no canvas: nothing is measured or drawn per frame by script.
- Used for: the view skeletons before settings or a view's code arrive, the chat list, a chat transcript, the file, diff, PR diff, preview and design panes, worktrees in Settings, the runtime-fit bar, the Library's first-visit rows and tiles, remote photos, design-board concepts and image generation.

Acceptance: an empty agent in a 460px-wide pane shows dots top to bottom; dots are crisp at 125% scaling; the wave flows while focused and freezes on blur, hidden pane and reduced motion; a rail-view switch mounts the new view directly with no page cover; a panel that is still loading shows hairline outlines in its place that type in, piece by piece, and stand still under reduced motion or while the app is inactive. No settings, permissions, network access or stored data change.
