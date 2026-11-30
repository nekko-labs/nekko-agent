---
title: "Live link previews in chat"
area: chat
---

# Live link previews in chat

**Implemented in the shared desktop and Local Web UI chat renderer (#3733).** Ordinary HTTP(S) links appear by default as compact cards within the sentence. The card shows the reply’s link label and, where there is room, the destination host (or the written URL for a bare link), wraps with the prose, and truncates long text without widening the message. Clicking the label still opens the link; the globe button toggles the existing live page inline. The existing right-click link actions remain available. Document links, native phone chat, local files, `mailto:`, and unsafe schemes do not gain cards.

The default card makes no requests for titles, images, or other remote content. A live frame is created only when the person selects the globe and removed when they close it. It accepts only absolute HTTP(S) URLs already approved by the Markdown link guard, is sandboxed without same-origin access, and sends no referrer. Sites may refuse embedding; **Open in browser pane** still works as the fallback. The website controls the live preview and can track visitors after they opt in. Packaged-app and live third-party site rendering are unverified.

**GitHub pull request links** `[implemented 2026-11-04; renderer tests pass, packaged-app check pending]` render as a compact chip instead of an underlined link with a Preview button: GitHub's open, draft, merged or closed glyph, then the link's own label (or `repo#123` for a bare URL), glyph and label both in the state colour as on the agent card's PR chip (label colour added 2026-11-14, [#2773](https://github.com/nekko-labs/nekko-agent/issues/2773); issue chips do the same). The state comes from the host's by-URL PR read (`pr:info`: gh first, the GitHub API with the connector token as fallback, cached for a minute and shared by every chip naming that PR); until it arrives, or if it cannot be read, the glyph is neutral and the label stays in ink. Clicking opens the PR in the external browser, and right-click offers the usual link actions. Every chat link, local file links included, shows the pointer cursor on hover. Planned: none; unverified: sites that forbid embedding, and interaction in a packaged desktop build.
