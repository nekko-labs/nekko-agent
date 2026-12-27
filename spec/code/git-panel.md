---
title: "Git panel: your open PRs across repos, quick merge, comments and branch cleanup"
area: code
---

# Git panel

Issue [#4240](https://github.com/nekko-labs/nekko-agent/issues/4240). Design options: [`nekko-designs/git-panel-design.html`](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/git-panel-design.html) (E, the Git page, is built; the dock monitor shipped as A and became C1 with the C3 scope menu on 2026-12-13, issue [#4850](https://github.com/nekko-labs/nekko-agent/issues/4850)).

**User intent (Philip, 2026-12-06).** A Git panel for GitHub and GitLab that shows all my open PRs and their CI status, with quick options for merging, viewing comments and replying, adding comments, and merging with the admin option. It also shows branch counts and worktree counts in the cloud and on this computer, and how many could be cleaned up, checked in the background. It shows all repos by default, with a switch per org and a dropdown for the repository. Build it as a monitor in the side dock and as a full Git page. With nothing connected, show an empty state with an illustration and a way to connect a provider, with a card for every Git host, including one that is not listed.

## Where it shows

- **Refresh from the monitor** (#5269): the Git monitor shows the last PR check time and a refresh button like Utilization. It requests fresh host data without changing scope or clearing the list. While reading, the button is disabled. A failed read shows an error and allows retry.

- **Git monitor** in the Monitors dock (`git`, after Budget; on by default; removable and minimizable like the others). With nothing connected it is one line and a Connect link to the Git page.
- **The monitor stays short** `[implemented 2026-12-13, #4850; jsdom tests; hidden-window fixture captures, dark and light]`. Philip, 2026-12-13: "the whole monitor is just toggles that are the least relevant content to the user." Its first line is two counts (*need you*, *ready*) and the scope button ("All repos", the picked repository, or "3 of 7 orgs"), which truncates rather than wrapping. Then *Needs you* and *Ready to merge* rows, four per group and **Show N more** in place. *Waiting* is one line with its count that opens its rows. Cleanup is one line: "N can go · x branches, y worktrees" and **Review**, or the check's progress, or "Nothing to clean up" and **Check again**; the full counts are in its tooltip.
- **Git page** in the nav (`git`, right under Library for everyone since 2026-12-06: the default order, and a rail order someone saved earlier gets the same move once, `navOrderVersion` 2), lazy-loaded off the entry chunk. The dock loads its monitor lazily too, so the Agents page paints before either is fetched.
- Both read one store, so the list read for one shows in the other, and an action in one updates both.

## What it shows `[implemented 2026-12-06; renderer unit and jsdom tests; hidden-window fixture captures, dark and light, wide and narrow]`

- **Every open PR (GitHub) and merge request (GitLab) you authored**, across every repository the connected accounts reach, read on open, every minute while the window is visible, and again when a Git connector connects or disconnects.
- **Grouped by what it needs**: *Needs you* (a failing check, changes requested, an open review thread, or a conflict), *Ready to merge* (not a draft, checks passed or none, no review missing, not blocked), *Waiting* (checks running, a review required, a draft). Newest first in each group.
- **Each row**: our status glyph (failing, needs you, running, passed, draft), the title, and one line with the repository, `#n` or `!n`, and the one reason it sits where it does ("1 check failing · changes requested", "checks 7/12", "needs a review").
- **Scope**: all repositories by default. A switch per org (shown when there is more than one) and a repository list with each repository's open count. On the Git page they sit in the header; in the monitor they open from the scope button as one menu: the org switches with their open counts, a repository search when there are more than six, then **All repos** and each repository (with its owner when more than one org is on, so two `app` repositories are told apart). Switching off the org of the picked repository clears the pick. The scope is kept on this computer (`nekko.gitPanel.scope`).

## Acting on a PR `[implemented 2026-12-06; renderer tests with a mocked engine]`

- **Merge** is a separate dropdown with the repository’s allowed merge methods. If the connected account cannot merge, or the PR has not met the host’s conditions, methods are disabled and explain why on focus/hover and in the menu. Unknown merge permission or readiness does not enable merging. Auto-merge appears only for a supported repository and a permitted account; it does not replace the normal action.
- **Open in GitHub**, **Open in GitLab**, and other providers use their own marks and labels. Local Web uses a normal new-tab link. Desktop routes the link through its foreground window to the default browser with activation requested; the browser and OS decide whether to reuse a window. Windows foreground/tab reuse has not been verified with a live browser.
- **Merge as admin** shows only when the account may bypass the branch rules on that PR (GitHub `viewerCanMergeAsAdmin`; never on GitLab), and asks once, naming the base branch and what it skips. The engine refuses an admin merge a fresh read does not allow.
- **On the Git page**, ready PRs can be picked and merged together with their default methods.
- **Comments**: pressing a row opens it in place. **Add a comment** focuses the conversation editor, and **Resolve open comments** focuses the first permitted thread-resolution action. The view shows open review threads first (file and line, the last diff lines, every comment), the conversation, then resolved threads behind a disclosure. Reply in a thread, resolve or reopen it, and add a comment to the PR. Enter sends, Shift+Enter is a new line.
- The merge menu floats in the page body, so a scrolling monitor or column never clips it.

## Send to agent `[implemented 2026-12-06; renderer unit tests with a mocked engine; not yet tried on a real chat]`

Issue [#4258](https://github.com/nekko-labs/nekko-agent/issues/4258). In an opened PR row:

- **Failing checks** load on demand (`pr:checks`): each failing check has its name, **Log**, and **Send to agent**. Passing checks are not listed.
- **Open review threads** have **Send to agent** beside Resolve.
- **Resolve conflicts with an agent** appears on a conflicted PR. It sends the PR link and head/base branches using the existing chat routing; the prompt asks to resolve conflicts, not merge the PR.

**Where it goes** (`sendTarget`): the chat that opened the PR (its `prUrls`), else the chat whose worktree is on the PR's head branch, else a **new chat** in the project folder whose repository is the PR's (matched without case). Never another repository's folder: with no such folder the button is disabled and says why. The button names the target: "Send to <chat>" or "Start a chat".

**How it is sent**: a running chat gets it **queued** for its next step (never interrupted); an idle chat, or the new chat, gets it **sent** at once and comes into view. A new chat's message starts with the PR's branch to work on. The context is the check's name, workflow, result and log link, or the thread's file:line, last diff lines and comments, plus the PR and branch. A queued send offers **Open chat** in its toast; the item then reads **Sent**.

## Cleanup check `[UI implemented 2026-12-06; engine in the same change]`

- Runs in the background when a Git surface first shows, over the Git repositories among the project folders (worktrees of one repository counted once), and fills in repository by repository; a failing repository says why and never blocks the rest.
- **Counts**: branches on the host (remote-tracking refs after a prune) and on this computer; linked worktrees on this computer and on connected computers and cloud machines (summed from their `gitPanel:worktreesByRepo` channel); how many can go.
- **What can go**: branches merged (their PR merged, or merged by ancestry), branches whose upstream is gone, branches with no commits in 30 days (offered, never preselected), and worktrees that are idle and clean or whose branch merged. Never the default branch, a checked-out branch or a branch with an open PR; those are **kept**, with the reason.
- **Review** groups what can go by kind and reason, with the safe groups checked; each group opens to its items. **Delete** re-checks each item, removes it, and offers **Undo** in a toast (branches are recreated at their commit; a removed worktree comes back when its branch still exists). Connected computers and cloud machines are shown informational in the review (cleanup there goes through that computer, never from here). An offline computer is shown as such, never as zero.
- **A folder's own git configuration runs nothing by being looked at** `[implemented 2026-12-25]`: status, changes, history and the hygiene check (here and on project cards) override what a repository's own configuration would start (`core.fsmonitor`, filters, hooks, signature programs), and do not look for edits inside submodules. The background fetch skips a repository that sets its own SSH command, credential helper or upload program. Commit, stage, switch and push keep the repository's hooks and filters.
- **Remote worktrees** (`gitPanel:worktreesByRepo`): a new read-only channel in `COMPUTER_ACCESS.read` (not callable by phones). Paired computers query it in parallel (10 s timeout each) during the hygiene check; repos are matched by normalised remote URL (`git@github.com:org/repo.git` and `https://github.com/org/repo.git` both yield `github.com/org/repo`).

## Connect step `[updated 2026-12-06; PR #4260 adds GHE, Gitea, Forgejo, Bitbucket, Azure]`

- With no Git host connected, the Git page shows an illustration (two branches meeting at a merge, with Nekko on it, drawn in theme tokens), one line on what the page does, and a live connect tile per host.
- All seven hosts connect through `useConnectorSetup` (the same shared component the Connectors page uses):
  - **GitHub** -- `gh` CLI one-click or PAT; no extra fields.
  - **GitLab** -- PAT; optional `site` field for self-managed GitLab.
  - **GitHub Enterprise Server (GHE)** -- PAT; `site` field (instance URL) shown early before the token. Icon reuses GitHub's mark (Lobe Icons MIT).
  - **Gitea** -- PAT; `site` field shown early. Simple Icons CC0 mark.
  - **Forgejo** -- PAT; `site` field shown early. Simple Icons CC0 mark.
  - **Bitbucket Cloud** -- Bitbucket app password; `workspace` field. Simple Icons CC0 mark.
  - **Azure DevOps (Azure Repos)** -- PAT; `orgUrl` field shown early. Neutral generic diamond mark drawn in theme tokens (no Microsoft trademark used).
- **Another host** tile at the bottom for anything not listed; no data is sent by the app.
- Design note: GHE is a separate `ConnectorKind` (`'ghe'`) rather than `'github'` with a site, because a user can connect both GitHub.com and a GHE instance simultaneously, and the validation URL differs.

## Live verification on GitHub `[2026-12-06, #4256]`

Run through the real `nekkod` against a private throwaway repository (`nekko-labs/git-panel-sandbox`, deleted afterwards) with a real account, and the real Git page in the Local Web UI on the same data:

- **Listing**: every open PR the account authored (31 across repositories), CI rollups, review state, open threads, merge methods and the repository's default method, `viewerCanMergeAsAdmin` before and after branch protection.
- **Threads**: a review thread with its diff lines, a reply, a new conversation comment, resolve.
- **Merge**: squash now, merge commit now, **Merge as admin** past a required review, and **auto-merge** (listed afterwards as merging itself).
- **Cleanup**: merged and gone local branches found, branches heading open PRs kept, a merged branch on GitHub found; delete, then **Undo** brought every one back, local branches with their upstream and the GitHub branch at its commit.
- Found and fixed by the run: the threads query asked for `diffHunk` on review threads (GitHub rejected the whole query, so no thread loaded); a commit with no checks was called passing; an environment token was reported as a connector; Undo lost a branch's upstream; the page header counted repositories outside the current scope.
- **Not live-verified**: GitLab and the other hosts (no accounts here; see their sections), worktree cleanup on this computer (needs a worktree idle for 3 days), and Send to agent on a real chat.

## Privacy and security

- Reads and writes go to the hosts the person connected, with the connector token, the `gh` CLI's own sign-in, or `GH_TOKEN`/`GITHUB_TOKEN`; tokens never reach the renderer or an error message.
- The phone cannot call the `gitPanel:*` channels (fail closed; not in any phone access class).
- Cleanup only deletes what the person checked in the review, re-checks each item first, and never touches uncommitted work.

## Not yet

- Live verification against a real GitLab account.
- Live Docker integration tests for Gitea and Forgejo: test containers were not running at build time; the engine code exists and unit tests pass.
- Bitbucket thread/comment API (not supported yet, the merge action works; threads return empty).
- Azure DevOps thread/comment API (same, merge action works; threads return empty).
- End-to-end test: two daemons in isolated dirs querying each other's `gitPanel:worktreesByRepo`.
