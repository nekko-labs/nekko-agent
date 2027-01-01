/**
 * The Git panel: your open pull requests (GitHub) and merge requests (GitLab)
 * across every repository, quick merge and comment actions, and a background
 * cleanup check for branches and worktrees. The engine (`crates/nekkod/src/git_panel.rs`)
 * answers the `gitPanel:*` channels; the Git monitor in the Monitors dock and
 * the Git page draw them.
 */

/**
 * A Git host the panel can read.
 *
 * Design note — why 'ghe' is a separate kind rather than 'github' with a site:
 * Users can connect both GitHub.com and a GitHub Enterprise Server at the same
 * time, so they need two separate connector slots. Using 'ghe' makes the slot
 * unambiguous and mirrors the GitLab pattern ('gitlab' + site). The PR-ref
 * convention (#N) is the same as GitHub.com, so gitPrRef handles both.
 */
export type GitProviderKind = 'github' | 'gitlab' | 'gitea' | 'forgejo' | 'bitbucket' | 'azure' | 'ghe';

/** One connected (or detected) Git host. */
export interface GitProviderStatus {
  kind: GitProviderKind;
  /**
   * True when the panel can read this host: a connector token, a signed-in gh CLI,
   * GH_TOKEN/GITHUB_TOKEN, or (paired with Hypergate) gh run with the GitHub
   * credential Hypergate allows Nekko Agent.
   */
  connected: boolean;
  /** Where the sign-in came from. `hypergate`: gh ran through `hypergate run`. */
  via?: 'connector' | 'gh' | 'env' | 'hypergate';
  /** The account login, when the host said. */
  account?: string;
  /**
   * Instance origin for self-hosted or enterprise hosts:
   * GitLab (https://gitlab.com unless self-managed), GHE (https://github.company.com),
   * Gitea/Forgejo (the instance address), Azure DevOps (https://dev.azure.com/{org}).
   */
  site?: string;
}

export type GitMergeMethod = 'squash' | 'merge' | 'rebase';

/** The head commit's checks, rolled up. `none` when the PR has no checks. */
export type GitPrCi = 'passing' | 'failing' | 'running' | 'none';

export type GitPrReview = 'approved' | 'changesRequested' | 'required' | 'none';

/** Whether the PR can merge as it stands. */
export type GitPrMergeable = 'clean' | 'blocked' | 'conflicts' | 'unknown';

/** One open pull request or merge request, authored by you. */
export interface GitPr {
  /** `${provider}:${url}`. */
  id: string;
  provider: GitProviderKind;
  url: string;
  /** The owner: a GitHub user or org login, or a GitLab top-level group. */
  org: string;
  /** `owner/name` (GitLab: the project's full path). */
  repo: string;
  /** PR number, or MR iid. */
  number: number;
  title: string;
  /** Head and base branch names. */
  head: string;
  base: string;
  draft: boolean;
  ci: GitPrCi;
  /** Check counts on the head commit, when known. */
  checks?: { passed: number; failed: number; running: number; total: number };
  review: GitPrReview;
  /** Every comment on the PR (conversation and review). */
  comments: number;
  /** Review threads (GitLab: resolvable discussions) not yet resolved. */
  unresolved: number;
  mergeable: GitPrMergeable;
  /** True when you may merge past the branch rules (GitHub `viewerCanMergeAsAdmin`). Always false on GitLab. */
  canAdminMerge: boolean;
  /** Whether the connected account can merge. Absent or null when the host does not say. */
  canMerge?: boolean | null;
  /** Whether the host/repository supports enabling auto-merge. */
  canAutoMerge?: boolean | null;
  /** Auto-merge (GitLab: merge when the pipeline succeeds) is already on. */
  autoMerge: boolean;
  /** The methods this repository allows, in the host's order. */
  methods: GitMergeMethod[];
  /** The method a quick merge uses: the repository's default, else the first allowed. */
  defaultMethod: GitMergeMethod;
  /** Epoch ms. */
  updatedAt: number;
}

/** `gitPanel:prs(force?)`: every open PR you authored, on every connected host. */
export interface GitPrList {
  providers: GitProviderStatus[];
  prs: GitPr[];
  /** A host that failed to answer: the others still list. */
  errors: { provider: GitProviderKind; message: string }[];
  /** Epoch ms of the read; 0 when nothing has been read yet. */
  checkedAt: number;
}

export interface GitComment {
  id: string;
  author: string;
  body: string;
  /** Epoch ms. */
  createdAt: number;
  /** Written by the signed-in account. */
  mine: boolean;
}

/** A review thread on a line, or the PR's conversation as one thread. */
export interface GitThread {
  id: string;
  kind: 'review' | 'conversation';
  /** File and line, for a review thread. */
  path?: string;
  line?: number;
  /** The few diff lines the thread is about, unified-diff text. */
  diffHunk?: string;
  resolved: boolean;
  /** You may resolve (or unresolve) it. */
  canResolve: boolean;
  comments: GitComment[];
}

/** `gitPanel:threads(url)`: unresolved threads first, then the conversation, then resolved threads. */
export interface GitThreads {
  url: string;
  threads: GitThread[];
}

/** `gitPanel:comment`: a new conversation comment, or a reply in a thread when `threadId` is set. */
export interface GitCommentRequest {
  url: string;
  body: string;
  threadId?: string;
}

/** `gitPanel:resolve`: resolve or reopen a review thread. */
export interface GitResolveRequest {
  url: string;
  threadId: string;
  resolved: boolean;
}

/**
 * `gitPanel:merge`. `now` merges if it can, `auto` turns on auto-merge (GitLab:
 * merge when the pipeline succeeds), `admin` merges past the branch rules
 * (GitHub only, refused unless the PR says `canAdminMerge`).
 */
export interface GitMergeRequest {
  url: string;
  method: GitMergeMethod;
  mode: 'now' | 'auto' | 'admin';
}

export interface GitActionResult {
  ok: boolean;
  /** What happened, in words, for a toast. */
  message: string;
  /** The PR read afresh after the action, when it still exists. */
  pr?: GitPr;
}

// --- Cleanup check ---------------------------------------------------------

/** Why a branch or worktree can go. */
export type GitCleanupReason =
  /** Its PR merged, or git sees it merged into the default branch. */
  | 'merged'
  /** Local branch whose upstream was deleted. */
  | 'gone'
  /** No commits in 30 days and not merged: offered, never preselected. */
  | 'stale'
  /** Worktree quiet for 3 days, clean and fully pushed or merged. */
  | 'idle';

export interface GitCleanupItem {
  /** Stable for this check: `${kind}:${repoPath}:${name}`. */
  id: string;
  kind: 'localBranch' | 'remoteBranch' | 'worktree';
  /** The local repository folder the item belongs to. */
  repoPath: string;
  /** Branch name, or the worktree's folder. */
  name: string;
  reason: GitCleanupReason;
  /** The commit it points at, so Undo can put it back. */
  sha?: string;
  /** Preselected in the review: merged, gone and idle are; stale is not. */
  safe: boolean;
}

/** Something the check found but will not offer, and why ("uncommitted changes", "open PR", "checked out"). */
export interface GitKeptItem {
  kind: 'localBranch' | 'remoteBranch' | 'worktree';
  repoPath: string;
  name: string;
  reason: string;
}

/** One connected computer's worktrees for a repository. */
export interface RemoteComputerWorktrees {
  computerId: string;
  name: string;
  /** 'online': data is fresh; 'offline': computer not reachable; 'unreachable': call failed. */
  state: 'online' | 'offline' | 'unreachable';
  /** Linked worktrees on that computer (main checkout not counted). */
  total: number;
  /** Worktrees that pass that computer's idle check (quiet 3 days, clean, pushed or merged). */
  idle: number;
}

/** One local repository's counts, filled in as the check reaches it. */
export interface GitRepoHygiene {
  /** `owner/name` when the remote is a known host, else the folder's name. */
  repo: string;
  /** The local repository folder. */
  path: string;
  provider?: GitProviderKind;
  state: 'waiting' | 'checking' | 'done' | 'error';
  /** Why the check failed for this repository, in words. */
  error?: string;
  /** Local branches, and branches on the host (remote-tracking refs after a prune). */
  branches: { local: number; remote: number };
  /**
   * Linked worktrees. `local` counts this computer's; `remote` lists connected
   * computers and cloud machines that share the same remote, with their counts.
   * Absent while the check is waiting or checking.
   */
  worktrees: { local: number; remote: RemoteComputerWorktrees[] };
  candidates: GitCleanupItem[];
  kept: GitKeptItem[];
}

/**
 * `gitPanel:hygiene(force?)`: the cleanup check. The first call (or `force`)
 * starts a check in the background and returns at once with `running: true`
 * and each repository `waiting`; later calls return the latest snapshot.
 * Poll while `running`.
 */
export interface GitHygiene {
  repos: GitRepoHygiene[];
  running: boolean;
  /** Epoch ms the last full check finished; 0 before the first. */
  checkedAt: number;
}

/** `gitPanel:cleanup(ids)`: delete these items, each checked again first. */
export interface GitCleanupResult {
  removed: GitCleanupItem[];
  failed: { item: GitCleanupItem; message: string }[];
  /** Pass to `gitPanel:undoCleanup` to put the removed branches (and worktrees, where their branch survives) back. Empty when nothing can be undone. */
  undo: string;
}

// --- Send to agent -----------------------------------------------------------

/** One check item returned by `getPrChecks` / `pr:checks`. */
export interface GitCheckItem {
  name: string;
  /** gh's status bucket. */
  state: 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel';
  workflow?: string;
  /** URL to the check's detail page (the Actions run log). */
  link?: string;
  description?: string;
}

/** The full checks response for a PR URL, normalized from `PrCheckList`. */
export interface GitChecks {
  url: string;
  /** Rolled-up status (`PrChecks`): 'passing' | 'failing' | 'pending' | 'none'. */
  checks: string;
  items: GitCheckItem[];
  source: 'gh' | 'api';
}

// --- Grouping (pure, shared by the dock monitor and the page) ---------------

export type GitPrGroup = 'needsYou' | 'ready' | 'waiting';

export const GIT_PR_GROUPS: ReadonlyArray<{ key: GitPrGroup; label: string }> = [
  { key: 'needsYou', label: 'Needs you' },
  { key: 'ready', label: 'Ready to merge' },
  { key: 'waiting', label: 'Waiting' },
];

/**
 * Where a PR sits: something to do (a failing check, changes requested, an
 * open thread, a conflict), ready to merge, or waiting on checks, a review or
 * a draft.
 */
export function gitPrGroup(pr: GitPr): GitPrGroup {
  if (pr.ci === 'failing' || pr.review === 'changesRequested' || pr.unresolved > 0 || pr.mergeable === 'conflicts') return 'needsYou';
  if (!gitMergeBlockedReason(pr)) return 'ready';
  return 'waiting';
}

/** Why a normal merge cannot be started from the panel. Never treat missing host data as permission. */
export function gitMergeBlockedReason(pr: GitPr, method = pr.defaultMethod): string | null {
  if (pr.canMerge === false) return 'You don’t have merge permission on this repository';
  if (!pr.methods.includes(method)) return 'This repository does not allow this merge method';
  if (pr.draft) return 'This pull request is a draft';
  if (pr.mergeable === 'conflicts') return 'Resolve merge conflicts first';
  if (pr.review === 'changesRequested') return 'Address the requested changes first';
  if (pr.review === 'required') return 'An approving review is required';
  if (pr.ci === 'failing') return 'Checks are failing';
  if (pr.ci === 'running') return 'Checks are still running';
  if (pr.unresolved > 0) return 'Resolve open review threads first';
  if (pr.mergeable === 'blocked') return 'Blocked by branch rules';
  if (pr.canMerge !== true) return 'Could not verify your merge permission';
  if (pr.mergeable !== 'clean') return 'The provider hasn’t confirmed this can merge';
  return null;
}

/**
 * The short reference a host uses.
 * GitLab uses `!N` for merge requests; all other supported hosts use `#N`.
 */
export function gitPrRef(pr: Pick<GitPr, 'provider' | 'number'>): string {
  return `${pr.provider === 'gitlab' ? '!' : '#'}${pr.number}`;
}

/** The repository's name without its owner. */
export function gitRepoName(repo: string): string {
  return repo.slice(repo.lastIndexOf('/') + 1);
}
