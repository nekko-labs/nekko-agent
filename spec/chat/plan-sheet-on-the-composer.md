---
title: "Plan sheet on the composer (2026-10-25; folded summary, loop kinds and sub-agent chips 2026-10-28; dense steps that open on their own 2026-11-03; one Verify step, no placeholder plan 2026-11-04)"
area: chat
---

# Plan sheet on the composer (2026-10-25)

Issue: [#1149](https://github.com/nekko-labs/nekko-agent/issues/1149).

## Intent

The agent's plan was split from the place the user works: it sat in the Agent Monitor column, while verification and PR state sat under the composer. The user wants the full plan of the session tied to the composer, with fewer lines and borders.

## Behavior (implemented)

- In the full chat view, the agent's plan is a card tucked behind the composer. It rises out from under the composer's top edge when the plan first appears, and has no border: a slightly raised surface separates it from the transcript.
- `[superseded 2026-10-28, see below]` The header shows "Plan", progress ("2 of 4") and **Change plan**, which opens the existing plan-change prompt. Clicking the header collapses the card to one line with the current step's title.
- Each step has up to three rows: its title; one line of detail (the agent's note); and, only when the step has something to show, a slim row of chips.
- `[superseded 2026-11-03, see below]` Finished and skipped steps squeeze to their title. While the pointer (or keyboard focus) is anywhere on the card, every squeezed step opens to its full rows. The grow and shrink take 120 ms; reduced motion turns them off.
- Chips are attached by the app, not reported by the model. The app replays the transcript's `update_plan` calls in order, and a PR the agent created (the same rule as the PR dock: a successful `gh pr create` or POST to `pulls`) or a file or preview it linked belongs to the step that was active at that point. Replayed steps map onto the live plan by title. A PR chip shows its number, state and CI rollup (passing, failing, or "CI 6 of 9" while running) from the existing PR poller and opens the PR; a file chip opens it in the file pane, and a preview chip opens its URL.
- The Agent Monitor no longer shows the plan; it keeps artifacts, project, sub-agents and queued follow-ups.
- Step status marks are unchanged from [per-step plan working icons](per-step-plan-working-icons.md) and still do not animate.
- An archived chat has no composer, so it shows no plan card.
- `[superseded 2026-10-28]` In Grid and Dynamic layouts the agent windows show only their transcripts, so the shared composer carries the selected agent's plan card, and **Change plan** opens its prompt there. Every wall window now has its own composer and plan sheet ([a composer in every wall window](../desktop/a-composer-in-every-wall-window.md)). The card is not shown on a clean-start chat.

## Verification and CI on the card (implemented, second PR)

- `[superseded 2026-11-04, see below: reports sit under the one Verify step]` A step with an explicit verification report shows a chip: Verified, Checking, Check failed, Check blocked, Check pending or Check unknown, with the device ("Verified on macOS"). Its tooltip says it is agent-reported and gives the report's age (stale for waiting reports). It opens the evidence link only when that link is safe. The report's detail replaces the step's note on the detail row. A done step without a report shows no chip.
- CI checks of each open PR sit in one slim row under the last step that has a verification report (else the step that opened the PR, else the running step): failing and running checks by name, failing first, and the passing ones folded into "N passed", which opens the PR's checks page.
- The separate Verification panel under the composer (and inside each agent window) is gone. When the card shows CI, the PR card keeps its actions and review threads but drops its CI lines, and the PR actions start tucked away behind their slim "1 pull request · Show actions" row; without a plan the PR card still shows CI and opens as before.
- `[superseded 2026-11-03]` Below the composer the agent window reads as one surface: the PR row has no border or shadow, and the footer controls have no divider or separate background. Nothing renders below the message box now; the footer controls are its bottom row ([Simple and Expert modes](../desktop/desktop-simple-and-expert-modes.md#message-box-bottom-row-2026-11-03)).

## Verification

Unit coverage for step matching (`planStepLinks.test.ts`) and the card's rendering (`PlanRail.test.tsx`). Hidden, off-screen Electron captures (`plan-sheet-sandbox.cjs`) check that the card is tucked behind the composer, the right column has no plan, finished steps are squeezed, the PR and link chips land on the right steps, and hovering the card opens every finished step (superseded 2026-11-03: the sandbox now checks that hovering opens nothing). Not verified in a packaged build.

## Folded summary, loop kinds, sub-agents and task links (implemented 2026-10-28)

Issue: [#1317](https://github.com/nekko-labs/nekko-agent/issues/1317).

- **Shape.** The sheet is narrower than the composer (84%), tucked behind its top edge with curved shoulders where its sides meet the composer, and filled with the composer's surface plus a touch of accent, so no dividing line separates them.
- **Folded by default.** One or two lines: the step being worked (its progress mark, loop kind, title, pass and place, "2 of 4"), then one row of chips for it: the sub-agents as one count ("Sub-agents 1 (rocket) 2 (check)": running and done), then its verification, PRs, task links and files. When the step has no task link of its own, the chat's (the first step's) shows, so the folded sheet always says what the work is for. Clicking it opens the whole plan; the header ("Plan · 1 of 4 done") folds it again.
- **Open.** Every step with its loop kind in a fixed column, its title and pass, its detail line, and its chips underneath: task links, each sub-agent (title and a running or done glyph; clicking opens its chat, on the wall as a window), verification, PRs, CI checks and files. Finished steps still squeeze and open on hover or focus (`[superseded 2026-11-03, see below]`).
- **Loop kinds.** A step can say where it sits in the work loop: Explore, Build, Verify or Ship (`update_plan`'s `kind`). Shown as a small caps word before the title, in the accent while that step is being worked. A step without one shows none.
- **Passes.** When a finished step is set active again (a Verify step sending the work back to Build), the plan counts another pass on it, shown as "Pass 2" with a loop arrow.
- **Where sub-agents and task links land.** The app places them, not the model: a sub-agent on the step being worked when its chat was created (else the last step worked before then), a task link (Linear, Jira, GitHub issue, Trello, Asana, ClickUp, Todoist) on the step being worked when it appeared in the chat. Anything from before the first step, such as the task the chat was started from, goes on the first step. A link already shown on an earlier step is not repeated.
- **Agent Monitor on the wall.** Wall windows no longer open the Agent Monitor rail, and the floating sub-agents chip only shows on a window without a plan: the plan sheet carries both. The Agent tab keeps its Agent Monitor.
- **Change plan is gone**, with its prompt. Telling the agent to change course is an ordinary message (or Ctrl+Enter to send it at the running reply's next step).

Verification: `planStepLinks.test.ts` (placement by time, first-step fallback, task-link parsing), `PlanRail.test.tsx` (folded line, kind, pass, sub-agent count and per-step chips), `plan-step-kind.test.ts` and the `nekko-turn` Rust test (kinds and passes). Hidden, off-screen Electron captures (`wall-composers-sandbox.cjs`) check the folded line, the sub-agent count, the Linear chip, the tuck behind the composer, and the open plan's per-step chips. Not checked in a packaged build.

## Dense steps that open on their own (implemented 2026-11-03)

Issue: [#1599](https://github.com/nekko-labs/nekko-agent/issues/1599).

- **Intent.** Philip: the bordered step cards cost too much height, and the plan opening every finished step while the pointer is on it jumped around and was distracting. Keep the plan dense and let each step open on its own.
- **Dense rows.** In the open plan the steps have no card, border or background of their own, with a small gap between them. The loop kind (Explore, Build, Verify, Ship) is semibold in the ink colour (the accent while that step is worked), so it carries each row.
- **Each step opens on its own.** A step with details (a note, verification, PRs, CI checks, files, task links or sub-agents) has its title row as a disclosure button (`aria-expanded`, Enter or Space from the keyboard) with a small caret at its right end that turns when open. A step with nothing to show is a plain row. Nothing opens on hover or on focus elsewhere on the sheet.
- **What starts open.** Unfinished (active and pending) steps start open; finished and skipped steps start closed, except the last step in plan order with results for the user (PRs, files, previews and other links such as PDFs), which starts open. Task links, sub-agents, verification and CI alone do not count as results. The user's own open or close of a step holds for as long as the chat stays on screen (component state, not saved).
- **Unchanged.** The folded one-line summary, the PR chip's own hover actions (Approve, Decline, Merge) and where chips land.

Verification: `PlanSheet.test.tsx` (the defaults, plain rows for steps with nothing to show, no step-level tab stops, and no hover, focus-within or border rule on a step in `styles.css`). Hidden, off-screen Electron captures (`plan-sheet-sandbox.cjs`) check no step border, the bold kind word, step 1 closed, step 2 (the PR) and the active step open, hovering opens nothing, a click opens step 1 and Enter closes step 2. Not checked in a packaged build.

## Claude Agent chats (implemented 2026-10-31)

Issue: [#1401](https://github.com/nekko-labs/nekko-agent/issues/1401).

- **Intent.** A Claude Agent chat (Claude Code, on a plan or a key) showed no plan sheet: the sheet fills from Nekko's `update_plan`, which Claude Code doesn't have. It plans with its own tools, which showed only as tool calls.
- **Behavior.** The harness reads Claude Code's own plan calls from its stream-json, and nekkod keeps the chat's `agentPlan` in step with them, so the same sheet shows. `TodoWrite` replaces the whole plan (its list is the full plan each time). `TaskCreate` adds a step (`task_<id>`, the id from its result, the description's first line as the note), and `TaskUpdate` changes or removes it (`pending`/`in_progress`/`completed` read as pending/active/done; `deleted` drops it). Only calls that succeeded count, and only the main thread's: a sub-agent's plan is its own. Each change is saved with the call's checkpoint and announced with `session_meta`.
- **Policy.** Display only and on for every auth, Claude plan included: Nekko adds no tool, prompt or flag to Claude Code (see [Claude policy](../product/claude-policy.md)).
- **Not covered.** Step chips (PRs, files, sub-agents) are placed by replaying `update_plan` calls, so on a Claude Agent chat the steps carry no chips yet. Loop kinds and verification reports have no Claude Code counterpart.

Verification: `nekko-harness` unit tests (`plan.rs`, and the mapper only handing up a successful main-thread call) and `claude_codes_own_plan_is_the_chats_plan` in nekkod's daemon tests (a fake Claude Code's `TaskCreate`/`TaskUpdate` end up as the saved plan). Not checked against a live Claude Code turn or on screen.

## Claude Agent chats without a plan of their own, and their PRs (implemented 2026-11-01)

- **Intent.** Even when Claude Code writes no plan, the sheet should say what it was asked to do and where the work landed (its PRs).
- `[superseded 2026-11-01, see below]` **Turn plan.** A Claude Agent chat with no `agentPlan` showed one step per request it sent Claude Code ("Ask Claude Code: <first line>"), the last 8, with the newest active while Claude Code works and the rest done (`claudeAgentPlan.ts`, built in the renderer, never saved). Claude Code's own plan replaces it as soon as it writes one. Other chats are unchanged: no plan, no sheet. With the sheet showing, the PR card leaves CI to it, as it does for any plan.
- **Chips.** A PR, file or task link lands on the turn it came from. On Claude Code's own plan, the step it had in progress (`TodoWrite`'s `in_progress` item, or a `TaskUpdate` to `in_progress`, matched by title) is the step being worked.
- **PRs Claude Code opens.** `collectSessionPrUrls` now accepts Claude Code's `Bash` tool as well as Nekko's `bash`, and sets a heredoc body aside before its checks, since Claude Code passes `--body` as `"$(cat <<'EOF' ... EOF)"`. A batch around it (`&&`, `;`, `|`) is still refused. This also fixes the PR card and the "1 pull request" row on Claude Agent chats, which never saw those PRs before.

Verification: `claudeAgentPlan.test.ts`, `planStepLinks.test.ts` (turn steps, `TodoWrite`, `TaskCreate`/`TaskUpdate`), `packages/shared/src/pr.test.ts` (Claude Code's heredoc create, chained commands refused). Hidden, off-screen Electron captures (`claude-agent-plan-sandbox.cjs`) check that the sheet shows on a Claude Agent chat, the running turn is the folded line, and the PR chip sits on the turn that opened it. Not checked against a live Claude Code turn.

## Claude Code's plan rebuilt, and an activity plan instead of the turn plan (implemented 2026-11-01)

Issue: [#1468](https://github.com/nekko-labs/nekko-agent/issues/1468).

- **Intent.** Philip saw no plan on a Claude plan chat, and the fallback plan only restated each prompt as a row ("Ask Claude Code: nekko agent", since his prompts start with that line). In that chat Claude Code made 107 tool calls and never called `TodoWrite` or `TaskCreate` (in Claude Code 2.1 the task tools are deferred, so a headless turn often skips planning), and chats from before nekkod kept Claude Code's plan (#1401) never got one saved.
- **Claude Code's plan, rebuilt.** A Claude Agent chat with no `agentPlan` rebuilds Claude Code's own plan from the transcript's successful `TodoWrite`, `TaskCreate` and `TaskUpdate` calls, with the same ids, titles, statuses and notes nekkod keeps (`claudeCodeOwnPlan`).
- `[superseded 2026-11-04, see below]` **Activity plan.** Without any plan calls, the sheet shows the work loop of the latest request, read from Claude Code's tool calls (`claudeCodeActivityPlan`): **Send the request to Claude Code** (its first line as the note), then **Explore** "Look through the code" (`Read`, `Grep`, `Glob`, web reads, and `Bash` that is none of the below), **Build** "Make the changes" (`Edit`, `Write`, `git add/commit`), **Verify** "Check the work" (`Bash` tests, builds, lints, type checks, `gh pr checks`) and **Ship** "Open a pull request" (`gh pr create/merge`, `git push`). A phase is active while Claude Code's latest call is in it, done once it has calls, and pending ahead of it while Claude Code works. A finished turn keeps only the phases it touched. A request Claude Code only answered shows no plan. Notes count the calls ("82 reads and searches", "12 edits", "9 checks run").
- `[superseded 2026-11-04]` **Chips.** On the activity plan, a PR, file or task link lands on the phase of the call that produced it, so the PR Claude Code opened sits on Ship.
- **PRs Claude Code opens, continued.** Besides its heredoc body, `collectSessionPrUrls` now allows the shape Claude Code really runs: one leading `cd <dir> &&` (a plain or quoted path) and a trailing `2>&1` and/or `| tail -N` / `| head -N`, reading the URL from gh's last output line. Anything else chained (`cd a && cd b`, a second `&&` command, `| grep`, `$(...)` in the path) is still refused.

Verification: `claudeAgentPlan.test.ts` (phases by tool and command, the loop while working and after, no plan for an answer, the rebuilt task and todo plans), `planStepLinks.test.ts` (the PR on Ship), `packages/shared/src/pr.test.ts` (leading cd, trailing trim, warnings before the URL, chained commands refused). Run against Philip's real Claude Agent chats: the two that used `TaskCreate`/`TaskUpdate` now show those tasks, and the 2026-11-01 chat shows Send, Explore, Build, Verify and Ship with PR #1466 on Ship. Hidden, off-screen Electron captures (`claude-agent-plan-sandbox.cjs`) check the folded line is the current phase, five steps rather than one per prompt, and the PR chip on Ship. Not checked against a live Claude Code turn.

## One Verify step, and no placeholder plan (implemented 2026-11-04)

Issue: [#1671](https://github.com/nekko-labs/nekko-agent/issues/1671).

- **Intent.** Philip saw several Verify steps in one plan, and a verification chip under steps that were not checks (an Explore or Build step carrying "Verified on macOS"). Checks belong together, under one Verify step. And on a Claude plan chat the sheet showed the activity plan (Send the request, then Explore, Build, Verify and Ship, all pending), which read as a placeholder: with no real plan there should be no sheet.
- **Why Claude Agent chats had no plan.** Not a capture bug. Of Philip's 14 recent Claude Agent chats that used tools, 11 never called `TodoWrite` or `TaskCreate` (the chat in his screenshot: 60 tool calls, no plan calls). Headless Claude Code 2.1 rarely plans, and Nekko adds no prompt or flag to make it (see [Claude policy](../product/claude-policy.md)). When it does plan, nekkod keeps the plan and the sheet shows it, as before.
- **No placeholder plan.** A Claude Agent chat whose Claude Code wrote no plan shows no sheet; the activity plan is gone. Its PR still shows on the PR card under the chat, with CI, as on any chat without a plan, and sub-agents keep their floating chip.
- **One Verify step.** In the sheet (display only; the saved plan is unchanged), every Verify-kind step and every other step's verification report gather under a single Verify step, "Check the work". It sits where the last Verify step was (else before the first Ship step, else last). Its sub-bullets are each Verify step and each report, in plan order, each with its own mark, title, verification chip and detail line. Its status rolls up from the Verify steps (from the reports when the plan has none): working if any is, done when all are, else pending. Its folded-line chip is a failing, blocked or running report first, else the newest. The PRs, files, task links and sub-agents of the folded Verify steps land on it, and CI checks go under it.
- `[updated 2026-11-06]` Verification chips are gone from the sheet entirely: each sub-bullet's own mark shows its check. See [Sub-agents as a tree and plan checks on their bullets](../agents/subagent-tree-and-plan-check-marks.md).
- **No verification chips elsewhere.** A step that is not a check no longer shows a verification chip or the report's detail; its report is a sub-bullet of the Verify step.
- **Unchanged.** A plan with at most one Verify step and no reports on other steps draws as before. Loop kinds, passes, the folded line, step disclosure and chip placement are as described above.
- `[updated 2026-11-15]` **The iPhone matches today's desktop** ([#1672](https://github.com/nekko-labs/nekko-agent/issues/1672)): no activity plan (a Claude Agent chat without Claude Code's own plan shows no sheet, as `sheetPlan`) and no verification chips (the check is a mark on the step's bullet). It does not draw a "Check the work" group: #2007 made the list flat again. The phone's `AgentPlan.activityPlan` is deleted.

Verification: `planVerifyGroup.test.ts` (one Verify step left alone, several folded where the last was, reports moved off their steps, a Verify step made for reports before Ship, chips merged), `PlanSheet.test.tsx` (one Verify kind word, three sub-bullets, no chip on the Build row, CI under the Verify step), `claudeAgentPlan.test.ts` (no plan without plan calls). Hidden, off-screen Electron captures: `plan-sheet-sandbox.cjs` (both reports as sub-bullets of the one Verify step, CI under it) and `claude-agent-plan-sandbox.cjs` (no sheet before Claude Code plans and the PR card still shows; after a `TodoWrite`, its three steps with the PR on the step in progress). Not checked in a packaged build.

## On the iPhone (implemented 2026-11-01)

Issue: [#1474](https://github.com/nekko-labs/nekko-agent/issues/1474). The native iPhone app draws the same sheet behind its message box: the shape, folded line, open plan, loop kinds, passes, sub-agent, PR and task-link chips, a reported check as a mark on the step's bullet, and Claude Code's own plan on Claude Agent chats (no plan, no sheet). See [native iOS app](../phone/native-ios-app.md) for what differs on the phone (squeezed steps open on tap, PR chips show the CI rollup only, no file chips). Unit-tested on Linux (`PlanTests`); not yet run on a simulator or device.

## Exploring folds into Building (2026-11-04)

Implemented: published and saved plan steps with the legacy `explore` kind render as Build, and `update_plan` offers build, verify and ship. This does not restore the inferred Claude Code activity plan removed by #1673: when Claude Code has published no plan, the sheet stays absent. Verification grouping from #1673 is unchanged.

## Running delegates and explicit chip types

`[superseded 2026-11-06]` by live sub-agent cards along the bottom of the sheet, folded or open; see [Sub-agents as a tree and as live cards on the plan](../agents/subagent-tree-and-plan-check-marks.md). Was: the expanded plan keeps a Running row outside step disclosures, listing direct children reported active by live events or saved activeRun metadata. A child remains reachable when its originating step is completed or manually collapsed. The folded plan retains its subagent summary. No placeholder plan is created.

PR, CI, Task, File, Preview and Sub-agent chips use text prefixes so their purpose is visible without a tooltip. Verification chips retain their explicit state and device wording. Opening chips follows existing navigation; this adds no routing, provider, permission or network behavior.

Acceptance: inactive children and children of other parents do not enter the Running row; running children remain visible above collapsed steps; labels identify link types. Focused rendering regressions and isolated Electron evidence cover these behaviors. Live-provider delegation and packaged builds are not verified by fixtures.

## The conversation scrolls behind the plan (implemented 2026-11-06)

Issue: [#1666](https://github.com/nekko-labs/nekko-agent/issues/1666).

- **Intent.** The plan took a full-width row above the composer, so the transcript stopped at the plan's top edge and a tall plan squeezed the conversation. The conversation should keep scrolling behind the plan and the per-chat Nekko, as it already did behind the composer's top edge.
- **Behavior.** In a chat pane (the Agent tab and wall windows, `data-chat-surface="full"`) the plan floats over the foot of the transcript instead of taking a row. Its shape, width, shoulders and tuck under the composer are unchanged; it is clipped at the composer's top edge, so it never paints over the message box. Opening, folding or growing the plan no longer moves the transcript.
- **Reaching the last row.** The transcript's bottom padding follows the plan's height plus 16 px (`--chat-plan-clearance`, from a ResizeObserver on the plan; the composer column's children are watched for the plan mounting, never the editor's text), and never drops below the mascot's 68 px. The **Scroll to latest** pill sits just above the plan.
- **Unchanged.** The lone wall composer (`surface="composer"`) and archived chats have no floating plan; a clean-start chat and an open question still hide it.

Verification: hidden, off-screen, non-focusable Electron captures (`chat-visibility-sandbox.cjs` through `layout-evidence-integration.cjs`) check that the transcript's scroll area reaches the composer behind the plan, the padding clears the plan, and the plan's bottom meets the composer's top. Not checked in a packaged build or at narrow widths beyond the fixture.
## Flat list with related step details (implemented; #2007)

Issue: [#2007](https://github.com/nekko-labs/nekko-agent/issues/2007).

- **Intent.** Remove plan groupings and use a flat list, while keeping related information together.
- **One published step, one row.** Desktop and Local Web UI render the saved or rebuilt plan in its original order. Build/Verify/Ship labels are not drawn, including on the folded summary. Kinds remain saved metadata for the work loop; this is not a protocol or tool-schema change.
- **No automatic verification grouping.** Supersedes “One Verify step” above: no synthetic “Check the work” row, no moved reports, no duplicated report-title sub-bullets, and no merged PR/file/task/subagent links between checks. Multiple verification steps stay flat and progress counts the original steps.
- **Related details stay grouped under their own step.** Its disclosure contains its report detail (else note) and attached links, PRs, files, previews, subagents and CI. Existing disclosure defaults, per-step user choices, evidence safety, status marks, pass badges, live subagent cards and whole-plan folding are unchanged. CI remains on the last step carrying a report, else its PR’s step, else the current step. No custom group field, inferred title clustering or new nested plan model is introduced.
- **Scope.** Shared desktop/web renderer only. Native iOS/Android presentation is unchanged; parity would be a separate change.
- `[updated 2026-11-30]` **The phones follow** ([#2843](https://github.com/nekko-labs/nekko-agent/issues/2843)): the iPhone and Android plan sheets no longer draw the Build/Verify/Ship words, neither on the folded line nor before each step's title in the open plan, and a step's detail and chips sit under its title (no kind column to indent past). Kinds stay saved metadata. Checked by `CompactPlanTests` on the iOS 27.2 simulator and `PlanSheetDeviceTest` on an API 37 emulator (no "Verify" text with the plan open); not on physical phones.

Verification: focused `PlanSheet.test.tsx`, `PlanRail.test.tsx`, `planStepLinks.test.ts` and `claudeAgentPlan.test.ts` cover original order/progress, report marks, per-check link ownership, folded summary and preserved disclosures. `plan-sheet-sandbox.cjs` covers hidden Electron screenshots at 1440×900 and the standalone composer at 390×844, step click/Enter, chip placement, ripple/reduced motion and interruption. Packaged builds, a live provider and native mobile apps are not verified by these fixtures.

## Live status on PR and task chips, and an Agents label (implemented; #2089)

Issue: [#2089](https://github.com/nekko-labs/nekko-agent/issues/2089).

- **Intent.** Philip: task and PR chips had no pull request glyph, and a grey task chip looked like a draft whatever its real state. The sub-agent cards needed a heading and icon on their left.
- **PR chips.** Each wears the Gentleface pull request glyph for its state (open, draft, merged, closed), the same glyphs every PR chip in the app now uses. Its hue is the live status: an open PR takes its CI's colour (failing red, running amber, passing green), an open PR without CI green and a draft grey, merged purple, closed red. The words are unchanged ("PR #2031 · Open · CI failing").
- **GitHub issue task chips.** The chip reads the issue's live state through the same cached, minute-long read as a PR (`pr:info`; gh first, the REST API as fallback) and wears GitHub's glyph and colour: open green, closed as completed purple ("Done"), closed as not planned grey. Until the state is read, and for every other tracker (Linear, Jira, Trello, Asana, ClickUp, Todoist), the chip keeps the grey tag.
- **Agents label.** The sub-agent card row leads with "Agents" beside the Gentleface bots icon. It stays at the left edge while the cards scroll sideways.
- **Scope.** Desktop and Local Web UI. The phone apps' plan sheets are unchanged.

Verification: `PlanSheet.test.tsx` (issue glyphs and colours, the Agents label leading the cards), the `nekko-workspace` unit test for the issue read (gh and REST shapes, not-planned), and hidden, off-screen Electron captures (`plan-chip-status-sandbox.cjs`: the three issue states, the PR glyph on an open PR with failing CI, the label left of the first card, folded and open). Not checked against a live GitHub read in the app or in a packaged build.

## Compact title rows and inline chip overflow (#3123)

Status: implemented in the shared desktop / Local Web UI renderer; verification is recorded in the linked PR. Native iOS and Android presentation is unchanged.

- **Intent.** Keep plans easy to scan: remove row subtext, put related chips to the right of the task title, and reveal only the overflow on demand.
- **One title line.** All step statuses use the same compact row. Notes and verification details no longer render as subtext, even when expanded. Saved plan metadata is unchanged. A reported check keeps its status, device, freshness and detail on the leading mark tooltip; safe evidence links still open from that mark.
- **Whole chips that fit.** Chips follow the title in their existing ownership and order (task, sub-agent, PR, CI, file/preview). Fit uses actual chip widths, gaps, the available row width and space for the count control, not a fixed number of chips. The title keeps priority and truncates with its full text available in the tooltip. The folded current-task summary uses the same inline treatment.
- **Overflow disclosure.** A +N chip counts only the chips that do not fit. Clicking it or using Enter/Space reveals those chips beneath that row; the count changes to minus N to fold them back. Other rows stay closed, regardless of their status. Hovering reveals nothing. The disclosure exposes aria-expanded and aria-controls, and clipped measurement chips are inert and hidden from assistive technology. Resizing and changing chip labels recompute fit. Expanded chips wrap within the row at narrow widths, including folded/unfolded or split-pane web layouts.
- **Unchanged boundaries.** No new reads, network requests, tool behavior or permissions. Existing chip navigation/actions, evidence validation, progress counts, original step order, pass labels, and bottom sub-agent cards remain. Native phone parity is outside this shared-renderer change.

Supersedes the note/detail line and default per-step disclosure rules above. Acceptance: no row subtext; chips inline when space permits; accurate overflow count including individual CI chips; isolated per-row expansion with keyboard and mouse; no horizontal overflow; remeasure after resizing; safe evidence and chip actions remain reachable. Focused unit tests and a hidden, isolated Electron journey cover this scope. Packaged builds, live providers and native phone apps are not covered by the synthetic fixture.

## Compact plan display (2026-11-27, #3542)

This supersedes the whole-plan default and current-step-only fold described above. Desktop, Local Web UI, iOS and Android start in **Balanced**, showing at most three unfinished steps: active work first, then pending work in published order. As steps finish, the next steps take their place. If none is active, start with the first pending step.

`[superseded 2026-11-27 on desktop and Local Web UI, see Timeline below]` Finished and skipped steps share a closed **Completed (N)** disclosure. Opening it reveals their marks, links and results in published order. It remains available when all steps finish. Tap the Completed label itself; it has no separate caret. The card meets the composer with curved shoulders and leaves room for a mascot only when it is perched there. The sliders button immediately before progress uses the plan chevron’s size and ink. The sliders button and **Settings → Appearance → Plan display** offer the same four choices: **Show full plan**, **Balanced · 3 rows (default)**, **Show 1 row** or **Hide entirely**. Full lists all unfinished steps in order; hidden removes the sheet, not the underlying plan. The chevron temporarily toggles full and compact without changing the saved preference; a full default temporarily minimizes to Balanced. Phones store their preference locally.

## The plan as a timeline (2026-11-27)

Supersedes the Balanced rows and the **Completed (N)** disclosure above, on desktop and the Local Web UI. iOS and Android are unchanged.

- **Intent.** Philip: show the plan as a series of dots on a timeline line, one per step, each showing its status. Hovering a step shows its detail; expanding the plan shows every step's detail, with the line turning to run down the left.
- **Folded.** Every step is a dot on one horizontal line, in published order, spread across the sheet. Each dot carries the step's status mark: a dotted ring while pending, the green rocket while building, a check when done (paused bars, failed, blocked and a struck ring for skipped as before). The line fills in the success colour up to the last finished or skipped step. Under the dots, the step being worked keeps its one title row with its chips (PRs, CI, task links, files), so results stay one click away.
- **Hovering a dot** (or focusing it from the keyboard) shows a card above it: "Step 3 of 5 · Working" (a reported check names the status, such as "Verified on macOS"), the full title, the pass when it is 2 or more, and the check's detail or the agent's note. The card follows the pointer from dot to dot without replaying its entrance. Clicking a dot opens the plan and brings that step into view.
- **Open.** Every step in published order, each a title row with its inline chips to the right of the line, which now runs down the left edge through every mark. The mark keeps its tooltip and opens safe evidence.
- **The line connects every mark.** Open, the rows sit 8 px apart so the line reads between each pair of marks; only the glyph's own disc is cut out of it. The line is laid once the switch lands, never from marks still in flight (measuring mid-flight had left it a few pixels long, so the open plan showed marks with no line between them).
- **The switch.** Opening moves every dot from its place on the horizontal line to its place in the column, and the line turns 90 degrees about its first dot while it stretches or shrinks to its new length (280 ms, `--ease-out`). The step rows follow fast from the left: 16 px, 160 ms, staggered 18 ms apart after a 90 ms lead. On fold, the timeline turns flat while the card holds its height (190 ms), then the card eases down to its folded height (150 ms). Both stages start and end gently. Reduced motion skips the held height and keeps only fades.
- **The Plan bar (#3582).** Click anywhere in the bar, including the label, progress count and chevron, or focus the disclosure and press Enter or Space. The sliders remain a separate control; the bar only toggles the current card and never changes the saved display preference.
- **Plan display.** The four choices keep their saved values with new names: **Show full plan** (starts open), **Timeline and current step (default)**, **Timeline only** (the dots without the current step's row) and **Hide entirely**.
- **Unchanged.** Progress count, the sliders and chevron, chip ownership and actions, per-row chip overflow, live sub-agent cards, passes and the sheet's shape.

Verification: `PlanRail.test.tsx` (one dot per step in order with its status, the current row folded, every step and mark open, the line fill), `PlanSheet.test.tsx` (published order when open). Hidden, off-screen, non-focusable Electron captures (`plan-timeline-sandbox.cjs`): dots on the line, fill to the last finished step, the hover card's words and placement, the line upright through each mark when open with rows to its right, the turn and slide keyframes, folding back, opening from a dot, reduced motion fades only, light theme and 390 px with no sideways scroll, the line spanning first to last mark folded and open and crossing every gap, and the rocket, dotted ring and check on the right steps; `plan-sheet-sandbox.cjs` still passes with the plan open. Not checked in a packaged build.

### Horizontal timeline on phones (#4532)

On iOS and Android, the folded plan shows the desktop-style horizontal timeline above the composer, replacing the upcoming rows and folded Completed disclosure. One tappable mark per step, in published order, uses the existing native status glyph (including reported checks and paused work). The line reaches from the first to the last mark and fills in the success colour through the last done or skipped step. Long plans scroll sideways rather than shrinking the stops below a finger target. A single step has a mark without a line. Completed plans still show their timeline when folded.

Tap the header to open the plan as before, or tap a stop to bring its step into view. Selecting a completed or skipped stop also reveals its row and details in the existing Completed group. Screen readers get the step's position, title, status and action. The unfolded phone layout, notes, and link actions are otherwise unchanged; a timeline stop itself never opens an external link.

The four saved preference values are unchanged: **Show full plan**, **Timeline and current step (default)**, **Timeline only**, and **Hide entirely**. Both folded modes keep progress and action chips; only the default shows the current title and pass. Opening or folding the bar does not change the preference. No new reads, permissions, telemetry or plan-protocol changes. Implemented in both native clients; verification is tracked in the linked PR. Physical phones are not verified.

### The plan is a line at the end of the chat, on phones (2026-12-27, #5950)

Design: nekko-brain `nekko-designs/phone-plan-in-chat-design-v3.html` (v2 was the first line in the chat, without the working step or Done). `[implemented on iPhone and Android; supersedes the phone sheet and timeline sections above ("On the iPhone", "Horizontal timeline on phones"); the desktop and Local Web UI keep their sheet]`

**Intent.** The sheet behind the message box ate vertical space, most of all with the keyboard up. On the phones the plan moves into the transcript, where it scrolls with the chat, and says what is being worked on and when it is done, without repeating what another line says.

**Behavior.**
- The plan is the last item of the transcript, after the activity row and the streaming reply. Nothing about it sits above the message box, and the bottom bar is as tall as without a plan.
- Folded, it is one row, at least 44pt (48dp) tall: the word "Plan" in `--ink-soft`, then one short rounded line per step filling the rest of the width (3pt tall, 4pt apart, 6pt at the narrowest), then a faint chevron. A done (or skipped) step's line is `--success`; every other step's line is the line/track token. There is no count. A longer plan only makes the lines shorter.
- Tapping the row unfolds the whole step list beneath it (200 ms ease-out; reduced motion skips the animation), one step per row in plan order: a check in `--success` for a done step, a ring in `--ink-faint` for every other, and a done step's title in `--ink-soft`. A skipped step's title is struck through. Tapping again folds it. If the reader was at the end of the chat, unfolding and folding keep the chat at its end.
- **While a turn runs** (2026-12-30), the line of each step the agent marked active is `--accent` and breathes in opacity over the track (1.6s, in step with the status words' sweep), and the first of them is named under the row with the activity sweep. Only a step marked active counts: a pending one is never guessed at, and then the row has no name and the chat's own "Working…" line stays. Unfolded, the list marks the step with an `--accent` dot instead. The name replaces the iPhone's standalone "Working…" line; the folded steps line above the reply stays, since it opens the steps.
- **While the turn waits** on an answer or an approval, is compacting, or the computer is out of touch, the line and the name stay but rest. With no turn running (a stopped or failed reply included), an active step reads as not done and nothing moves.
- **When the last reply finished well** (the saved ending behind the reply's own [Done](../phone/ios-turn-details.md): complete and not interrupted, with no error), a check and **Done** in `--success` sit on the row beside the lines, and that reply's closing line keeps its measurements but leaves Done out, so it is said once. It is about the reply, not the plan: Done can sit beside a plan with steps left. The next prompt takes it away. At the iPhone's accessibility text sizes it takes its own line under the row. With the plan hidden or absent, Done stays on the reply.
- Reduced motion shows the accent line still. The iPhone's pulse draws at most 15 times a second and stops in the background.
- When every step is done the row stays at the end of the chat with every line green.
- The row is a button labelled "Plan, 1 of 3 steps done", then "In progress: <step>" or "Done", with its expanded or collapsed state; each list row reads its title and whether it is in progress or done.
- **Plan display** setting: **Hide entirely** draws no row; **Unfolded** starts with the list open; **Folded (default)** starts folded. Tapping never changes the saved setting. The old saved value "one" (timeline only) reads as Folded.
- Same plan as before: the chat's `agentPlan`, or Claude Code's own plan rebuilt from its to-do calls, and none when there is none. No new reads, permissions or telemetry; the plan protocol and the desktop are unchanged.

**Dropped from the phones** (the plain list has no place for them): the pass label, the progress count, the sliders menu beside the plan (the setting stays in Settings), PR, sub-agent, task-link and file chips on steps, a step's note, finished steps that open and fold on their own and the "Completed (N)" group, tapping a stop to jump to a step, a reported check's bullet (X, warning, sun-burst) and its evidence link, and the sheet's shoulders and rise-in. The chat's PRs and sub-agents are still reachable from the PR chip and the sub-agent rows.

**Verification.** iPhone: `CompactPlanTests` (folded label and state, no step titles folded with no turn running, whole list in order, fold again, the three display settings, a running turn's named step, Done said once) and `PlanLineEvidenceTests` (before and after, folded, opened, keyboard up). Android: `PlanSheetDeviceTest` and `PlanPulseDeviceTest` (instrumented; the pulse moves only while a turn runs). Both: `PlanTests` / `AgentPlanTest` for the states. See the PR for what was and was not run.

