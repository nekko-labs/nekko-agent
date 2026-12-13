# Storage

**Settings → Storage** shows where Nekko Agent's disk space goes on this computer and in Nekko Cloud, and offers the cleanup that is safe for each kind of data.

## This computer

One bar shows the whole disk: what Nekko keeps, what other apps and files use, and what is free. Below it, one row per kind of data, largest first, each with its size:

| Row | What it holds | Cleanup |
| --- | --- | --- |
| Agent worktrees | Every extra checkout of your projects' repositories, made by chats or by agents running `git worktree add`, and how much of that is build output (`node_modules`, `target` and the like). | **Review idle worktrees…** and **See all** (Settings → Tools → Git management). |
| CI runner images | The macOS and Linux images your [CI runners](ci-runners.md) use, and any old image they no longer use. | **Review images…**: remove an unused image, one at a time. |
| Models | Downloaded models and their runtimes. | **Open Models**, to remove a model on its own. Never cleaned in bulk. |
| App caches | The desktop app's browser caches. | **Clear caches…** Desktop app only. |
| Chat history | Your chats, their command logs and pictures. | The range cleanup that used to be under General. |
| Other Nekko data | Settings, logs, backups and usage. | None. |

Measuring runs in the background and never holds up the app: the page opens with the last result, a row still being measured says *Measuring…*, and **Measure again** starts a fresh count.

### Review idle worktrees

The scan shows its progress. **Cancel** stops it; leaving Storage does not interrupt an in-flight scan in the same window. Open the review again to resume it, or use **Scan again** to check for changes.

**Keep**, **Pin** (keeps the row at the top), and **Snooze 7 days** exclude that checkout from selection. Clear the decision in the row to make it selectable again. The current app profile remembers these choices, the merge-status filter, the new-or-changed filter and the list scroll position locally. Choose **Mark current scan reviewed** to set the comparison point for **New or changed only**. **PR merged** and **Pushed only** are separate filters: a pushed checkout is not necessarily merged. Select and deselect affect only shown rows, and hidden selections are not included in removal.

**Review removal…** shows the specific folders and estimated size. Confirm **Remove** to run a fresh check. If any selected checkout changed or is no longer eligible, nothing is removed from that batch and the updated list is shown. A selection is remembered only when the daemon supplies a checkout identity; older daemons require a fresh selection when reopened and cannot distinguish otherwise identical checkouts recreated at the same path. Every removal still gets the daemon's own safety check:

- it has no uncommitted changes, untracked files included;
- it isn't locked and no running chat uses it;
- no program is working inside it;
- nothing happened in it for 3 days;
- every commit in it is on a remote, or its branch's pull request merged.

The branch is always kept, so you can check it out again later. Only the folder goes.

## Nekko Cloud

On Pro (5 GB) and Enterprise (20 GB), a second bar shows your plan's storage split into synced chats, Library files, kept revisions (old versions of Library files, held for 30 days) and shares. Manage them from **Library** and **Sync settings**. Syncing keeps a copy in Nekko Cloud; it doesn't free space on this computer.

## When the disk runs low

When less than 20 GB is free on the disk Nekko's data lives on, a quiet line at the top of the window says so and links to Storage. Under 5 GB it turns to a warning. **Not now** hides it for a day, or until another 5 GB is used.

## Never deleted by cleanup

Cleanup on this page never removes models, Library files, prompts, evidence, commits or branches, and every cleanup shows what goes and how much it frees before you confirm.

The phone apps don't show this page; freeing space on a computer is done at that computer. The Local Web UI shows the same page without App caches.

## Storage audit chat

**Run storage audit** starts a folderless chat with the selected model. Claude Code requires a workspace, so choose another provider for this folderless audit. Its first turn receives category sizes, available disk space and counts of protected and unused Nekko runner images. It has no tools that can act. It does not inspect external VM libraries or treat similarly sized images as duplicates. To clean up, review the items in Settings → Storage and confirm separately.

Once at least 15 clean, unlocked worktrees have been unused for **more than seven days** and their current commits are confirmed merged, Nekko also offers the audit at the top of the window. It checks the recorded remote default branch or the exact head of a merged PR. A pushed feature branch alone does not count; unavailable merge proof is skipped. **Not now** snoozes this reminder for a week. The manual audit remains available.
