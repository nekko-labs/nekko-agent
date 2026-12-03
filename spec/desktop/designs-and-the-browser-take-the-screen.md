---
title: "Designs, artifacts and the browser take the screen, and designs lose line numbers"
area: desktop
---

# Designs, artifacts and the browser take the screen

Issue [#4004](https://github.com/nekko-labs/nekko-agent/issues/4004).

`[implemented; unit-tested; hidden offscreen Electron journey on Windows at 1440x900 in the default dark theme checks the layout, the restore and every frame of each transition; packaged app, macOS, Linux and narrow windows not checked]`

## Intent

User intent (Philip, 2026-12-03): "remove the lines for designs." And: "when opening a design or artifact file, change it to - temporarily shift to single agent view and hide the monitors and agents panel. then when it's closed, restore them back as they we're (make sure the window and panel sizing persisted). have this done in a smooth animation. test the animation for jitteryness. when opening the in-agent browser, have the same experience. for the folder, keep the current experience."

A design or a page is something to look at. The other agents and the two side panels crowd it, and putting the layout back by hand afterwards is a chore.

## Behavior

- **What takes the screen.** A file window whose file Library would list (`artifactKind`: designs, web pages, documents including Markdown, text and PDF, images, diagrams, data and office files), opened beside an agent (a reply's file card or link, a plan's file) or on the board itself (the Agents panel's file list), and the agent's **Browser**. Code files and **Files** (folders) open as before and change nothing.
- **What happens.** The board shows **Single agent** with that agent in front (or the file window itself, when it is on the board), and the Agents and Monitors panels slide away to their edge controls. The panels' collapse and the window's move are one motion, 220 ms.
- **Closing gives it back.** Closing the file or the browser restores the board exactly: Multi-agent or Single agent, each panel open or closed, the agent that was in front, and every size (window splits, the Agents panel width, the Monitors panel width).
- **Temporary, never saved.** The board's saved layout is never changed while a file has the screen; the screen shows an immersed view over it. Quitting with a design open reopens the board as it was saved. The immersion survives switching to another tab and back within a session.
- **A deliberate choice is kept.** Opening a panel (its edge control) or picking a layout (View menu, Cmd/Ctrl+Shift+2) while a file has the screen is the person's choice: that part is released, saved, and stays when the file closes. Bringing another agent to the front (Ctrl+Tab, a number shortcut) ends the immersion and restores the rest.
- **Already open is not opening.** A design or browser that was already open when the board appears does not take the screen; only one that opens does. The newest opened wins; closing an older one changes nothing.
- **No line numbers on a preview.** The file window shows its line-number gutter (and the comment "+") only beside source text. A design, web page, SVG, Mermaid diagram or Markdown document shown as a preview, or an image, has none. **Source** brings them back.

## Motion

Measured in a hidden offscreen Electron window, every painted frame of each transition (`apps/desktop/scripts/immersive-view-sandbox.cjs`). A box counts as jittering if it moves against its overall direction by more than 1.5 px in a frame, or covers over 60% of its travel in one frame.

- Opening and closing a design and the browser: no reversals, no jumps, the slowest frame 19.9 ms, no frame over 34 ms (one run; earlier runs while tuning peaked at 22.4 ms).
- The panels' own show and hide on a Multi-agent board, which the same fixes touched, went from 18 (hide) and 14 (show) reversals on `main` to none.

What made it smooth:

- The immersion is settled while rendering, so the board goes from as it was to immersed in one frame (an effect let one frame through with the file squeezed into a tiled window, which also raised the narrow-companion notice).
- Windows no longer start a slide when the stage itself changed size. A panel resizing the stage every frame used to start a slide every frame, so windows lagged, overshot by the panel's width and slid back.
- The wall re-renders in the frame its stage changes size, and re-measures before paint when the layout switches.
- A collapsed panel's edge control grows in as the panel leaves and shrinks away as it returns, and both cancel the flex gap while they have no size, so nothing hops by the control's width or a gap.
- A closing panel stays two frames past its 220 ms transition, so it is never removed before it reached no size.

Reduced motion turns the transitions off, as before.

## Boundaries

Renderer only. No new setting, saved field, permission, network request or file access. The Local Web UI shares the behavior. Native phone apps have no board or side panels and are unchanged.
