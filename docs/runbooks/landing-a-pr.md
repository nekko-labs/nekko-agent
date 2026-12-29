# Landing a PR

How every change in this repo goes from a worktree to `main`. [AGENTS.md](../../AGENTS.md) holds the short rules; this is the full procedure.

## Keep the primary checkout on main

The primary project checkout stays on `main`. Do implementation work in a
separate worktree and branch per chat or task; never switch the primary checkout
to a feature branch. Start from an up-to-date `main`:

```
git fetch origin
git merge --ff-only origin/main
git worktree add -b <branch> .worktrees/<task> main
```

Run edits, tests, commits and PR commands from that task worktree. After merging,
fast-forward the primary checkout and remove the task worktree and merged branch.
Inspect dirty files and preserve any unmerged work before cleanup; never force
remove a worktree just because its PR was squash-merged.

A worktree without its own `node_modules` resolves the workspace packages
(`@nekko-agent/shared` and the rest) through the primary checkout's, so builds and
tests there can run against the primary checkout's code. Run `npm ci` in the worktree
before building or testing it. The desktop typecheck reads `shared` from source either
way (`customConditions: ["source"]`, #1153). The [isolated typecheck recipe](worktree-typecheck.md)
covers a scripts-disabled install, local declaration builds, and resolution checks
for workspace links and nested plugins (#1704); it is not a runtime bootstrap.

## Start from an issue

Every feature or change is tracked as a GitHub issue in `nekko-labs/nekko-agent`, and its PR links to it. Search first (`gh issue list --search "<words>"`); file one only when none fits:

```
gh issue create --title "<what changes, in plain words>" --body "<what and why>"
```

Assign the issue to yourself as soon as you start on it, so everyone can see what is being worked on:

```
gh issue edit <n> --add-assignee @me
```

If someone else is already assigned, ask before taking it over. If you stop without opening a PR, unassign yourself (`--remove-assignee @me`) and leave a comment saying where the work stands. When fanning work out to parallel agents, assign each agent's issue when you hand it over.

Put the requester's prompt, screenshots or other chat context in the issue only when they said to (the app's Settings > Project management holds the same choice for its own users). Then put `Closes #<n>` in the PR description. A fix for a baseline failure links the issue for that failure.

## Title a PR by its initiative

Honor a requested title or format first. Otherwise describe the outcome in plain
language, not the implementation. For example, say what gets easier for a reader
instead of saying "batch row renders". Only claim a speedup if measured.

A PR title starts with the initiative or goal the change serves, so the PR list
groups itself by body of work (#3581):

```
<Initiative>: <outcome>
Optimizations: Chat: scroll long chats with fewer dropped frames
CI Runners: Setup: record the final check
Nekko Cloud: Sync: each chat belongs to the computer that started it
```

- Pick the initiative from the work's purpose, never from the platform it touches.
  There is no iPhone, Android or Desktop initiative: an iPhone speed fix is
  Optimizations, an iPhone UI-test fix is CI, the iPhone model picker is Model Picker.
- Keep a narrower existing prefix after the initiative (`Optimizations: Android: ...`),
  and drop words the initiative already says (`Nekko Cloud API: ...` becomes
  `Nekko Cloud: API: ...`, `Agents panel: ...` becomes `Agents Panel: ...`).
- When two fit, the main purpose wins: a speed or resource goal is Optimizations
  even on a Cloud or phone component, and a test-only or CI-only change is CI.
- A change that serves none of them (a one-off copy tweak) keeps a plain title.
  Add a new initiative here only when a body of work will span several PRs.

| Initiative | What it covers |
| --- | --- |
| Fleet | The organization fleet: org computers, fleet view, fleet-connect, org presence |
| Connected Computers | Pairing computers and phones, federation, running on another computer, computer names and icons |
| CI Runners | The CI runner product: setup, images, VMs, jobs, the runner picker |
| Nekko Cloud | Cloud API, accounts and sign-in, sync, Relay, the Cloud console, plans and billing |
| Nekko App | The `nekko-agent` GitHub App, `@nekko-agent` mentions and their replies, and the chat-app surfaces (Slack, Teams, Discord) |
| Connectors | The Connectors page, connector accounts and their sign-ins, what each connector reads |
| Optimizations | Speed, memory, CPU, GPU and load work, the perf harness and perf-history |
| CI | This repo's CI and test health: failing or flaky tests, lint on `main`, workflows |
| Releases | Versioning, release and packaging pipelines, nightly and TestFlight distribution |
| Security & Privacy | Signing, keystores, permissions, Privacy Shield, sandboxing, GDPR, dependency advisories |
| Claude Agent | Claude Code integration: Claude subscriptions and logins, approvals, Claude Code chats |
| Providers | Model provider accounts, keys, setup and catalog discovery |
| Model Picker | Choosing a model and effort, routing, Fusion, prompt profiles |
| Model Server | Local models: loading, memory and VRAM, the scheduler, overload protection |
| Models Page | The Models page |
| Agents Panel | The Agents panel, the wall and zones, agent cards, phone chat lists |
| Chat | The chat transcript and chat windows |
| Composer | The message box and its controls |
| Plan Sheet | The agent's plan sheet |
| Subagents | Sub-agent chats and their display |
| Web Tasks | The agent working in a browser for you: tasks, their sites, stops, kept sign-ins, downloads, screen control |
| PR Workflow | PR and issue chips, PR watches, the PR lifecycle in chat |
| Connectors | Connectors and repositories in a chat's environment |
| Library | The Library, designs, the design canvas and board |
| Design System | Tokens, themes, icons, brand, Agent theme |
| Monitors | The Monitors panel and dock, simulators |
| Next Up | The Next up panel: your brief, what is waiting on you, to-dos and notes, What I did |
| Live Activity | iPhone Live Activities |
| Voice | Dictation, hands-free voice, CarPlay |
| Photo | Photo and Video mode |
| Usage & Limits | Usage, plan limits, continuing at a limit reset |
| Telemetry | Analytics, consent, error reports |
| Feedback | Hearing from people in the app: Send feedback, "Like this feature?" ratings, Request a connector |
| Setup | First-run setup and page introductions |
| Chat Import | Bringing chats and memory in from another assistant's data export |
| Localization | Languages and translations |
| Profiles | App profiles |
| Orchestrate | Mode → Orchestrate, delegating to local and hosted workers |
| Automations | Scheduled Tasks and the Automations panel |
| Kitt | The Kitt page: the always-on chat with Kitt, its Agents panel, To do, and the Kitt character |
| Website | nekkoagent.com |
| Docs | README, product docs, the spec as docs |
| Dev Tooling | The development runtime, dev builds and local signing |

## Always land work as a PR

The default for every change is: commit it to a branch, push, open a PR, and merge it.
Do not leave finished work sitting uncommitted in a working tree. When several
in-flight batches share the tree (parallel agents), land them together in one PR
rather than letting the tree drift further from `main`.

When you fan work out to parallel agents, hand each one its ids up front: the
next `docs/decisions/` number and its GitHub issue. Each agent reads the
same `main`, picks the same "next free" number, and the collision only shows
when the second PR lands.

```
# In the task worktree created above, once your own checks pass:
git add -A   # or a scoped add; never commit .shots/ or other evidence dirs
git commit -m "..."
git push -u origin <branch>
gh pr create --title "..." --body "..."    # ready, not --draft
gh pr merge --auto --squash                 # it merges itself when `gate` is green
```

`main` requires one check, `gate`, a PR, one approving review, and resolved review
threads. `team-auto-approve.yml` approves a ready PR whose author is an active member
of the nekkolabs-devs team, so the team's PRs still merge with nobody watching; a PR
from anyone else (outside collaborators, and the runtime-updates App) waits for a
person with write access to approve it, then auto-merges
([decision 0087](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0087-team-prs-merge-on-gate-others-need-a-review.md)).
If a team PR shows "Review required", run `gh workflow run team-auto-approve.yml`;
the job log says why it skipped. There is no
merge queue (removed 2026-11-06, [decision 0056](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0056-no-merge-queue-speed-contract-and-itests-run-nightly.md)):
a PR merges itself through GitHub's native auto-merge (squash) as soon as `gate`
passes. With no queue, `gate` on the PR is the last check before `main`, so it
also waits for the speed contract (`perf`, when the PR touches what it measures:
the renderer, the Local Web UI, `packages/`, the Rust crates or `scripts/perf/`;
`ci:perf` forces it) and the loopback itests (every PR that needs `build`)
([decision 0059](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0059-speed-contract-and-itests-run-on-every-pr.md)),
and the Linux `daemon` job (clippy and every crate's tests) when the PR touches
`crates/`, the Cargo or Rust toolchain files, `packages/shared/`, or another
file the crates read (`plugins/`, the runner images, the iPhone's golden copies;
`DAEMON` in `scripts/ci-scope.mjs` is the list, and its test fails when one is missing)
([decision 0199](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0199-the-linux-daemon-job-runs-on-every-pr-that-touches-it.md)).
All three also run nightly. Until #712 is fixed, `perf` misses the cold-chat paint
budget on unchanged code about half the time; see
[failing checks](failing-checks.md). Do not merge with `--admin`: it skips `gate`.

The shared `.claude/settings.json` disables Claude Code's default commit and PR
credit and session URLs. For a local backstop, enable the optional commit hook
with `git config --local core.hooksPath .githooks` if you do not already use a
hooks path. This setting applies to all worktrees of the clone. The hook rejects
common generated footers and session links; it does not rewrite messages or
scan history. Read back the final PR description after editing or uploading
evidence. Legitimate provider mentions and human trailers are welcome.

The auto-merge workflow arms auto-merge on every ready PR into main, so `gh pr
merge --auto --squash` is a belt to its braces. It also runs on every push, so a
fix to a red PR merges itself once `gate` goes green. Every 15 minutes
`queue-sweeper.yml` arms auto-merge on a ready PR whose `gate` is green but which
has no auto-merge request, re-runs a red `gate`'s failed jobs once, and closes
the still-open linked issues of any PR merged in the last day (GitHub skips
`Closes #n` on the bot's merges).
`queue-repair.yml` picks up what is left: it merges `main` into a conflicting PR
(settling conflicts in the append-only files by rule), and hands a code conflict
or a `gate` still red after the re-run to Nekko Agent: a brief comment from
`nekko-agent[bot]` and the `needs-agent` label, which a machine running Nekko
picks up ([Fix PR](nekko-fix-pr.md)). If Nekko
does not push a fix within an hour, the PR gets the `needs-human` label; your next push clears it. (Both files keep their queue-era
names.) To keep a ready PR from merging, mark it draft or label it `hold`: the
auto-merge workflow turns auto-merge off for either, and back on when you mark it
ready or remove `hold`.

No iOS batch takes a draft or held PR, so on an iOS change `gate` fails at once
there ("no batch will take this PR while ...") rather than waiting 170 minutes for
a batch that never comes. Marking the PR ready or removing `hold` re-runs the
head's red CI (auto-merge.yml's `rerun-gate`; ci.yml has no trigger for either),
and the re-run `gate` waits for the next batch.

Every platform build but the Linux daemon job runs nightly, not per change. With a `deploy:windows`,
`deploy:macos`, `deploy:ios` or `deploy:android` label, `gate` on the PR waits for the
runs the label turns on (ci.yml's per-OS daemon and capture, Native iOS, Native Android,
Installers, Dev identity, CodeQL's Swift pass, Decision models' CoreML job, nekkod-npm's
darwin build) and fails if any of them fails, so the PR does not merge until they are
green. macOS runners queue, so that can take an hour or more. Adding the label re-runs CI.
`deploy:linux` turns on no job any more.

Native iOS is the exception: `gate` waits for it on every PR that touches iOS, with or
without `deploy:ios`, so no iOS change reaches main untested ([decision
0109](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0109-every-ios-change-runs-native-ios.md)). It also runs on `main` after
each merge that touches iOS, one run at a time; a red one comments on the PR that merged.

Native iOS runs in batches, not on every push: about a minute after a push, one run
on `ci/ios-batch` takes every open, ready PR that touches iOS and merges
cleanly onto main (the largest set that also merges with each other), and reports to
each PR's head as the `Native iOS (batch)` status, which `gate` accepts
(`scripts/ios-batch.mjs`). A PR that conflicts with main gets a red status saying so;
one that conflicts only with others in the batch waits for a later batch. A PR that
changes a file under `.github/workflows/` never joins a batch, because the workflow
token may not push workflow changes and GitHub would refuse the whole batch (#2030):
the composer starts Native iOS on its branch once per head and marks the head red
saying so, and that run decides `gate` (re-run it with
`gh workflow run ios-native.yml --ref <branch>`). A red batch
marks every PR in it red: run `gh workflow run ios-native.yml --ref <branch>` on your
branch to see whether the failure is yours (a green run on the PR beats a red batch).
A head with a green batch, or a red one from a batch run, is left out of later ones (push a new head, or dispatch Native iOS on its branch, to try again; a batch that never reported runs again, #4673), so main moving can't turn it
pending and hold its `gate`; a new push gets a new batch. Main moving
re-runs the same heads only when it changes a file Native iOS tests (a desktop-only
merge leaves the last result standing), and that new batch cancels the older run.
Preview the next batch with `node scripts/ios-batch.mjs --dry-run`.

On a PR, Native iOS checks dark mode only when the change touches colours
(`scripts/ios-theme-scope.mjs`); add `ci:theme` to force light and dark for theme work
the script cannot see. The nightly run always checks both.

### What Native iOS runs, and when

| When | Suite | Macs |
| --- | --- | --- |
| A PR (in a batch) and a merge to `main` | **must-pass**: the unit tests, one screen test per main flow (`MUST_PASS` in `scripts/ios-suite-shards.mjs`), and a real pairing with a computer | 2 |
| Nightly on `main` | **full**: every regression test, light and dark. A failure opens the `ios-nightly` issue, or comments on it, naming the tests | 6 |
| `gh workflow run ios-native.yml --ref <branch>` | **full**; add `-f suite=must-pass` for what a PR runs | 6 or 2 |

Run the full suite on your branch before merging a change many screens share (navigation,
the message box, the theme). A new test is a unit test by default (`apps/ios/Protocol`,
no simulator); write a screen test only for what needs a real screen, and it runs nightly.
A test joins `MUST_PASS` only when its flow breaking would stop people using the app and it
passes first time every time; keep the list under 12 minutes.

The full suite excludes the individual `CAPTURE_ONLY` methods in `scripts/ios-suite-shards.mjs`.
These are local screenshot recipes, not quarantined tests. Run them with
`node scripts/ios-evidence-local.mjs --preset mode --baseline <sha> --source <sha> --test-file apps/ios/UITests/<Class>.swift --only-testing NekkoNativeUITests/<Class>/<method>`.
Before adding a method, move any unique checks to a retained test. Update the selector test and
verify the remaining methods in that class still run. Never exclude a must-pass method.

### Native iOS suite shards (#2035)

Implemented in source, locally regression-tested; hosted Xcode execution and
per-shard duration remain unverified. In the full suite the `protocol-and-build` matrix
has six isolated jobs, each keeping the existing 85-minute timeout:

- **fixtures-heavy, fixtures-chat, fixtures-pages:** the UI test classes listed for each
  in `FIXTURE_LEGS` (`scripts/ios-suite-shards.mjs`), split by measured time.
- **fixtures:** the unit tests and every other UI test class except `LiveRelayTests`,
  so a new suite runs without a CI edit. When a leg passes 75 minutes, move a class to a
  shorter one. A leg that reaches 85 is cancelled, and the classes later in the
  alphabet never run: that hid half of this leg until December 2026.
- **pairing:** the pair/stream/approval journey for every scoped appearance, with
  both fresh-stack attempts preserved, and the relay test.
- **journeys:** the remaining seven live journeys, serial against fresh stacks. The shortest leg,
  so the protocol and app-state unit tests run here, once. (On a PR, `must-pass` runs them.)

Every leg builds the app and audits its bundle: repeating that costs about 4 minutes but
avoids transferring simulator builds between hosts. Only the two live legs build the relay
and nekkod, which saves each fixture leg about 7 minutes.
`fail-fast: false` lets the other legs finish and retain their diagnostics if
one fails. Screenshot export remains unconditional, with distinct artifacts:
one `native-ios-evidence-<leg>` per leg. Failed live stacks still print their logs.

Only the dependent `report-batch` job reports `Native iOS (batch)` after the
whole matrix finishes, never an individual leg. Only aggregate success passes;
failure, cancellation, skipped, missing or unknown results block. A superseded
cancelled batch leaves the newer batch's statuses alone, and a superseded
batch's failure (for example a re-run of an old run) never replaces a newer
batch's success on a head. If reporting itself
cannot run or the status API fails, no fallback success is posted. A green fixture
or pairing leg alone is not a passing batch. The label gate and theme scope are
unchanged.

Before calling the timeout repair hosted-verified, inspect a full macOS run:
all six legs and their durations under 85 minutes, the scoped appearances,
all screenshot artifacts, and the aggregate status on the batch's PR heads.
Local regression command (Node built-ins only, no workspace build required):

```
node --test scripts/ios-suite-shards.test.mjs scripts/ios-batch.test.mjs scripts/ios-theme-scope.test.mjs scripts/ci-label-gate.test.mjs
```

### Ready, not draft

Open the PR **ready** once your own verification passes (focused tests, and for UI
changes the evidence below). Do not park it in draft to watch CI: auto-merge waits
for CI and merges on green, with nobody watching. Use draft only
while you are still working, or when a named release blocker holds the PR (see
below). "CI is still running" is never a reason to stay draft.

### When a green PR does not merge

- **Green but not merging.** `mergeStateStatus` is `BLOCKED` with every check
  passing: usually an unresolved review thread. The common one is CodeQL's
  "improper code sanitization" on an `apps/desktop/scripts/*-sandbox.cjs` that
  splices `JSON.stringify(...)` into `executeJavaScript`; escape it with the `js()`
  helper the other sandboxes use (see `monitors-trio-sandbox.cjs`) and the thread
  resolves on the rescan. `gh pr view <n> --json mergeStateStatus,reviewDecision`
  and the PR page name the blocker.
- **A stack's bottom layer is never merged by the bots.** The auto-merge workflow
  skips PRs not based on main. Once its `gate` is green, run `gh stack merge <pr>
  --yes` yourself.
- **No PR CI after a push** means a conflict with `main` (`mergeable_state:
  dirty`): GitHub computes no merge ref and triggers nothing. Merge `main` in,
  or let `queue-repair.yml` do it within 15 minutes.
- **A `needs-agent` label or a "Nekko:" comment you did not write** is
  `queue-repair.yml` handing the PR to Nekko Agent to fix. Pushing your own fix first is fine: a new commit supersedes it.
- **Typecheck fails on a new import after merging `main`**: your worktree's
  `node_modules` is stale. Run `npm ci --ignore-scripts` before believing it.

### Splitting a feature: by value or risk, not size

Line count alone is never a reason to split. A large PR that delivers one coherent
thing (a feature with its tests, fixtures, spec and docs) lands as one PR. Split
only when:

- **A part delivers value on its own**: users get something from it before the
  rest lands, or other work is waiting on it.
- **A part carries technical risk** that deserves its own review, CI run and
  rollback: a settings or data migration, a wire protocol or file format, a
  security or privacy boundary, a change on a hot path the speed contract measures,
  or a shared refactor many features sit on.

Do not split a feature into layers that only make sense together (state with no
UI, a UI with nothing behind it). When you do split, use a stack with GitHub's
stacked-PR CLI instead of a chain of drafts:

```
gh extension install github/gh-stack     # once per machine
gh stack init                            # first layer, based on main
# commit layer 1, then:
gh stack add <next-branch>               # each layer builds on the one below
gh stack submit                          # one PR per layer, linked as a stack
gh stack sync                            # after main or a lower layer moves
gh stack merge --yes                     # merge the stack (or up to a layer)
```

Each layer is a normal PR: fast-tier CI, ready not draft, its own Unfinished work
section. Rebasing a lower layer re-runs CI on every layer above it, so keep stacks
short (2-4 layers) and finish lower layers first.

The auto-merge workflow and the sweeper only arm auto-merge on PRs based on `main`,
so a layer whose base is another branch never merges by itself. Once its parent merges,
retarget the layer to `main` and merge `main` in. A squash-merged parent leaves
its original commits in the child's history, so git's merge conflicts wherever
both layers touched the same lines; a three-way `git merge-file` per file, using
the parent commit the child was built on as the base (not git's merge-base),
resolves most of them cleanly. The app's **Continue as stacked
PR** action creates the same native stacks from an agent chat.

## PR descriptions must record unfinished work

Every PR description includes an explicit **Unfinished work / release blockers**
section. List incomplete scope, known bugs, unsupported platforms, missing tests
or visual evidence, and verification limitations with concrete next steps. Write
"None" only when verified. Keep the section current after each pushed batch;
notes only in chat, review comments, or local files are not sufficient.

Read back the published description to verify the update succeeded. If publishing
fails, report the failure and preserve the pending description locally; do not
claim the notes are published.

An entry in this section is not by itself a reason to stay draft. Residual notes
(a platform not checked, a tuned pixel offset, a test that already fails on
`main`) are recorded and the PR lands. Only a **release blocker** holds a PR:
the change breaks something that worked, a required check is red because of this
PR, the evidence this repo requires for the change is missing, or the user said
to wait. Name which one applies when you keep a PR draft.

## Continue through verification and landing

Implementation, verification, evidence publication, and landing are one workflow.
Do not stop at passing automated tests or opening a draft PR and ask the user to
request the remaining work again. For UI changes:

1. Run focused automated checks first; arrange base-revision captures before
   changing visual surfaces (or use a separate unchanged-base sandbox).
2. Automatically continue into isolated visual and interaction testing. Inspect
   existing instances first; preserve user-owned apps and data. Reuse a matching
   agent-owned sandbox or establish a separate profile with external side effects
   disabled. A user-owned running instance is not itself a blocker.
3. Capture and inspect matching before/after screenshots and a short recording
   for motion changes, covering the affected surfaces, themes and viewports below.
4. Upload evidence to the shared **pr-media** GitHub pre-release series using
   `scripts/pr-media.mjs`; do not create a per-PR release. Read back the published
   PR description and verify its media links, not just the local files.
5. Continue through review and checks, fix failures, and merge when required
   checks, reviews, evidence and release-blocker requirements are satisfied.
   Never bypass required reviews, failing checks, or branch protections. The
   example merge command above is not permission to override these gates.
6. **Let it merge.** Open the PR ready (or `gh pr ready <n>` once verification is
   done) and let auto-merge land it. A draft never merges: the auto-merge
   workflow only arms ready PRs.
