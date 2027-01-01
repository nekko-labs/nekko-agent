---
title: "Reply sources: the pages a reply read, under it (2026-12-11)"
area: chat
---

# Reply sources

Issue: [#4677](https://github.com/nekko-labs/nekko-agent/issues/4677). Android: [#4680](https://github.com/nekko-labs/nekko-agent/issues/4680). Design: [research-sources-and-streaming-gradient-design-v4.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/research-sources-and-streaming-gradient-design-v4.html) (frames A and 2).

## Intent

When Nekko answers by searching or reading the web, you should see where the answer came from, the way a footnote list works, without digging through the tool rows.

## How it behaves

- Under the reply of any turn that searched the web or fetched a page, a **Sources** row lists each page once, in the order the turn found it, as a pill: the site's initial, its number and its host (without `www.`). A page's title, when the search gave one, shows on hover (desktop) and is read out by VoiceOver (iPhone).
- Pages come from `fetch_url` / `web_fetch` calls (their URL) and from `web_search` results (Claude Code's `Links: [...]` list, or links in the result text). A failed search adds nothing. Only `http` and `https` pages count, and a URL's `#fragment` is dropped.
- The row sits under the turn's last reply with text. While the turn runs, the desktop shows the row under the live reply and it fills in as pages arrive; the iPhone shows it under the turn's reply as the transcript updates.
- Six pills show; more fold behind a "+N" pill that shows the rest. Seven show in full (never a lone "+1").
- Tapping or clicking a pill opens the page in the browser.
- The pill shows a letter, not the site's favicon, so drawing the row makes no request to those sites.

## Acceptance

- A research turn shows a numbered Sources row under its reply, one pill per distinct page; a turn with no web reads shows none.
- Saved chats show the same row when reopened.
- The row adds no network requests.
