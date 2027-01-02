# Versions and releases

Every build is `MAJOR.MINOR.BUILD` ([spec](../../spec/product/version-numbers.md), [decision 0055](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0055-versions-are-major-minor-and-a-per-platform-nightly-build.md)), fixed width `x.xx.xxxx` from the 0.10 line on ([decision 0080](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0080-versions-are-fixed-width-from-the-0.10-line.md)): MINOR 10-99, BUILD 1000-9999, the release at `.1000`. MAJOR.MINOR come from the newest release tag; BUILD is counted per platform by the nightlies. Do not bump a `package.json`, `Cargo.toml`, `project.yml` or `build.gradle.kts` version in a PR unless Philip asks: nothing reads them for a release, they are only what local and PR builds report (all 0.10.1004 since 2026-11-19, the then-latest release).

## Start a new MAJOR.MINOR (a release)

Only on Philip's say-so. First the line's What's new entry, since the app bundles it: run the draft workflow, then open a pull request that adds the entry from its run summary, write the intro and pick the highlights from the candidates listed there. Tag once it has merged.

```sh
gh workflow run whats-new-draft.yml -f line=0.10
```

`node scripts/draft-whats-new.mjs --line 0.10 --write` does the same locally (with `GH_TOKEN` set) and adds the entry to `docs/hub/whats-new.json`. The site build fails until the intro and highlights are written. Give up to three headliners a `scene`: people on older versions see it acted out when Nekko asks them to update ([fields](../../spec/desktop/update-prompts.md#where-the-content-comes-from)).

Then tag an up-to-date `main`:

```sh
git fetch origin
git tag -a v0.10.1000 -m v0.10.1000 origin/main
git push origin v0.10.1000
```

That push starts `release.yml` (installers, the update feed, the GitHub release, the npm packages, all at 0.10.1000) and `docker.yml`. Creating a GitHub release with a new `v0.10.1000` tag from the web page does the same. A line is released at `.1000`; `release.yml` refuses `v0.10.0`, `v1.0.0` or a MINOR over 99. The line after 0.99 is `v1.10.1000`.

The short form `v0.10` also works: `version-release.yml` adds `v0.10.1000` on the same commit and dispatches both workflows there (its own tag push, made with GITHUB_TOKEN, would start nothing). Prefer the full form; a GitHub release made on `v0.10` stays an empty release beside the real `v0.10.1000`.

From the next night on, every platform counts from 1001: desktop 0.10.1001, iOS 0.10.1001 (build 101001), Android 0.10.1001 (versionCode 101001).

## Highlight a performance upgrade

For a measured improvement, put the user-visible result in the PR title and a **Performance upgrades** table in its description. Include before and after values, the workload and platform, a link to the benchmark and any trade-offs. Label the PR `release:performance`. GitHub uses the title and label, not the description, to list it under **Performance upgrades** in [generated notes](../../.github/release.yml). Nightly and stable each include only the PRs in their own release range. This does not edit a published release or the app's separate What's new sheet.

## The nightly and stable channels

[Decision 0188](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0188-daily-desktop-releases.md). Both channels advance automatically:

- `nightly-release.yml` (04:47 JST) takes the newest commit on `main` that passed the full nightly CI run, tags it `v<version>` if it is not released yet, and dispatches `release.yml -f channel=nightly`, which publishes a signed **prerelease**. Installs on the Nightly channel update to it.
- `promote-stable.yml` (daily 10:00 JST) makes the newest complete nightly at least 24 hours old the latest release, without rebuilding. Stable, the default, updates to it. Monday's run also dispatches the npm-only Release and Docker workflows at the current stable tag, even if nothing was promoted. Manual promotion is desktop only.
- `docker.yml` builds both images for Intel/AMD and Arm and publishes only from a release tag, which also moves `latest`. Run it on a branch to test a Dockerfile change: it builds everything and publishes nothing.
- Inspect https://nekkoagent.com/release.json after publication (five-minute CDN cache). Downloads use its stable version. [/whatsnew](https://nekkoagent.com/whatsnew) lists up to seven recent builds with notes and links from GitHub, separate from the hand-written line highlights.

Promote a particular nightly now (a fix that should not wait a day):

```sh
gh workflow run promote-stable.yml -f tag=v0.11.1012
```

Re-run a night by hand with `gh workflow run nightly-release.yml`. It does nothing if the newest tested commit is already released. A nightly whose build failed stays a draft release, and both channels ignore it. Delete the draft (never the tag) if it gets in the way.

## Nothing ships untested

- `release.yml` starts with **Every test passed on this commit**: the full CI run (every OS) must have passed on the tag's commit. A tag pushed by hand gets that run first, usually about 30 minutes, more when macOS runners queue. The npm packages wait for the same run. So does `docker.yml`. `promote-stable.yml` never promotes a nightly from before these checks.
- On Windows it then opens the setup card, lets it install, clicks Open with the mouse, and checks that the app shows a window and its engine runs. Until that passes, the release stays a draft.
- A red night ships nothing new. Fix `main`, run `gh workflow run ci.yml --ref main`, then `gh workflow run nightly-release.yml` once it is green. If a test failed by chance, re-running its failed jobs is enough.

- `release.yml` refuses a tag whose release is already public with files: release a new version instead. A release made on the web page goes back to a draft until it is built and checked.

There is no switch to skip this.

## Release a desktop nightly by hand

An older nightly that predates the channels (no `v` tag yet) can still be released by tagging its commit with its own version. Find both from the counter tag:

```sh
git fetch origin --tags
git tag -l 'nightly/desktop/v0.10.*' --sort=-v:refname | head
git tag -a v0.10.1004 -m v0.10.1004 nightly/desktop/v0.10.1004^{commit}
git push origin v0.10.1004
```

A hand-pushed full tag releases straight to stable once its tests pass. The next desktop nightly counts on above it (0.10.1005).

## Check what the next nightly will be

```sh
node scripts/nightly-version.mjs --platform desktop   # or ios, android; a dry run, pushes nothing
```

It reads the local tags, so fetch them first. `--reserve` is what the nightly workflows run; never run it by hand, it pushes a counter tag.

## The counters

- `nightly/desktop/v…`, `nightly/ios/v…`, `nightly/android/v…`: one annotated tag per build, on the commit built. Never delete or move one; the next number is the highest in the line plus one, so a deleted tag lets its number be handed out again (fatal for iOS, which refuses a repeated build number).
- A gap (a reserved number whose build failed) is normal.
- The script refuses BUILD above 9999 or MINOR above 99: tag the next line (`v1.10` after 0.99).

## Where each platform stamps it

| Workflow | Stamps |
| --- | --- |
| `installers.yml` (nightly) | root, `apps/desktop` and `apps/local-web-ui` versions before building; artifact `desktop-<version>-<os>` |
| `release.yml` (tag) | the same three from the tag name; the CLI and Local Web UI npm packages as before |
| `ios-testflight.yml` | `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` (the store code) on the archive. See [ios-release.md](ios-release.md) |
| `android-native.yml` (nightly) | `-PnekkoVersionName` and `-PnekkoVersionCode` |

## Local desktop development versions

`npm run dev` and `npm run local` report unpackaged source as the latest release reachable from the checkout, a plain `x.xx.xxxx` with no development suffix. They do not stamp or rewrite package manifests. About, Settings and the launcher share this version. Fetch release tags when a clone is stale: `git fetch origin 'refs/tags/v*:refs/tags/v*'`. A source archive, missing Git or a clone without release tags uses the manifest version. Installed builds still show their exact stamped release/nightly version. Restart a running development app after pulling this change or creating a release tag; an existing main process keeps its launch-time identity.

## Recover an existing desktop tag without moving it

The Release workflow downloads the official Electron ZIP and SHASUMS through
GitHub's release-assets API, not the browser download URLs (which returned 504
across all platforms on 2026-11-08). It requires the published version, exact
platform asset, archive size and SHA256 from SHASUMS; when GitHub supplies asset
SHA256 digests those must match too. No third-party mirror or checksum bypass.
Only the verified ZIP is passed to electron-builder's `electronDist` option;
Developer ID/notarization, entitlement and publisher checks remain unchanged.

If a tag's older workflow cannot package, dispatch the **current** workflow with
an existing full tag explicitly, rather than rewriting that tag:

```sh
gh workflow run release.yml --ref main -f release_tag=v0.13.1005
```

The tag must not be public yet, and must pass the same checks as any release. A tag from before the setup card (2026-12-01), or one whose Open button does not work, cannot be published again: release a new version.

This recovery mode checks out `refs/tags/v0.13.1005` as application source, records
its commit in the log, stamps 0.13.1005, and uses only the download helpers from the
workflow revision. It publishes desktop installers/feeds only; daemon npm, Local
Web UI npm and CLI npm jobs are skipped to avoid mixing main's packages with the
tag. The original tag-local workflow still handles npm. Workflow head SHA is the
tooling revision, **not** the application revision: verify the recorded checkout
against the annotated tag and verify the downloaded installers after publication.
Do not run competing release attempts or publish a partial desktop matrix.

Implemented recovery path is locally unit-tested and workflow-linted; end-to-end
cross-platform recovery publication remains unverified until the first run passes.

Packaging tools are fetched through the official electron-builder-binaries API
and seeded into a fresh runner-local archive cache, with upstream 26.17.0
SHA256 pins checked before builder performs its normal extraction. This covers
icons/7zip plus native AppImage/FPM, DMG and Windows/NSIS tools. The helper
fails for unsupported platforms or changed builder versions/pins: review its
inventory against the new locked builder sources before updating it. A cache
hit alone does not prove artifact integrity or release publication.
