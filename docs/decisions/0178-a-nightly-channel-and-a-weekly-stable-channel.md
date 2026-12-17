---
status: superseded by 0188
date: 2026-12-11
---

# 0178. A nightly release channel, and a weekly stable channel by default

Spec: [version numbers, release channels](../../spec/product/version-numbers.md#release-channels-2026-12-11). Runbook: [releasing](../runbooks/releasing.md). Amends [0055](0055-versions-are-major-minor-and-a-per-platform-nightly-build.md), option 3.

## Context

Philip noticed releases going out weekly instead of daily, and asked for "a nightly channel for updates and a weekly channel for stable channel by default".

Under 0055 a desktop nightly stayed an unsigned workflow artifact that no install could update to. A release happened only when someone pushed a tag by hand, which had settled at about once a week (0.10.1004 on 2026-11-16, then 1011, 1017, 1024 and 0.11.1000 on 2026-12-08). The updater read only `/releases/latest`.

## Options considered

1. **Where a nightly is published.** (a) Keep it an artifact. Rejected: installs cannot reach it, and it is unsigned, so Gatekeeper and SmartScreen block it. (b) A rolling `nightly` release whose assets are replaced each night. Replacing assets is not atomic, and an update mid-swap reads a feed naming files that are gone. (c) **A signed GitHub prerelease per night, tagged with the night's version** (`v0.11.1008`). Each is immutable, and the release list's prerelease flag already keeps it away from `/releases/latest`.
2. **How the nightly channel finds it.** (a) The Atom feed. It has no prerelease flag and no draft state. (b) **The REST releases list**, taking the highest `vMAJOR.MINOR.PATCH` that is not a draft. It is unauthenticated (60 calls an hour per address), so a failure falls back to the stable release rather than erroring.
3. **What the weekly stable release is.** (a) A fresh build from `main`. That release would ship code no one had run. (b) **The newest nightly that has been out at least a day, flipped to the latest release.** The exact signed bytes nightly installs already ran, with no rebuild and no second signing.
4. **npm and Docker.** These have no channel of their own here, so they follow stable: a nightly publishes neither, and promotion dispatches `release.yml` with `npm_only` and `docker.yml` at the promoted tag.

## Decision

- `nightly-release.yml` runs at 04:47 JST. It skips a night when `main`'s head already carries a release tag. Otherwise it reserves the desktop nightly version (`--reuse-same-commit`, so this matches `installers.yml`'s number for the same commit), tags `v<version>` and dispatches `release.yml` with `channel=nightly`. That run builds, signs and notarizes exactly like a release, signs the feed, and publishes a prerelease with `make_latest=false`. It publishes no npm packages and no Docker image.
- `promote-stable.yml` runs Mondays at 10:00 JST. It picks the highest published nightly prerelease that is at least `min_age_hours` (24) old and newer than the current stable, makes it the latest release with notes covering everything since the previous stable, then dispatches the npm and Docker publishes at its tag. It can also be run by hand, with an optional `tag`.
- The updater's channel is `updates.channel`: `stable` (the default, and anything unrecognized) or `nightly`, under Settings → Updates → Update channel. Stable is unchanged. Nightly takes the highest published version tag from the releases list, prerelease or not, so a stable release that outranks the nightlies is offered too.
- Hand releases still work: a person-pushed `v0.12` or `v0.12.1000` releases stable at once, as before (a new MAJOR.MINOR line still starts this way, with its What's new entry).
- The unsigned `installers.yml` nightly stays as the install/uninstall smoke test.

## Consequences

- About seven signed and notarized builds a week instead of one, so seven times the Azure Artifact Signing signatures and Apple notarization submissions, plus about 40 runner minutes a night on each OS.
- The releases list gains a prerelease every night with changes. A nightly that never gets promoted stays a prerelease. Pruning old nightlies is a possible follow-up.
- Switching from nightly back to stable does not downgrade. The install stays on its nightly until a stable release passes it, usually at the next Monday promotion.
- A failed nightly build leaves a draft release and a tag. Both channels ignore drafts, and the next night counts on past it.
- npm publishing (`publish-web`, and with it `publish-cli`) failed on every release from 0.10.1000 to 0.11.1000. Promotion runs the same jobs and fails the same way until that is fixed. Desktop updates do not depend on it.
- Each stable release now trails `main` by one to eight days, and it has run on the nightly channel for at least a day first.
