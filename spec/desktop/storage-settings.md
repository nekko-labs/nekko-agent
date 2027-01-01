---
title: "Storage: where Nekko's disk goes, and safe cleanup"
area: desktop
---

# Storage: where Nekko's disk goes, and safe cleanup

`[implemented 2026-11-27; design approved by Philip 2026-11-26: nekko-designs/storage-settings-design-v2.html, notice option A; not yet seen in a packaged app or on Windows and Linux]`

**Updated 2026-12-25:** Storage is a panel of [One Account page](account-page.md), beside Sync and Profiles.

**Updated 2027-01-01** ([design v6](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/settings-and-navbar-design-v6.html)): the page opens on a banner with the room left and a cat in a box, higher as the disk fills. **This computer** and **Nekko Cloud** are a two-way switch. Pointing at a row picks out its part of the bar. Idle worktrees, build output, runner images and chat history open as pages inside Storage instead of dialogs; leaving one does not stop a removal that is running. App caches are cleared by a second press on the same button. What cleanup may remove is unchanged.

## Intent

Philip's Mac filled to 14 GB free eleven days after a manual cleanup that freed 120 GB. Agent worktrees had grown back to 164 folders (165 GB), each holding its own `node_modules`, `target`, xcresult scratch and screenshots. On the same Mac the CI runner images held 134 GB, 76 GB of it a leftover copy of an old image. Nothing in the app said so. Other people running Nekko Agent will not notice either, until the disk is full and builds, models or the system start failing.

So Settings gets a **Storage** page: one look shows where Nekko's disk goes on this computer and in Nekko Cloud, each category says what it holds and offers the cleanup that is safe for it, and a quiet notice brings people to the page when the disk runs low, even if they never open Settings.

Success: someone whose disk is filling finds out from the app, opens Storage, sees that worktrees and old runner images are the bulk, and frees that space in two confirmed clicks without losing a commit, a prompt, a Library file or a model.

## Never deleted by cleanup

Cleanup on this page never removes, in bulk or as a side effect:

- **models** or model runtimes (only one at a time, from the Models page);
- **Library content, artifacts, prompts or evidence** (screenshots and recordings a PR or a report refers to);
- **commits or branches**: a worktree's branch is always kept, and a checkout is only removed when every commit in it is on a remote or in a merged pull request;
- anything with uncommitted changes, anything locked, anything a running chat or program is using.

Every cleanup first shows what goes and how much it frees, then asks for confirmation.

## Where it lives

A new **Storage** page in the Settings rail, under **Nekko Agent**, after **Tools**. Settings search finds it under "storage", "disk", "space", "clean", "worktree", "history" and "cache".

- **Chat history moves here** from General. General keeps one line, "Chat history moved to Storage", linking to it, for one release; after that the line goes. The controls themselves (usage, the five ranges, the irreversible-deletion confirmation, the sync link) are the existing `HistorySettings`, moved, not copied.
- **Settings > Git > Worktrees** keeps the full worktree list, per-worktree sizes and per-row Remove. Storage shows the worktree total and bulk actions and links to the inventory; it does not list worktrees a second time.

## This computer

### The bar

One stacked bar of the whole disk: each Nekko category in its own colour, then **Other apps and files** (used space Nekko did not measure as its own), then **Free**. Under it, one legend line per segment with its size. The disk is the volume that holds Nekko's data folder; when a models folder lives on another volume its row says how much is there and that part is left out of this bar (unix; worktrees on another disk are not told apart yet).

### The rows

One row per category, largest first, each with its size and one action. While a category is being measured its row reads "Measuring…" and the bar shows that segment as hatched; rows fill in as each finishes.

| Category | What it counts | Action |
| --- | --- | --- |
| **Agent worktrees** | Every linked worktree of each configured project's repository (chat-made and agent-made, as Settings > Git lists them). A second line says how much of it is build output (`node_modules`, `target`, `.next`, `dist`, `build`, `DerivedData`). | **Clean build output…** (macOS), **Review idle worktrees…**, and **See all** (Settings > Git > Worktrees). |
| **CI runner images** | `<data>/runners`: the golden images in use, VMs, logs, and any leftover image folder. Shown only when the folder exists. | **Remove** on each leftover image, one at a time (below). The images runners use are never offered. |
| **Models** | `<data>/models`, the configured models folder if it is elsewhere, and the model runtimes in `<data>/engine`. | **Open Models**. Never bulk-deleted. |
| **Chat history** | The existing usage: chat JSON, command logs and chat pictures (`sessions/blobs`). A line says how much is pictures. Phone attachments (`<data>/attachments`) are counted here too. | The existing range cleanup, moved here. |
| **App caches** | The desktop app's browser caches (HTTP cache, code cache, service worker storage, GPU shader caches). | **Clear caches…** Desktop only. |
| **Other Nekko data** | Everything else in the data folder: settings, logs, backups, usage, audit logs. | None. |

### Clean build output without removing a checkout

On a macOS host, choose **Clean build output…** on the **Agent worktrees** row. Pick one checkout, review the path and estimated space, then confirm. Storage shows the result and measures again if any cache files were removed. **Cancel** changes nothing. Your checkout, branch, source changes and evidence remain in place. The next Rust build that needs the cache may take longer.

This only offers recognized Rust incremental cache files in `target/debug/incremental` within linked worktrees of configured Git projects. It does not clear `target` itself, dependencies, other profiles or custom output directories. Tracked or unrecognized output, symlinks, locked or active checkouts, and unavailable process information are refused. Shared Rust object files are left in place and do not count toward the estimate; other hard-linked files cause the checkout to be refused. A preview expires after two minutes or is replaced by a newer one; if the cache or Git state changed, check again. No cleanup runs automatically.

Implemented for Desktop and Local Web UI when the host runs macOS; the phone channel is denied. Safety requires a Cargo cache tag and build lock, owned non-shared files on the checkout volume, known Rust cache names and signatures, and no unexpected entries in the incremental directory. Only individually rechecked cache files are unlinked. A bounded scan keeps larger or unknown layouts. The process probe covers processes observable to the daemon user and is not an OS-wide filesystem lock against unrelated concurrent tools. Packaged app and browser-hosted journeys are unverified.

### Review idle worktrees

Decided 2026-11-26 by Philip: the bulk action includes worktrees made outside Nekko (by an agent running `git worktree add`, as this repo's own instructions tell agents to), because those are the ones that filled his disk. The separate Git sweep now includes external worktrees by opt-in and can discard ignored root `.shots/` folders ([decision 0201](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0201-include-merged-external-worktrees.md)). This does not change manual review. See [decision 0122](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0122-bulk-worktree-cleanup-includes-agent-made-worktrees.md).

A worktree is **idle** and offered for removal only when all of these hold, checked when the preview is built and again right before each removal:

- it is a linked worktree, never the main checkout;
- not locked, and not the checkout of a running chat;
- no uncommitted changes, untracked files included whatever Git's `status.showUntrackedFiles` says;
- no ignored files other than build output a tool recreates (`node_modules`, `target`, `.next`, `dist`, `build`, `DerivedData`, `out`, `.turbo`, `.vite`, `.cache`, `coverage`, `Pods`, `.DS_Store` and the like): `git worktree remove` deletes ignored files without asking, and an ignored `.shots/`, `.env` or notes folder may be evidence or work;
- **nothing happened in it for 3 days**: its Git metadata (`HEAD`, `index`, `logs/HEAD` in its Git dir) and its root folder were last modified more than 72 hours ago;
- **no running program has it open**: no process's working directory is inside it, and no Nekko terminal session is in it;
- **nothing committed would be lost**: every commit on its `HEAD` is on a remote branch (`git rev-list HEAD --not --remotes` is empty), or its branch's pull request merged with this exact head commit (the sweep's existing check, for squash merges). A detached `HEAD` with commits on no remote is never idle.

Removal runs `git worktree remove` (never `--force`) and **keeps the branch**: unlike the single Remove in Settings > Git > Worktrees, the bulk action never deletes a branch, so a branch whose PR is still open, or that was pushed but not merged, can be checked out again later.

The review lists each idle checkout with its folder, branch, project, size and status: **PR merged** or **Pushed only**, which does not establish a merge. Choices start empty. **Keep**, **Pin** (protect and sort first) and **Snooze 7 days** exclude a checkout from selection. Select all shown and Deselect shown affect visible rows only. The shown count and estimated size are the exact scope of **Review removal…**. Filters do not silently select or remove hidden rows.

- The active app profile keeps choices, filters, the comparison baseline and list scroll in renderer-local storage. They are not synced, and scan IDs, approval dialogs and the removal queue are never persisted.
- **Mark current scan reviewed** sets the baseline for **New or changed only**. Changed identity, head, branch or merge status, newly eligible checkouts, and due snoozes can come back into view. A successful scan revokes selections for no-longer-eligible or changed checkouts. Without the optional opaque identity from [#4877](https://github.com/nekko-labs/nekko-agent/issues/4877), selection is visit-only and the row is never treated as unchanged. An otherwise identical replacement cannot be recognized on those older hosts.
- While the preview finds worktrees, the bar is indeterminate, then shows the daemon's checked count. Leaving the page does not cancel an in-flight scan; reopening while it runs joins the same check in the renderer. **Cancel** stops it. **Scan again** refreshes the review. Previewing changes no worktrees.
- Removal requires a separate confirmation with an exact list and size. Confirming then scans again before the first removal: if any confirmed row disappeared, stopped qualifying or changed identity/head/branch/status, the whole confirmation is discarded and nothing is deleted. Leaving the page or switching profiles discards pending confirmation or stops after an already-dispatched removal. For a keyed row, the renderer sends the identity from the confirmed list on that row’s removal request. The daemon checks the key and current eligibility before Git, so a replacement after the batch recheck is kept and reported on its row. Unkeyed rows use the legacy path request and fresh eligibility check; neither check is a filesystem transaction.
- Removal goes one worktree at a time and shows "Removing 12 of 37…", the space freed so far and a progress bar. Each row turns to "Removing…", then "Removed" (struck through) or "Kept" with the reason, and the list scrolls to follow. **Stop** finishes the worktree it is on and removes no more.
- While it removes, the row's button and the page's refresh are disabled.
- When it ends, the panel stays on screen with the outcome ("Removed 35 worktrees, freed 98 GB."), anything kept and why, and anything not reached after Stop, until **Done**. The page measures again by itself.

### Leftover CI runner images

An image folder under `<data>/runners` (a top-level folder with a `disk.img`, or a folder in `images/`) that no runner record names and that no VM or image build is using. Never offered: `images/default`, `images/linux`, the restore-image cache `images/cache` (the next macOS image build reuses it) and `images/linux-cache`. Also never offered: `default.new` and `linux.new`, where a build that can still be resumed keeps its work (resume or cancel it in the CI runner settings). Offered, labelled for what they are: `linux.old` ("the Linux image before the last rebuild"), and any other bundle such as a hand-made backup. Removal is refused when the runner list (`runners.json`) cannot be read. An image a runner record points to outside `<data>/runners` is not counted or touched. Each is shown with its size and date and removed one at a time after confirmation ("Remove old-image-tart-2026-10-29? 76 GB. Runners don't use it. This can't be undone."). The images runners use are listed with their size and no action.

### Clear caches

Clears the desktop app's browser caches through Electron's session (HTTP cache, code caches, service worker and cache storage, shader caches). It signs nobody out and keeps local storage, settings and chats. The preview gives the size; the app may grow the caches back as it is used, and the row says so. Not offered in the Local Web UI (the browser owns its cache).

## Developer tools (#5399)

`[implemented 2026-12-20 in source; daemon unit tests and renderer tests; compaction exercised by hand on one Windows 11 Pro machine before it was built, not through the app; macOS and Linux unverified]`

**Intent.** On Philip's Windows machine on 2026-12-20, Docker Desktop's disk image was 97.7 GB while Docker held 12.8 GB, and the npm, uv and pnpm caches held about 15 GB. The page counted none of it, and the disk image never shrinks by itself. Pruning Docker and compacting its image by hand freed 94.7 GB.

Under the Nekko rows, a **Developer tools** section lists Docker and package manager caches found on this computer, largest first. They are not Nekko's data: their colour is the bar's *Other apps and files* and they are not added to Nekko's total. A tool whose folder doesn't exist (and, for Docker, with no Desktop image and no `docker` on PATH) has no row; with no rows the section is left out.

| Row | Size | Action |
| --- | --- | --- |
| **Docker** | Docker Desktop's disk image (allocated size: a VHDX on Windows, sparse `Docker.raw` on macOS and Linux), else Docker's own total. The line says how much Docker holds (`docker system df`), or "Start Docker to see what it holds". | **Review…** (Docker running): build cache, unused images, stopped containers and unused volumes, each with Docker's own reclaimable figure and **Remove…** when something is unused. **Compact…** (Windows only) when the image is at least 5 GB larger than Docker's live data (an emptied, compacted image still takes about 3 GB), or 10 GB or more with Docker stopped. |
| **npm cache**, **pnpm store**, **uv cache**, **pip cache** | The folder the tool uses: its own override variable (`npm_config_cache`, `npm_config_store_dir`, `UV_CACHE_DIR`, `PIP_CACHE_DIR`) or its default for the OS. | **Clean…** when the tool is installed: the confirmation names the exact command (`npm cache clean --force`, `pnpm store prune`, `uv cache clean`, `pip cache purge`). |

- **Volumes** are removed only when that kind is picked; the confirmation says they can hold databases and model files. Nothing selects them by default, and there is no "remove everything".
- **Compaction (Windows).** Refused while a WSL distribution other than Docker's own is running (stopping WSL would stop it), naming it. Otherwise: stop Docker Desktop (`docker desktop stop`, else end its processes), `wsl --shutdown`, then an elevated PowerShell (Windows asks for permission) runs `Optimize-VHD -Mode Full`, or diskpart's `compact vdisk` fed on stdin where Hyper-V's module is missing. The elevated script travels as `-EncodedCommand`, not a file a non-elevated process could swap. Docker Desktop starts again if it was running. Declining the Windows prompt changes nothing. The image's own folder is found from Docker Desktop's settings (`CustomWslDistroDir`) before the default.
- **Freed** figures: a cache's size before and after; Docker's own "Total reclaimed space" for a prune; the image's size before and after for compaction.
- One cleanup runs at a time on the machine. Measurements are kept for 10 minutes; **Measure again** and every cleanup measure again.
- Phones may not call `storage:cleanDevTool`, `storage:dockerPrune` or `storage:compactDocker` (`PHONE_DENIED_FOREVER`). The Local Web UI gets the section like the rest of the page.
- Not here yet: Cargo's registry, Xcode DerivedData and Simulator runtimes (macOS). Which chat made a Docker object is under [Made by agents outside Nekko](#made-by-agents-outside-nekko-5401).

## Made by agents outside Nekko (#5401)

`[implemented 2026-12-20 in source; daemon unit tests, renderer tests, and one live read of 206 chats' logs on Philip's Windows machine; removal through the app unverified; macOS and Linux unverified]`

**Intent.** Agents make things outside Nekko's folder that nothing removes later: on 2026-12-20, ten `nekko-swift-*` Docker volumes that agents created to cache Swift builds, and a 4 GB clone in `Temp\ios-next-up`. The person wants to see what agents left, which chat made it, whether it is still in use, and to clear what is safe, without a model.

**Source: each chat's command log.** Every provider's shell commands reach `sessions/<id>.commands.log` (`$ <command>` lines), so the existing logs are the ledger: existing installs get the same list as new ones, with no new recording. Fixed rules, no model:

| Rule | Found |
| --- | --- |
| `git clone <url> [dir]`, `git worktree add <path>` (following `cd`/`pushd`/`Set-Location` and `git -C` within the line) | A folder the command made |
| `docker volume create`, `docker run`/`create` with a named `-v`/`--volume`/`--mount` source and `--name`, `docker build -t` | A Docker volume, container or image the command made |
| `docker run`/`create <image>`, `docker pull` | A Docker image the command used |
| Any word naming a folder in the system temp folder (`%TEMP%`, `$env:TEMP`, `$TMPDIR`, `~`, absolute or relative to a known folder) | That folder directly inside temp |

Commands are split on `&&`, `||`, `;`, `|`, `&` and newlines outside quotes. A relative path with no known folder is not guessed. Anonymous volumes, bind mounts and `${VAR}` images are not named objects. Each log is parsed again only when its size or modified time changes (206 logs: 1.5 s the first time, 27 ms after).

**What is listed.** Each thing found is checked against what exists now: folders on disk (measured like the rest of the page), Docker objects from `docker system df -v`. Gone things, empty folders, worktrees Nekko already lists, Nekko's own folder, and Claude Code's own temp folder (`Temp\claude`) are left out. One row per thing, largest first (the largest 12, then **Show all**), naming the chat that used it most recently ("Made by" or "Used by", a link that opens the chat, "a deleted chat" when its title is gone) and how many other chats did.

**In use** when a folder was written in the last 3 days, a volume has a container attached, an image is used by a container, a container is running, or any chat that made or used it ran in the last 7 days. The row says which.

**Removal.** **Remove…** only for things not in use that are Docker data (`docker volume rm`, `image rm`, `container rm`; never forced) or a folder directly inside the system temp folder. Any other folder, such as a clone in `~/code`, is shown, never removed: it may be the person's own project. Removal measures again first and refuses what is no longer listed or now in use; a temp folder is canonicalized, must sit directly in the canonical temp folder, and must not be a symlink. The confirmation names the path and says volumes can hold databases and model files.

**First visit.** The section starts with **Look through chats** ("Reads the commands your chats ran on this computer. Nothing is sent anywhere."). After that it looks on every visit and on **Measure again**.

- Channels: `storage:agentItems` (profile scoped: it reads that profile's chats), `storage:removeAgentItem` (phones may not call it: `PHONE_DENIED_FOREVER`).
- Since [agent temp folders](#agent-temp-folders-5400), a chat's own temp files live in its scratch folder and count as Nekko's data; in the system temp folder this list finds what older chats left there and what commands name there explicitly (`%TEMP%` written out, or a full path).
- Limits: a deleted chat takes its command log with it; logs keep their last 4 MB; something made by a program a command started, not by the command itself, isn't found.
- Not built: labelling Docker objects at creation with a `docker` wrapper on the agents' PATH. The log finds the same objects without changing what agents run; on cloud VMs and in sandbox mode the whole machine or container is thrown away, so there is nothing to track.

## Agent temp folders (#5400)

`[implemented 2026-12-20; unit and bash integration tests on Windows; Claude Code and agent app launches not exercised live]`

**Intent.** Agents' scratch work landed in the system temp folder, where nothing counted it or removed it: a 4.2 GB clone with its Rust build sat in `%TEMP%\ios-next-up` after its chat was done.

- Every process a chat starts (`bash`, `start_process`, Claude Code, agent apps such as Codex) gets `TMPDIR`, `TEMP` and `TMP` set to the chat's own folder, `<profile>/scratch/tmp/<chat>`, created when the process starts. The chat's tools may already read, write and delete in `scratch` without asking, so nothing new is opened up. Without a profile folder or chat id (or when the folder can't be made) the system temp folder stays.
- Deleting a chat (one, a tree, a range, archived history, an import undone) removes its temp folder and its saved tool outputs (`scratch/tool-output/<chat>`). Turning a chat incognito does not, since its processes may still be running. A file still open (Windows) is left behind.
- Storage counts it under **Other Nekko data**.
- **Package caches are not moved.** Pointing npm, uv or pip at a Nekko-owned cache would keep a second copy beside the user's own; the Developer tools rows show and clean the shared caches instead.
- **No shared Cargo target or build-dir.** Tested on Rust 1.96: two checkouts of one package sharing a build dir reuse each other's build without recompiling (Cargo hashes path packages relative to their workspace). Worktree build output stays per checkout.

## Nekko Cloud

A bar of used space against the plan's storage (Pro 5 GB, Enterprise 20 GB; Enterprise is the stored plan `team`), split into **Synced chats** (every sync collection but Library), **Library files**, **Kept revisions** (Library revisions held for 30 days) and **Shares** (shared files and their versions), then **Free**. The figures come from the account's sync status, which gains a breakdown. Links: **Library** and **Sync settings** (Settings → Nekko Cloud). No deletion here; Library and sync keep their own controls.

- Signed out, or a plan without sync: one line, "Nekko Cloud keeps a synced, encrypted copy of your chats and Library on Pro and Enterprise.", and a link to Nekko Cloud settings. No bar.
- Sync is never presented as freeing local space: turning it on keeps the local copy.
- Over 90% of the plan's storage, the bar's used part and its line take the warning colour, saying what happens when it is full (new and changed files stop syncing).

## Low-disk notice

When the free space on the data folder's volume drops below **20 GB**, a quiet one-line band appears at the top of the main window, above the agents wall and every view (design frame 07; frame 08 is the rejected alternative, a dot on the Settings icon): "Your disk is almost full: 14 GB free. See what Nekko is using." The link opens Settings → Storage. Under **5 GB** it takes the warning colour. A fixed amount rather than a share, as with the [low-memory prompt](low-memory-prompt.md): on a 2 TB disk 10% would warn at 200 GB free.

- Checked every 5 minutes (a free-space read, no folder walk).
- **Not now** hides it for 24 hours, or until free space falls another 5 GB, whichever comes first. Back above 20 GB resets it.
- Nothing is cleaned automatically.

## Measuring

A refresh icon (Gentleface `refresh`) at the top right of the page measures again and reloads the runner images and the Nekko Cloud figures; under the heading, one line says when the last measurement was taken, or "Measuring…".

nekkod measures, never the renderer. `storage:usage` returns the last measurement at once, with each category's bytes (or `measuring`) and when it was taken, and starts a fresh one in the background when the last is over 10 minutes old or the caller asks. Folder walks run on blocking threads, one category at a time per volume, never follow symlinks, and skip folders they cannot read. Worktree sizes are measured per worktree, in parallel, and kept so the Worktrees inventory can show them. Free and total disk space are read directly. Progress polling does not remeasure runner images. Chat history sizes use file metadata rather than parsing transcripts; app caches are counted once. Opening the page, cleaning up, or the low-disk notice never waits on a walk.

### Daemon inventory and review contract (#4877)

- The daemon keeps in-memory measurements for up to eight recently used profiles, with up to 2,048 checkout samples per profile. A profile switch does not reuse another profile’s data. A changed project list gets its own snapshot; each new measurement refreshes the Git inventory and drops samples for checkouts no longer listed. All discovered checkouts still count toward the total.
- An automatic measurement reuses a sample for up to 30 minutes if the checkout identity, branch/head and root/index modification times still match. Deep file changes can escape this inexpensive test. **Measure again** bypasses reuse; size and freed-space figures are estimates, not deletion authority.
- Overlapping idle previews for the same profile and project configuration join one check. Each caller has its own handle; cancelling one leaves other callers alone. Once the last caller leaves, no further eligibility checks are scheduled, but in-flight work can finish. New previews do not reuse completed eligibility. Polling handles expire within ten minutes, with at most 16 per profile, 64 overall and four active jobs.
- An idle row may include opaque `reviewKey`. Compare only for equality in the same profile and use it only when present. It binds the Git repository, linked checkout incarnation, branch, HEAD and `pushed`/`merged` reason. Recreating the checkout at the same path and HEAD changes the key. Missing metadata means no durable review identity; do not fall back to path to restore a reviewed choice. Future key versions may invalidate saved choices.
- `storage:removeWorktrees` accepts `[[{"root":"…","expectedReviewKey":"…"}]]` (the outer array is IPC arguments), or the existing array of path strings. A guarded target needs both a matching key and fresh eligibility on that specific checkout. A missing or malformed key on an object is rejected, not downgraded. Legacy strings are still revalidated but make no claim about which incarnation was reviewed. The renderer only sends the object form when the reviewed row has a non-empty key.
- Fresh validation reads Git and active use independently of preview and size caches. Merged-PR proof is looked up again and tied to the same checkout/branch and exact current HEAD. The daemon never forces removal or deletes a branch. External programs can still change the filesystem between validation and the Git command; validation is not a filesystem transaction.

The daemon and shared contract are implemented in source. Packaged and cross-platform verification and combined renderer/daemon review are separate from this change.

## Editions

- **Desktop**: everything above.
- **Local Web UI**: the same page and notice, without App caches. Cleanup is allowed there as it is for deleting chats today: the Local Web UI is signed in with the computer's token and can already run commands on it, so no new "is this browser on this computer" check is added.
- **Phone apps**: nothing new. The phone has no Nekko disk to manage; a phone driving a computer does not see that computer's Storage page.

## Privacy and security

- Measuring reads sizes and Git state only; it never reads file contents or sends anything off the computer.
- The cloud breakdown is sizes per kind, which the service already knows; no names, paths or contents.
- Phones may not call the cleanup channels (`PHONE_DENIED_FOREVER`), like closing an app from the low-memory prompt: freeing disk on a computer is for the person at it.

## Verification

- nekkod unit tests: folder walks (symlinks, unreadable folders, nested build output, no double counting), the cached measurement, the idle rule (3 quiet days, untracked files, unpushed and merged heads, detached heads, a program working inside, locked), removal re-checking and keeping branches, runner image protection and path escapes.
- nekkod daemon tests against the real binary: `storage:usage` and `storage:disk`, idle preview and removal on a disposable Git repository (stale identity at the same path, branch and HEAD is refused; dirty and recent checkouts are kept; eligible removal preserves its branch), runner image list and removal.
- Nekko Cloud API test: `usage.parts` by kind (PGlite).
- The [#4876](https://github.com/nekko-labs/nekko-agent/issues/4876) review is implemented in the renderer. Focused renderer tests and the hidden macOS Electron fixture use synthetic scan responses to check guarded and legacy payloads. Packaged-app and standalone browser verification remain untested.
- Renderer tests (jsdom): the page's rows and order, measuring, select all and deselect all, confirmations, runner images, caches, cloud states; the low-disk thresholds and Not now; opening the Storage page.
- Hidden, isolated full-App journey (`storage-settings-sandbox.cjs`, 13 checks, dark and light, 1440 and 390 wide) with this Mac's sizes from 2026-11-26.
- Not checked: a packaged app, Windows and Linux (process working folders, cache clearing), the Local Web UI in a browser, a real merged-PR lookup through `gh` during bulk removal, and measuring time on a disk with hundreds of worktrees.

## Not in this version

Automatic cleanup on a schedule; an OS notification when the app is closed; cleaning other build outputs inside a worktree; cleaning caches other tools keep beyond the Developer tools rows (Cargo, Xcode DerivedData outside worktrees, Simulator runtimes); a per-chat breakdown of history.

Tracked in [#3504](https://github.com/nekko-labs/nekko-agent/issues/3504).

## Suggestions: optimize this computer (#5402)

`[implemented 2026-12-20 in source; renderer tests and a hidden journey with this Windows machine's 2026-12-20 sizes; no model run of the new prompt]`

**Intent.** The person asked "how did I burn through 30 GB in a day?" only once the disk was nearly full. Nekko already measures what filled it; it should say what to do, in order, without a model, and notice the burn before the disk is full.

**Suggestions** sit under the bar, once a measurement has finished. Each is one sentence and a button that opens or scrolls to the row that does it, largest first. Fixed rules over the page's own measurements, no model:

| Suggestion | When | Button |
| --- | --- | --- |
| Agent worktrees each keep their own build | 5 or more worktrees with 20 GB or more of build output | **Review build output** (opens Clean build output) |
| Compact Docker's disk image | the Docker row offers **Compact…** | **Compact Docker** (to the Docker row, which confirms) |
| Unused Docker data | 2 GB or more reclaimable by Docker's own figures | **Review Docker** |
| What agents left outside Nekko | 1 GB or more removable in *Made by agents outside Nekko* | **Review what agents left** |
| A Docker volume per task | 3 or more volumes agents made sharing their first two name parts (`nekko-swift-…`) | **See them** |
| Look through chats | the person hasn't yet let the page read chats' commands | **Look through chats** (the same consent as that section's button) |
| Package caches | 5 GB or more in caches whose tool is installed | **Review caches** |
| Old CI runner images | 1 GB or more not used by a runner | **Review images** (opens them) |
| Models on a tight disk | 20 GB or more of models here with under 50 GB free | **Open Models**; says nothing here removes them |

No total is shown: suggestions overlap (pruning Docker frees space inside its disk image; compacting gives it back to the disk). A tidy machine says "Nothing stands out on this computer right now."

**Ask about these** replaces **Run storage audit** on the page: the same folderless, tool-less chat, whose first message now starts from the suggestions (what each is, why it grew, what removing it costs, which first). What a model is told stays aggregates: sizes, counts and kinds, never paths, chat titles, or image and volume names. The merged-worktrees reminder's **Run storage audit** sends the same suggestions.

**Your agents have used 18 GB in the last day.** The renderer already reads free space every 5 minutes; it keeps a day of readings (one per 5 minutes, in local storage) and, when free space has fallen 15 GB or more from the day's highest reading, shows a quiet band: "Your agents have used 18 GB in the last day. 150 GB is free." **See suggestions** opens Storage; it and **Not now** wait a week. The wording credits agents (since 2026-12-23; it said "Your disk lost" before); the figure is the whole fall in free space, so other apps' writes are counted too. It stays hidden while the low-disk band (under 20 GB free) is showing. Readings exist only while the app runs.

- Not built: a skill an agent runs in any chat. Nekko has no bundled skills yet; the rules live in the renderer (`storageFindings.ts`), so the Local Web UI gets them too. Moving them to the daemon would let phones and agents read them.

## Storage audit chat

**Ask about these** (and the merged-worktrees reminder's **Run storage audit**) starts a folderless chat with the selected model. Claude Code requires a workspace, so choose another provider for this folderless audit. Its first turn receives the suggestions above as aggregates, category sizes, available disk space and counts of protected and unused Nekko runner images. It has no tools that can act. It does not inspect external VM libraries or treat similarly sized images as duplicates. To clean up, review the items in Settings → Storage and confirm separately.

Once at least 15 clean, unlocked worktrees have been unused for **more than seven days** and their current commits are confirmed merged, Nekko also offers the audit at the top of the window. It checks the recorded remote default branch or the exact head of a merged PR. A pushed feature branch alone does not count; unavailable merge proof is skipped. **Not now** snoozes this reminder for a week. The manual audit remains available.

## Opt-in checkout checkpoint experiment (#4881)

`[implemented in the macOS CLI; not integrated into app-owned worktree cleanup]`

A developer can set up a separate, private experimental checkout of a published
branch, preview hibernation, confirm a short-lived review ticket, and restore the
original branch and exact file contents offline. Hibernation preserves the branch
and a standalone local Git bundle verified in a fresh repository before removal.
Restore verifies the bundle and the recreated checkout and refuses to overwrite
an existing destination or rewind a branch. No app-owned worktree can be enrolled.

Only a clean, unlocked experimental checkout at the exact published branch tip is
eligible. Active use, dirty or ignored data, unexpected file types or metadata,
missing publication proof and detected changes after review block removal. A
foreground activity lock, macOS open-file inspection and a recheck in quarantine
reduce races; they do not establish safety for uncooperative writers or daemon/app
worktrees. The CLI uploads no checkpoint data and has no automatic schedule. See
[Storage](../../docs/storage.md#experiment-checkpoint-and-reopen-a-checkout-macos-cli)
for usage and recovery. Verify using disposable macOS Git fixtures; other platforms
and production use are outside this experiment.
