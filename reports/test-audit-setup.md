# #4468: When does sharing test setup pay off?

**Keep the existing web artifact for `perf`; do not make `itests` or capture wait for it.** The small web rebuild is not on the gate's critical path in the sample. The best candidate for a separate trial is the Linux debug daemon in Native Android, not a general-purpose `prepare` job. No workflow, runner setting or product code changed in this investigation.

## Web build: actual transfer versus parallel rebuild

From the [original audit](https://github.com/nekko-labs/nekko-agent/issues/4464) and [follow-up](https://github.com/nekko-labs/nekko-agent/issues/4468). Used Hypergate-scoped `gh` to read successful Actions jobs, not to dispatch builds. Sample: four recent successful PRs, a worker-budget PR, and one successful nightly with both capture platforms. All six uploaded and consumed `web-dist`. This measures this topology, not how often it runs. Reproduce with `gh api "repos/nekko-labs/nekko-agent/actions/runs/<id>/jobs?per_page=100"` through Hypergate. Step durations are `completed_at - started_at`, at one-second resolution.

Seconds below. **Late by** = max(0, producer upload finish minus start of `itests`' own web build). **Modeled delta** = late by + same-run `perf` lookup + download/extract - actual `itests` rebuild. Positive means reuse would take longer. This assumes an existing upload, similar Linux transfer and unchanged scheduling. It omits extra polling intervals and retry/fallback costs.

| CI run | Producer web / upload | `perf` lookup / download | `itests` web | Late by | Modeled delta |
|---|---:|---:|---:|---:|---:|
| [Library app](https://github.com/nekko-labs/nekko-agent/actions/runs/48023265136) | 6 / 3 | 1 / 2 | 4 | 7 | +6 |
| [Library lookup](https://github.com/nekko-labs/nekko-agent/actions/runs/48023245929) | 4 / 3 | 2 / 2 | 4 | 0 | 0 |
| [Canvas](https://github.com/nekko-labs/nekko-agent/actions/runs/48019761472) | 4 / 3 | 1 / 1 | 5 | 9 | +6 |
| [Antigravity](https://github.com/nekko-labs/nekko-agent/actions/runs/48017902358) | 7 / 3 | 0 / 1 | 5 | 8 | +4 |
| [Worker budget](https://github.com/nekko-labs/nekko-agent/actions/runs/48013521140) | 4 / 2 | 1 / 1 | 5 | 0 | -3 |
| [Nightly](https://github.com/nekko-labs/nekko-agent/actions/runs/47685020173) | 4 / 2 | 1 / 1 | 5 | 2 | -1 |

At the current step location: **12 more runner-seconds in total** (0.20 runner-minutes across six runs), no modeled gate improvement. `itests` finished 334–872 s before the last worker. Waiting for the *whole* `build` job instead would put its completion 165–253 s after the instant `itests` wanted the artifact, even before download. Conversely, `perf` already spends 212–289 s building the release daemon before looking for the artifact: lookup + download cost only 1–4 s. Keep its local fallback. A late download in `itests` could hide the wait behind Rust, but avoids only a 4–5 s rebuild and requires moving the relay build too if it needs workspace outputs. The nightly macOS and Windows capture jobs each built core in **2 s**; retain local builds and native browser checks.

**Don't share an install tree.** In these runs `npm ci` took 7–14 s in `build`, 10–12 s in `itests`. The web artifact contains distribution files, not dependencies; both jobs still execute Node programs. A lockfile download cache is not a tested replacement for workspace links, platform-specific dependencies, or install scripts. No `node_modules` transfer savings are assumed.

## Daemon: which binary, and when?

In [CI](../.github/workflows/ci.yml), Linux `build` compiled debug nekkod in **42–67 s**; `itests` compiled `--examples --bins` in **52–62 s**. `build`'s binary alone cannot satisfy the [image turn](../scripts/itest-turn-variants.mjs), which executes `target/debug/examples/fake_sd_server`. In the other direction, if `itests` supplied `build` with debug nekkod at its current Cargo step, even instant transfer would already finish later in four of six runs. In the remaining two there was only 5 s and 17 s of transfer headroom. Release `perf` and native Rust matrices have different profile or OS requirements. Keep the [packed-CLI smoke](../scripts/smoke-cli-pack.mjs) packing/installing the actual CLI and exercising a real executable, and retain all six loopbacks including relay and Hypergate dependencies.

**Native Android is a better match.** Both jobs in [android-native.yml](../.github/workflows/android-native.yml) build the same host-side Linux debug binary (not an Android binary). Latest three successful scheduled runs at sampling time:

| Run | Host/relay setup incl. npm, emulator / build-and-test (s) | Cargo, emulator / build-and-test (s) | Emulator binary ready before build-and-test binary (s) |
|---|---:|---:|---:|
| [Dec 7](https://github.com/nekko-labs/nekko-agent/actions/runs/47891711760) | 10 / 9 | 107 / 96 | 25 |
| [Dec 3](https://github.com/nekko-labs/nekko-agent/actions/runs/47176144507) | 16 / 14 | 138 / 125 | 6 |
| [Dec 2](https://github.com/nekko-labs/nekko-agent/actions/runs/46943033119) | 10 / 13 | 37 / 59 | 48 |

Those last-column numbers are the **entire handoff budget** for emulator → build-and-test to finish its setup earlier; not 59–125 s saved. The consumer is already running while it waits. For example on Dec 3, even a 10 s end-to-end handoff would delay it 4 s. Build-and-test finished last on all three nights.

**Size sanity check, not hosted Linux throughput:** no compilation. Three serial in-memory gzip level-6 round trips of an existing Windows debug `nekkod.exe`, 111,585,792 → 35,391,765 bytes, matching SHA-256 after each decode. Pack 1.756/1.689/1.752 s; unpack 0.183/0.182/0.181 s. Excludes filesystem, network, service and queue time; Linux debug symbols and artifact compression can differ materially. To illustrate sensitivity only, 35.4 MB at an assumed 10 MB/s in each direction costs ~7.1 s on the wire alone, already outside the 6 s budget. The 1–2 s web download is not evidence for a Linux daemon transfer rate.

**Next trial with the Android workflow owner:** have build-and-test upload only the executable early; let emulator build its APK/test APK first, then restore the host executable just before launching the relay. Replaying just that reorder, producer Cargo finished **142 / 206 / 39 s** before the emulator would need it, in table order. With wait hidden, the upper bound before transfer is the emulator Cargo time: **282 runner-seconds (4.70 runner-minutes) across three nights**, not a gate-time saving. Subtract producer packing/upload and consumer lookup/download/extraction; the upload is on the longer job. Keep independent fallback if no matching artifact; bind it to the same run/attempt, commit, platform and profile, restore execute permission, and prove both real-daemon paths still run. Compare actual Linux bytes, transfer, total runner-seconds and time to last required job on matching runs before adopting. No hosted pilot or build was launched here.

## Loading tests: wait for the request, not 50 ms

[ChatPane.loading.test.tsx](../apps/desktop/src/renderer/components/ChatPane.loading.test.tsx) now renders without a sleep. The cache test inspects that first render with no host response. For a cold or missing session, the test waits for `getSession('chat-1')`, resolves the held promise inside React `act`, and checks the DOM. The missing-chat case also proves the skeleton existed before it went away. The old helper could call a no-op resolver if the after-paint request hadn't happened yet.

- Windows, Vitest 5.0.5, one worker: `node node_modules/vitest/vitest.mjs run apps/desktop/src/renderer/components/ChatPane.loading.test.tsx --maxWorkers=1 --reporter=verbose`. Baseline **3/3** (2.43 s); revised **3/3 five times** (1.74, 1.74, 1.63, 1.58, 1.56 s). Startup and warm caches vary; not a throughput benchmark.
- **Controlled slow frame:** temporary Vitest setup replaced `requestAnimationFrame` with a cancellable 150 ms timer, same component and jsdom. Loaded the original test from `git show 592a01548:apps/desktop/src/renderer/components/ChatPane.loading.test.tsx` via an in-memory Vite transform. Original **1/3**: both host-reply cases still showed the skeleton. Revised **3/3**, including the immediate cache case. No delay or test hook was added to production.

## Source-reading test sample

A file read is not by itself a reason to delete a test. Inspected and ran four deliberately contrasting files with `vitest run --maxWorkers=1`: **4 files, 47/47 passed**. No sampled assertion was removed.

| File under `apps/desktop/src/renderer` | Keep or replace, and why |
|---|---|
| [components/ChatPane.follow-ups.test.ts](../apps/desktop/src/renderer/components/ChatPane.follow-ups.test.ts) | Replace exact JSX/callback strings with a mounted transcript: eligible vs ineligible chat, click a choice, observe the correct send/delegation. Type a draft and verify no old routing row appears. Keep current pins until disabling the handler or restoring the row fails the replacement. |
| [views/AgentPanelHeader.test.tsx](../apps/desktop/src/renderer/views/AgentPanelHeader.test.tsx) | Keep rendered panel-state coverage. Replace the menu's exact class list and `onContextMenu` source regex with pointer/right-click and keyboard dismissal checks on the real portal; use browser hit testing for stacking. Server-rendered markup alone does not fire the handler. |
| [lazyViews.test.ts](../apps/desktop/src/renderer/lazyViews.test.ts) | Keep the cheap import-boundary guard for now. Visible navigation can still work when a dependency is eagerly bundled. A built entry-chunk dependency graph would catch equivalent imports and transitive regressions without depending on quote style. |
| [whatsNew.test.ts](../apps/desktop/src/renderer/whatsNew.test.ts) | Keep the shared JSON comparison: it checks shipped highlights and icon names against the data the website reads. The Markdown-table regex is a separate, format-sensitive docs contract, not a reason to replace the real-data check with a UI snapshot. |

Scope: targeted local tests and historical Actions data only. No full suite, platform builds, visual checks (no UI change), production workflow edits, commit or PR.
