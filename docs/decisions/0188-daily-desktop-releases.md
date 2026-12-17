---
status: accepted
date: 2026-12-17
---

# 0188. Daily desktop releases

Supersedes [0178](0178-a-nightly-channel-and-a-weekly-stable-channel.md). [Channels](../../spec/product/version-numbers.md), [What's new](../../spec/brand/whats-new-page.md).

Weekly promotion kept default installations several builds behind. Promote daily, keeping the 24-hour wait and reusing the successful nightly matrix. Changing the default channel instead would miss existing installs and remove the early testing window. npm and Docker stay weekly, independent of whether Monday has a new desktop build.

Use the public releases as the website's source of recent notes and installers. A short first-party cache avoids waiting for an unrelated site build or committing a nightly notes change that would itself trigger a new release. The edited highlights remain available offline in the app. A GitHub outage can temporarily hide recent builds, never the curated history and direct GitHub links.
