---
title: "Live link previews in chat"
area: chat
---

# Live link previews in chat

**Implemented in the shared desktop and Local Web UI chat renderer (#3733).** Ordinary HTTP(S) links appear by default as compact cards within the sentence. The card shows the reply’s link label and, where there is room, the destination host (or the written URL for a bare link), wraps with the prose, and truncates long text without widening the message. Clicking the label still opens the link; the globe button toggles the existing live page inline. The existing right-click link actions remain available. Document links, native phone chat, local files, `mailto:`, and unsafe schemes do not gain cards.

The default card makes no requests for titles, images, or other remote content. A live frame is created only when the person selects the globe and removed when they close it. It accepts only absolute HTTP(S) URLs already approved by the Markdown link guard, is sandboxed without same-origin access, and sends no referrer. Sites may refuse embedding; **Open in browser pane** still works as the fallback. The website controls the live preview and can track visitors after they opt in. Packaged-app and live third-party site rendering are unverified.

**GitHub pull request links** `[implemented 2026-11-04; renderer tests pass, packaged-app check pending]` render as a compact chip instead of an underlined link with a Preview button: GitHub's open, draft, merged or closed glyph, then the link's own label (or `repo#123` for a bare URL), glyph and label both in the state colour as on the agent card's PR chip (label colour added 2026-11-14, [#2773](https://github.com/nekko-labs/nekko-agent/issues/2773); issue chips do the same). The state comes from the host's by-URL PR read (`pr:info`: gh first, the GitHub API with the connector token as fallback, cached for a minute and shared by every chip naming that PR); until it arrives, or if it cannot be read, the glyph is neutral and the label stays in ink. Clicking opens the PR in the external browser, and right-click offers the usual link actions. Every chat link, local file links included, shows the pointer cursor on hover. Planned: none; unverified: sites that forbid embedding, and interaction in a packaged desktop build.

**A dev server that has stopped** `[implemented 2026-12-07, Floop #4740; unit-tested, captured in the hidden fixture; packaged-app check pending]`. An agent's dev server stops with its chat (Stop, archive, close, delete, quit or update), but the `http://localhost:5173/...` link stays in the transcript. The desktop and Local Web UI card therefore checks that something answers there: a TCP connect to the loopback address, made by the host (never the renderer), on mount and each time the window comes back; nothing is sent, and any address that is not loopback http(s) is refused without a connection. While it answers, or while it is being checked, the card is the same link as before.

When nothing answers, in this order:

1. If the chat touched an `.html` file the link's path names (`/nekko-designs/checkout.html`, a folder's `index.html`), the card becomes the HTML page card and the app's own preview server renders that file. The design always ends in a rendered design.
2. Otherwise the card says **The preview server stopped** with **Check again** and **Ask Nekko to start it again**. The latter sends the chat a message naming the address and asking for the same command in the same folder, so the restart goes through the chat's ordinary tool approvals, exactly as the first start did. The app never re-runs a recorded command itself.
3. While waiting, the card shows **Starting the preview server...** with a progress bar and three steps (asked Nekko, Nekko is starting it, waiting for it to answer), each marked done only when it happened (the chat is running a turn; the address answers). It probes every second and a half, becomes the live link the moment the address answers, and after three minutes says **The server did not come back** with the same two actions.

The design board's page cards (`page.url`) get the stopped state with **Check again** (no chat there to ask). Planned: restarting a recorded `start_process` command directly, which needs a consent decision (see the PR); phones keep the existing "unreachable" answer from `preview:fetch`.
