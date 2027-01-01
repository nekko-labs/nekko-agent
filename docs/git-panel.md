# Git panel

The Git panel shows every open pull request you made on GitHub and every merge request on GitLab, across all your repositories, with their checks and comments. You can merge, reply and tidy up old branches without opening a browser.

It lives in two places:

- **The Git monitor** in the Monitors dock beside your agents. Turn it on or off with **Configure** in the dock.
- **The Git page**, in the navigation rail.

## Git settings and worktrees

On desktop and in the Local Web UI, open **Settings → Git** (not **Tools**) to choose how new chats check out a project and whether to remove worktrees after their pull requests merge.

Expand **Worktrees** to see the linked checkouts for your projects. The list starts collapsed and loads and refreshes only while expanded. Use **Refresh** to check for changes now.

With **Remove worktrees after their PR merges** on, choose **Include worktrees agents made themselves** to review the first cleanup list. Choose **Cancel** to leave it off (the default) or **Turn on** to enable recurring cleanup. This covers linked checkouts created outside Nekko with `git worktree add`, including ones you created yourself.

Every six hours, Nekko checks for a merged GitHub PR whose head matches the checkout's exact commit. It waits for 24 hours without activity in the checkout root or Git metadata, not 24 hours after merge. It rechecks before removal, keeps the branch and skips locked or busy worktrees and those with local changes or untracked files.

**Save screenshots you need elsewhere first.** This cleanup deletes the entire ignored `.shots/` folder at the worktree root, along with build output. Other ignored files such as `.env` still block removal. **Settings → Storage → Review idle worktrees** still protects `.shots/`.

Settings no longer has a per-project setup form. Setup commands you already saved still run in new legacy chat worktrees; the managed pilot waits for explicit preparation. To copy ignored local files into a new worktree, list them in `.worktreeinclude` at the repository root; it still works as before.

### External placement pilot

New checkouts for an opted-in repository group can live beside the primary checkout on the same volume, instead of beneath its Git directory. This prevents Node from finding missing dependencies in the primary checkout’s parent-search chain. If Nekko finds a dependency directory in the destination’s ancestors or cannot verify the checkout, it stops rather than switching to a shared checkout. Check the reported location before retrying. After an interrupted checkout, keep unfamiliar files and inspect the path with Git; don’t delete an unknown directory just to retry.

The pilot does not move existing worktrees or change their recovery. Managed cleanup removes only verified checkouts and keeps their branches. Managed `.worktreeinclude` inputs must be regular files or directories, not links or dependency installs. Placement is not a sandbox and does not grant cache reuse. See [Projects and dependencies](hub/projects-and-dependencies.md#how-managed-worktrees-are-prepared) for how the pilot checks placement and runs setup.

## Connect a Git host

Open the Git page. With nothing connected it shows a tile for each host:

- **GitHub**: if the GitHub CLI (`gh`) is signed in on this computer, **Connect** uses it in one click. Otherwise choose **Use a token** and paste a personal access token.
- **GitLab**: paste a personal access token. For a self-managed GitLab, give its address too.
- **Bitbucket, Gitea, Forgejo**: not supported yet. **Ask for it** opens a prefilled request you can submit.
- **Another host**: name it (Azure DevOps, a company server) and ask for it the same way.

You can also connect from **Connectors**.

### With Hypergate

If Nekko Agent is paired with [Hypergate](https://hypergate.app) (Connectors → Hypergate), GitHub needs no separate sign-in: the panel runs `gh` through Hypergate with the GitHub credential Hypergate allows Nekko Agent, so the token stays in Hypergate's vault. If Hypergate has not allowed one yet, the Git page says so; click **Open Hypergate**, then under **Agents → Nekko Agent** allow a GitHub credential.

## Your pull requests

Pull requests are grouped by what they need:

- **Needs you**: a check failed, changes were requested, a review thread is open, or it conflicts.
- **Ready to merge**: checks passed and nothing is missing.
- **Waiting**: checks are running, a review is required, or it is a draft.

All repositories show by default. Switch an organization off, or pick one repository, to narrow the list. On the Git page the switches and the repository dropdown sit at the top; in the Git monitor they are behind the **All repos** button. Your choice is remembered on this computer.

The Git monitor stays short: how many need you and how many are ready, then those pull requests, four per group with **Show more** for the rest. **Waiting** is one line with its count that opens the list, and cleanup is one line with **Review**.

Press a pull request to open its comments in place: reply in a thread, resolve it, or add a comment.

## Merging

The merge button does the one thing that fits now: merge with the repository's default method when the pull request is ready, or turn on **Auto-merge** so it merges itself once checks and reviews pass. Its menu has the other methods.

If your account may bypass the branch rules on a GitHub repository, the menu also offers **Merge as admin**. It asks once and says what it skips.

On the Git page you can check several ready pull requests and merge them together.

## Cleaning up branches and worktrees

The panel checks your project folders in the background and counts branches on the host and on this computer, and the worktrees on this computer. It counts what can go: merged branches, branches whose remote branch was deleted, old branches with no recent commits, and idle worktrees with nothing uncommitted.

**Review cleanup** (or **Review** in the monitor) lists them, grouped by why, with the safe ones checked. Branches with open pull requests, checked-out branches and worktrees with uncommitted changes are kept, and the review says so. After you delete, **Undo** puts the branches back.
