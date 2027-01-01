# Storage

**Settings → Account → Storage** shows where Nekko Agent's disk space goes on this computer and in Nekko Cloud, and offers the cleanup that is safe for each kind of data.

## This computer

One bar shows the whole disk: what Nekko keeps, what other apps and files use, and what is free. Below it, one row per kind of data, largest first, each with its size:

| Row | What it holds | Cleanup |
| --- | --- | --- |
| Agent worktrees | Every extra checkout of your projects' repositories, made by chats or by agents running `git worktree add`, and how much of that is build output (`node_modules`, `target` and the like). | **Clean build output…** (macOS), **Review idle worktrees…** and **See all** (Settings → Git → Worktrees). |
| CI runner images | The macOS and Linux images your [CI runners](ci-runners.md) use, and any old image they no longer use. | **Review images…**: remove an unused image, one at a time. |
| Models | Downloaded models and their runtimes. | **Open Models**, to remove a model on its own. Never cleaned in bulk. |
| App caches | The desktop app's browser caches. | **Clear caches…** Desktop app only. |
| Chat history | Your chats, their command logs and pictures. | The range cleanup that used to be under General. |
| Other Nekko data | Settings, plugins and what they saved, logs, backups and usage. | None. |

Measuring runs in the background and never holds up the app: the page opens with the last result, a row still being measured says *Measuring…*, and **Measure again** starts a fresh count.

### Clean build output without removing a checkout

On a macOS host, choose **Clean build output…** on the **Agent worktrees** row. Pick one checkout, review the path and estimated space, then confirm. Storage shows the result and measures again if any cache files were removed. **Cancel** changes nothing. Your checkout, branch, source changes and evidence remain in place. The next Rust build that needs the cache may take longer.

This only offers recognized Rust incremental cache files in `target/debug/incremental` within linked worktrees of configured Git projects. It does not clear `target` itself, dependencies, other profiles or custom output directories. Tracked or unrecognized output, symlinks, locked or active checkouts, and unavailable process information are refused. Shared Rust object files are left in place and do not count toward the estimate; other hard-linked files cause the checkout to be refused. A preview expires after two minutes or is replaced by a newer one; if the cache or Git state changed, check again. No cleanup runs automatically.

### Review idle worktrees

The scan shows its progress. **Cancel** stops it; leaving Storage does not interrupt an in-flight scan in the same window. Open the review again to resume it, or use **Scan again** to check for changes.

**Keep**, **Pin** (keeps the row at the top), and **Snooze 7 days** exclude that checkout from selection. Clear the decision in the row to make it selectable again. The current app profile remembers these choices, the merge-status filter, the new-or-changed filter and the list scroll position locally. Choose **Mark current scan reviewed** to set the comparison point for **New or changed only**. **PR merged** and **Pushed only** are separate filters: a pushed checkout is not necessarily merged. Select and deselect affect only shown rows, and hidden selections are not included in removal.

**Review removal…** shows the specific folders and estimated size. Confirm **Remove** to run a fresh check. If any selected checkout changed or is no longer eligible, nothing is removed from that batch and the updated list is shown. A selection is remembered only when the daemon supplies a checkout identity; older daemons require a fresh selection when reopened and cannot distinguish otherwise identical checkouts recreated at the same path. Each confirmed checkout with an identity sends that same identity to the daemon. The daemon checks it again before removal and keeps a checkout that changed while earlier rows were being processed. Older daemons still get paths only. This is a recheck, not an atomic filesystem operation. Every removal still gets the daemon's own safety check:

- it has no uncommitted changes, untracked files included;
- it isn't locked and no running chat uses it;
- no program is working inside it;
- nothing happened in it for 3 days;
- every commit in it is on a remote, or its branch's pull request merged.

The branch is always kept, so you can check it out again later. Only the folder goes.

You can keep chatting after cleanup. When a project tool needs files, Nekko uses a new checkout and branch for follow-up work. Open a new pull request for those changes. If the old branch still has commits outside the current checkout, the new branch starts there. Claude Code and other external agents need the folder at launch. Stacked pull requests keep their original branch requirements.

### About worktree measurements

Automatic measurements can reuse recent sizes for unchanged-looking worktrees in the current profile. For example, a build that grows an existing file deep inside `target` may not show up straight away. Use **Measure again** to walk every current worktree. Size estimates don't decide what can safely be removed: the daemon checks the checkout again before deleting anything.

## Developer tools

Under Nekko's rows, **Developer tools** shows what Docker and package managers keep on this computer. It isn't Nekko's data, so the bar counts it under other apps and files, and each one is cleaned with its own tool after you confirm. These are not the [daemon-owned caches used by the managed worktree pilot](hub/projects-and-dependencies.md#storage-and-cleanup).

| Row | What it shows | Cleanup |
| --- | --- | --- |
| Docker | How much Docker holds (images, containers, volumes, build cache) and, with Docker Desktop, how much its disk image takes. | **Review…** removes one kind of unused data at a time with Docker's own prune. Unused volumes are never removed unless you pick them: they can hold databases and model files. **Compact…** (Windows) shrinks Docker Desktop's disk image when it is much larger than what Docker holds. |
| npm cache, pnpm store, uv cache, pip cache | Packages these tools downloaded. Shown only when the folder exists. | **Clean…** runs the tool's own command (`npm cache clean --force`, `pnpm store prune`, `uv cache clean`, `pip cache purge`). The tool downloads packages again when a project needs them. |

On Windows, Docker Desktop's disk image grows as containers and builds write to it and never shrinks by itself, even after you delete images and volumes. **Compact…** stops Docker Desktop and WSL, compacts the image (Windows asks for permission) and starts Docker again; nothing inside Docker is removed. It is refused while another WSL distribution, such as Ubuntu, is running: close it first. On macOS and Linux, Docker gives this space back by itself, so there is nothing to compact.

## Where agents keep temporary files

Commands a chat runs, Claude Code and other agent apps keep their temporary files in that chat's own folder inside Nekko's data folder (`scratch/tmp/<chat>`) instead of the system temp folder. Storage counts it under **Other Nekko data**, and it is removed with the chat.

## Made by agents outside Nekko

Agents sometimes make things outside Nekko's folder: a clone in your temp folder, a Docker volume to cache builds, an image they built. **Look through chats** reads the commands your chats ran (each chat keeps a log of them on this computer; nothing is sent anywhere) and lists what they made that is still here, largest first. Each row names the chat that made or used it, which you can open, and whether it is still in use: written in the last 3 days, used by a container, or its chat ran this week.

**Remove…** is offered only for Docker data and folders in the system temp folder that nothing is using. Other folders, such as a clone in your code folder, are only shown, because they may be your own projects.

## Nekko Cloud

On Pro (5 GB) and Enterprise (20 GB), a second bar shows your plan's storage split into synced chats, Library files, kept revisions (old versions of Library files, held for 30 days) and shares. Manage them from **Library** and **Sync settings**. Syncing keeps a copy in Nekko Cloud; it doesn't free space on this computer.

## When the disk runs low

When less than 20 GB is free on the disk Nekko's data lives on, a quiet line at the top of the window says so and links to Storage. Under 5 GB it turns to a warning. **Not now** hides it for a day, or until another 5 GB is used.

## Never deleted by cleanup

Cleanup on this page never removes models, Library files, prompts, evidence, commits or branches, or Docker volumes you didn't pick, and every cleanup shows what goes and how much it frees before you confirm.

The phone apps don't show this page; freeing space on a computer is done at that computer. The Local Web UI shows the same page without App caches.

## Suggestions

Under the bar, **Suggestions** lists what would free the most space on this computer, largest first, each with a button to the row that does it: build output in agent worktrees, compacting Docker's disk image, unused Docker data, what agents left outside Nekko, package caches, old CI runner images, and models on a nearly full disk. They come from fixed rules over the page's measurements, not a model, and nothing is removed until you confirm it in its row.

**Ask about these** starts a chat with your chosen model that explains the suggestions and answers questions. It is told sizes and kinds only, never paths or names, and it has no tools, so it can't remove anything. Claude Code needs a folder, so pick another provider for it.

When your disk loses 15 GB or more in a day, a quiet line at the top of the window says how much, with **See suggestions**. It counts everything on the disk, not only Nekko. **Not now** hides it for a week.

Once at least 15 clean worktrees have gone unused for more than a week and are confirmed merged, Nekko also offers the storage audit at the top of the window. **Not now** snoozes it for a week.

## Experiment: checkpoint and reopen a checkout (macOS CLI)

This opt-in experiment is **separate from Settings → Storage**. It creates its
own private bare clone and linked checkout. It cannot adopt an existing checkout,
and app-owned worktrees are not candidates. Choose a new path with an existing
parent outside any worktree, and use a trusted local Git source or HTTPS/SSH URL
with an already published branch:

```sh
root="$HOME/storage-experiment"
node scripts/storage-lifecycle.mjs init "$root" https://github.com/ORG/REPO.git topic
node scripts/storage-lifecycle.mjs use "$root" git status
node scripts/storage-lifecycle.mjs preview "$root"
# After checking the displayed path, branch, commit and checkpoint location:
node scripts/storage-lifecycle.mjs hibernate "$root" --confirm 'PASTE-TICKET'
node scripts/storage-lifecycle.mjs restore "$root"
```

Use `use` for foreground work, not detached or persistent processes. Close editors,
terminals and watchers using the checkout before previewing. Preview does not
move or delete anything; its single-use ticket expires after ten minutes. A new
preview or `use` invalidates the previous ticket. `bytes` is the size of tracked
file contents, not a promise of net disk savings: the bare clone and one full
bundle remain, and creating the bundle needs temporary disk space. The source is
checked for the **exact** branch tip, not a cached remote ref or a merged PR. The
CLI does not push. Git user/system configuration and prompts are disabled in
lifecycle operations; private sources that need unsupported credentials are refused.

Only clean, unlocked checkouts with supported, byte-identical tracked files can
hibernate. Ignored data (including build output), empty extra directories,
submodules, symlinks, files over 64 MiB, foreign file ownership, ACLs and extended
attributes other than macOS provenance are not included in the checkpoint and
block removal. The bundle holds committed Git history for the selected branch,
not local artifacts, chat data, or filesystem metadata. The CLI checks the bundle
in a fresh empty repository before removal and before offline restore. Restore
refuses an occupied path or a missing/changed branch rather than replacing it.

If interrupted, inspect the private root before continuing. An `activity.lock`
directory is never cleared automatically after a crash. After confirming no process
is active, remove only that empty lock directory. If a `quarantine-*` directory
remains, inspect its contents and Git's worktree list (`git -C "$root/repo.git"
worktree list`). If it contains the checkout, move it back with `git worktree move`
only after confirming the original path is absent; if the quarantine is empty,
remove only that empty directory after verifying the Git inventory. Never force
remove, prune or overwrite a checkout to recover. Keep `checkpoint.bundle`:
if the private repository is lost, it can also be cloned into a new empty path
with `git clone --branch topic "$root/checkpoint.bundle" NEW-PATH`.

Do not use this on a shared checkout. The foreground lock serializes CLI users,
macOS `lsof` helps identify outside use, and revalidation after moving to private
quarantine helps catch races. These are not a filesystem transaction or a guarantee
against uncooperative or invisible writers. No production hibernation is enabled.

## What plugins save

A plugin can keep data of its own, such as the Notes plugin's notes for each chat. It stays on this computer:

- **It never syncs.** Nekko Cloud doesn't carry it, on any plan. A synced chat reaches your other computers without the notes a plugin kept beside it. How you arranged the app does sync, and can name a plugin's panel or theme, never what the plugin saved.
- **It isn't in Export settings** (Settings > System > Backup and import).
- **It is a plain file**, not encrypted, in the `plugins` folder of Nekko's data folder (`~/.nekko/nekko-agent` unless you chose another).
- **Your own backups copy it.** If you put the data folder in iCloud Drive or Dropbox, or a backup such as Time Machine covers it, plugin data goes there with the rest.
- **To delete it:** removing a plugin deletes all it saved, deleting a chat deletes what plugins kept for that chat, and **Delete everything** removes every plugin with its data.

This is about what Nekko does with the data. A plugin you allowed to reach the internet can send what it knows to the addresses its install page listed, and a Full access plugin can do what any program on your computer can.

## Delete everything

**Settings > System > Delete and reset > Delete everything** removes what Nekko keeps about you from this computer, for every profile: chats with their audit trail and pictures, files agents made in Nekko's own scratch folder, memory notes, to-dos and reminders, voices you made, plugins and skills you added, settings and how you arranged the app, sign-ins and keys, automations, remote access, and logs. The app then starts again as new. If something can't be deleted, the rest still is, and a message names what stayed.

It leaves:

- your projects and any file outside Nekko's data folder;
- your Nekko Cloud account and what is synced to it: delete those in Settings > Account;
- CI runners: remove them in Automations;
- downloaded models, unless you tick the box, and models in folders you chose yourself;
- changes Nekko made in other apps' settings, with what it needs to undo them;
- a few files with nothing personal in them, such as the data folder's version and a random number that tells this computer from another.
