# Failing checks

What to do when a required check is red, on your PR or on `main`, and how long to keep investigating before reporting a blocker.

## When a check fails on `main` too

The repo's required check is `gate`, which passes when every job its run needed
passed. A run replaced by a newer push or label ends its `gate` as cancelled, not failed:
nothing to diagnose there, and it still blocks the merge. CI runs in two tiers (`scripts/ci-scope.mjs`); there is no merge queue
(decision 0056), so `gate` on the PR also waits for the speed contract and the
itests (decision 0059), and for the Linux daemon job (decision 0199):

| Tier | When | Runs |
| --- | --- | --- |
| PR | every push to a PR | `build`; `perf` when the change touches what the speed contract measures (or with `ci:perf`); the itests whenever it needs `build`; `daemon` on Linux when the change touches what it tests (`crates/`, the Cargo and Rust toolchain files, `packages/shared/`, and the other files the crates read: `DAEMON` in `scripts/ci-scope.mjs`); `daemon` on Windows and macOS, and `capture`, only with a `deploy:windows` / `deploy:macos` label, when the change touches what they test |
| Full | nightly at 03:17 JST (skipped if `main` has not moved), or `gh workflow run ci.yml --ref <branch>` | every job on every OS, macOS included, plus `perf` and the itests |

Every other platform build is nightly too, or on a PR with its label:
`deploy:ios` (Native iOS's must-pass suite; CodeQL's Swift scan is nightly only), `deploy:android` (Native Android),
`deploy:macos` (dev identity, nekkod darwin, decision-model CoreML, the macOS
installer), `deploy:windows` (the Windows installer). Add the label to a PR that
changes that platform's code (`cfg(target_os = ...)`, ConPTY, the dev bundle,
signing, native capture, the phone apps), and `ci:perf` to one whose speed
matters but that changes no path the speed contract is gated on. Labels
are read when a run starts: adding one re-runs CI. A skipped job is not a missing
check. A failed nightly run opens or updates the `ci-scheduled` issue; whoever
lands the next fix to that area clears it.

When one of them is red:

1. Diagnose the failing step. If the failure is in something this PR touches, fix it.
2. Otherwise compare against `main`: the same job on the merge-base commit, or the
   most recent full runs (`gh run list --workflow ci.yml --event schedule`). If
   `main` fails the same way on the same metric, the failure is a baseline problem.
3. A baseline failure is not this PR's fault, but it blocks every PR that runs
   that job, so it is the most urgent thing in the repo. Make sure an issue exists
   (search first, file one if not), then fix it forward or revert the commit that
   caused it, in its own small PR, before re-running yours.
   Record it in this PR's Unfinished work with the run that proves it. Do not
   weaken a budget or delete a check to get past it; recalibrating a noisy gate
   from measured data is a separate, explicit decision (see `docs/perf-history.md`).
4. A failure that only this PR produces is a release blocker until it is fixed or
   shown to be runner noise with two matched base/head measurements.

This is the policy the "Bound failed-check investigations" rules below apply to.

### `perf` fails on your PR

`perf` runs on every PR that touches what the speed contract measures, and `gate`
waits for it. When the contract fails on a PR, the job then measures the failed
budgets on the unchanged base and on head, alternately on the same runner (base,
head, head, base, `scripts/perf/compare.mjs`), and puts the table in the job
summary ("Matched base/head comparison") with the reports and one traced pair in
the `perf-report` artifact. That is the matched comparison the rules below ask
for; a hand-made `ci/<pr>-cold-paint` workflow is no longer needed for it. Read
which phase failed:

- A missing selector, a layout the script waits for, or a phase that times out
  waiting for the UI is the PR's: it changed something the script drives.
- Only **Switch to a cold chat, frame painted** over its gate, on a PR that does
  not touch chat switching or first paint. The gate was 33 ms until 2026-11-06,
  when unchanged code failed it in about two runs out of three (issue #712); it is
  now 48 ms, calibrated on the six-zone board, so a failure is no longer expected
  noise. Compare base and head on the same runner before anything else. If the
  unchanged base also misses it, add the run to #712. Re-run the failed jobs once
  only after naming a concrete transient cause. Do not raise the budget.
- Any other timing budget missed on a PR that does not touch that path is the
  older flap (issue #704): add the run there and compare against the nightly runs.

The nightly run measures `main` too, so a regression that slipped past a PR (one
that did not touch a gated path) shows up there and opens the `ci-scheduled` issue.

Run it locally, headless, before pushing a change to such a path:

```
npm run build:web
cargo build -p nekkod
NEKKOD_PATH=target/debug/nekkod node scripts/perf/run.mjs --quick --no-gpu
```

Set `PERF_BROWSER` to a Chromium binary when auto-detection picks the wrong one.
CI measures a release `nekkod` (`cargo build -p nekkod --release`), so a debug
build proves the flow, not the budget.

Keep verification plan steps pending/active until verified; recording missing
screenshots in a draft PR does not complete the verification step. Pause only
for a concrete blocker requiring user input, credentials, permission, or an action
that cannot safely be performed, or when the user explicitly limits or pauses the
work. Investigate safe alternatives first and report the attempted checks and
precise unblock action. Do not risk user data to avoid reporting a blocker.

When waiting on PR checks or other background work, register `agent_watch` before
ending the turn if available, with a deadline and concrete continuation. Report
the successfully registered watch id and wake condition; on wake inspect current
status and re-arm if necessary. If unavailable or registration fails, report that
limitation and the next manual step. Never use automatic continuation to bypass
missing authorization, credentials, a user decision, or required human evidence.

## Bound failed-check investigations

- A watch waits for running or queued work, not completed failures. When checks finish red, diagnose the failed step before registering another watch.
- Carry a cumulative investigation budget across wake-ups. After two wake-ups with no new evidence, or 30 minutes of active investigation without a narrowed cause, stop repeating the same approach. Report the exact blocker, what is proven, and the next distinct experiment or decision needed.
- Permit one rerun only after a concrete transient cause is identified. A recurring failure requires evidence-driven diagnosis, not rerun-until-green.
- Measure the failing metric on both unchanged base and head with matching workload, toolchain and runner conditions. A baseline failure is not permission to bypass a gate or silently weaken a budget.
- Save traces and profiles for the failing metric, together with actual app revisions and commands. Confirm artifacts exist before calling diagnostics complete. CPU profiles alone cannot explain browser layout/paint work.
- Keep unrelated baseline performance remediation separate when possible. Do not turn a verified small UI fix into speculative optimization work. Present a baseline-repair dependency or explicit policy decision if it blocks landing.
- State waiting versus blocked accurately. Give a total elapsed scope and a concrete next action, not another unchanged progress message. Never register a watch when no background work can produce new evidence.

## A baseline fix landed, but the PR still shows the old failure

An Actions **Re-run failed jobs** keeps the original event and PR merge snapshot.
It does not incorporate a fix that landed on `main` afterward. For example,
#2142 and #2102 passed separately, then merged 56 seconds apart and put the
About you card under General while the grouping test required Customize. #2218
tracked the shared failure; #2220 repaired main. Re-running #2224's original run
would still test the old snapshot.

1. Match the exact failing assertion on the PR and baseline; a shared job name
   such as `build` is only a signal, not proof that two failures have one cause.
2. If the fix is on newer main, merge current main into the same-repository PR
   (GitHub **Update branch**, or its API with `expected_head_sha`). Do not force
   push or copy an unrelated baseline workaround into the feature.
3. Inspect the **new head's** CI run. Only re-run the old run for a transient
   failure when the branch already includes main. Never weaken the gate.
4. Resolve conflicts explicitly. An expected-head mismatch means another author
   pushed; refresh the PR state instead of overwriting it. The repair App cannot
   update every branch that brings in workflow changes; a person with the needed
   permission must update those, not broaden the App token.

Queue repair now reads the latest completed success/failure run per PR branch,
including merged runs whose `pull_requests` metadata is empty. Pending/cancelled
runs do not clear earlier failure evidence. A baseline-marked **red, completed**
gate first gets newer main merged in through the App token, so synchronize starts
fresh checks. If main is already included, it waits while the shared failure
signal persists, then allows at most two failed-job retries per head. Green,
running and stale-head gates are left alone. The update API rejects a changed
head or an unresolved conflict; denied updates go to `needs-human`, without a
fallback to obsolete CI.

This improves recovery, not prevention. The no-queue, non-strict merge policy is
unchanged: two independently green PRs can still have a semantic conflict when
combined. Keep that limitation explicit; do not claim a fresh recovery check
eliminates all future stale-base races.

## Native iOS: quarantine and main runs

`apps/ios/UITests/quarantine.txt` lists known-intermittent UI tests, each with its open
issue. PRs, batches and main runs skip them; the nightly run still runs them, so their
issues keep getting evidence. List a test only when the same code both passes and
fails it; a test that fails every time is a regression to fix, never to list. Take its
line out in the PR that fixes it.

The nightly run is the only one with every test. When it is red it opens the `ios-nightly`
issue, or comments on the open one, naming each group and test that failed on both tries. Fix
forward from there, and close the issue once a nightly run is green.

`main` is tested every four hours when something iPhone-related landed since its last run.
A run that broke before its tests started does not count as one.
An admin merge skips `gate`, so the next of those runs is the check it skipped. When one is
red, it says so on the `ios-nightly` issue with a link to everything that landed since the
run before: fix forward in a new PR, before the next iOS PR inherits the failure.

## Native iOS advisory switch

The repository variable `NATIVE_IOS_BLOCKING` set to `off` makes Native iOS advisory: it still runs and reports `Native iOS (batch)`, but `gate` neither waits for nor fails on it (`scripts/ci-label-gate.mjs`). It is off while the suite is repaired (#4740). Turn it back on (`gh variable set NATIVE_IOS_BLOCKING --body on`) once every leg is green on main twice in a row.
