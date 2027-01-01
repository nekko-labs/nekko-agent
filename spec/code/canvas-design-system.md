---
title: "Canvas design system (proposed)"
area: code
---

# Canvas design system (proposed)

**Status:** proposed 2026-12-07, not built. Tracked in #4344.

Requested 2026-12-07: "we're using html files and not necessarily a canvas based, interactive design system."

## Why

Today a design is one self-contained HTML file in the project's `nekko-designs/` folder.

- The [Design tab](designing-draw-it-or-describe-it-design-tab.md) shows each file as one card: a scaled preview that can't be clicked.
- [Library](../desktop/library-and-first-visit-guide.md#designs-open-on-a-canvas-with-their-versions) opens one design at a time on a canvas, where it can be moved, zoomed and clicked, with its versions.

So a design with several screens has to fake a canvas inside a single page. The agent writes the frame layout itself, copies the app's colours and the Nekko art by hand, and writes its own prototype engine. The onboarding designs (`onboarding-nekko-guide-design.html` and `-v2`) are an example: about 900 lines, most of them layout, copied tokens and a click-through engine rather than the design itself. Every design redoes this work and slowly drifts from the real app. And because the canvas sees a single page, it can't tell the frames apart: notes, links and order can't attach to one screen.

**Goal:** a design is a board of frames on a real canvas, built from the app's own components, that you can click through as a prototype without leaving the canvas.

## What people get

1. **A board.** Each design is its own canvas holding:
   - **frames**: screens at a device size (app window, 1440 desktop, 390×844 phone, tablet);
   - **sections** that group frames, such as "Current", "A" and "B";
   - **arrows** between frames, and **sticky notes**.

   Moving and zooming work as Library's design canvas does today.
2. **Live frames.** Every frame is real HTML at its device size, and you can click and type in it right on the canvas. A select mode moves, resizes and comments on frames instead.
3. **Prototype links.** An element links to another frame (`data-goto="frame-id"`) with a transition: instant, dissolve, slide, or shared element (elements with the same `data-flip` key glide from one frame to the next). **Play** runs the flow at real size from any frame while the canvas outlines the frame being shown. Back, Restart and values typed along the way (a name, a pick) carry through the flow.
4. **The app's design system as a kit.**
   - **Tokens:** every theme preset's colours, type scale, radii and motion curves, as CSS variables.
   - **Components:** Nekko in every pose, buttons, inputs, the composer, the rail, provider marks and cards, as web components (`<nk-nekko face="laugh" paws>`, `<nk-composer>`, `<nk-button>`).
   - **Generated from the renderer's source on each build** into `nekko-designs/_kit/`, so designs follow when the app's look changes.
   - **A Kit page** on the canvas shows every component and token.
5. **Files agents can work on.**
   - **Format:** a board is a folder, `nekko-designs/<name>/`, holding `board.json` (frames, positions, sections, links, notes) and one HTML file per frame. It diffs and reviews like code. Versions keep the existing rule (`<name>-v2/`, highest number is current).
   - **Agent tools:** add a frame, place it, link two frames, screenshot a frame, read and resolve notes.
6. **Existing designs keep working.**
   - A single HTML design opens as a one-frame board.
   - A single HTML file that marks elements with `data-frame="section/id"` opens with each marked element as its own frame. `onboarding-nekko-guide-design-v2.html` already marks its storyboard frames this way.
7. **Notes pin to a point on a frame** and feed the chat, as Design tab notes do today.
8. **Where it lives.** The Design tab becomes the list of boards plus the canvas, and Library's design canvas opens boards too. It works on desktop and in the Local Web UI, where the pen-first sketch flow stays. "Describe it" and "Draw it" produce boards with frames instead of single files.

## Success looks like

- A design with several screens, like onboarding, is made without the agent writing layout, tokens or a prototype engine: it writes frames from the kit plus a `board.json`.
- A theme change in the app shows in every design that uses the kit the next time it opens.
- A flow can be clicked through on the canvas, and any frame opens at real size.

## Out of scope for the first version

Vector drawing and freeform shape editing, real-time multiplayer editing, Figma import or export, and a motion timeline editor.

## Open questions

- **Board format:** a folder with `board.json` plus frame files (proposed), or single HTML files with `data-frame` markup only. The proposal keeps `data-frame` as the bridge either way.
- **Kit delivery:** web components built from the React components, or a kit kept by hand. Building from React keeps one source of truth but needs a render-to-custom-element step.
- **The Design tab's card grid:** keep it as the list of boards, or replace it with a canvas of boards.
- **Sharing:** whether boards sync through Nekko Cloud's library, and in what order relative to the first version.

## Builds on

- [Designing: draw it or describe it (Design tab)](designing-draw-it-or-describe-it-design-tab.md)
- [Library: designs open on a canvas, with their versions](../desktop/library-and-first-visit-guide.md#designs-open-on-a-canvas-with-their-versions)
- [HTML previews run with their folder](../desktop/html-previews-run-with-their-folder.md)
