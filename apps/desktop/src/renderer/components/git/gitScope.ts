import type { GitCleanupItem, GitHygiene, GitPr, GitPrGroup, GitProviderKind, GitRepoHygiene } from '@nekko-agent/shared';
import { GIT_PR_GROUPS, gitPrGroup } from '@nekko-agent/shared';
import { tx } from '../../texts.js';

/**
 * Which pull requests the Git monitor and page show: every repository by
 * default, narrowed by switching orgs off and by picking one repository.
 * Pure, so both surfaces and the tests agree.
 */
export interface GitScope {
  /** Orgs switched off, as `${provider}:${org}` (lower case). */
  hiddenOrgs: string[];
  /** One repository (`owner/name`), or null for all of them. */
  repo: string | null;
}

export const DEFAULT_GIT_SCOPE: GitScope = { hiddenOrgs: [], repo: null };

export const orgKey = (provider: GitProviderKind, org: string) => `${provider}:${org.toLowerCase()}`;

export interface GitOrg {
  key: string;
  provider: GitProviderKind;
  name: string;
  /** Open PRs in it. */
  open: number;
  on: boolean;
}

/** Every org with an open PR, most PRs first, each with its switch state. */
export function gitOrgs(prs: readonly GitPr[], scope: GitScope): GitOrg[] {
  const byKey = new Map<string, GitOrg>();
  for (const pr of prs) {
    const key = orgKey(pr.provider, pr.org);
    const org = byKey.get(key) ?? { key, provider: pr.provider, name: pr.org, open: 0, on: !scope.hiddenOrgs.includes(key) };
    org.open += 1;
    byKey.set(key, org);
  }
  return [...byKey.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** The repositories the dropdown offers: those with an open PR in an org that is on. */
export function gitRepos(prs: readonly GitPr[], scope: GitScope): Array<{ repo: string; open: number }> {
  const counts = new Map<string, number>();
  for (const pr of prs) {
    if (scope.hiddenOrgs.includes(orgKey(pr.provider, pr.org))) continue;
    counts.set(pr.repo, (counts.get(pr.repo) ?? 0) + 1);
  }
  return [...counts].map(([repo, open]) => ({ repo, open })).sort((a, b) => a.repo.localeCompare(b.repo));
}

export function inScope(pr: GitPr, scope: GitScope): boolean {
  if (scope.hiddenOrgs.includes(orgKey(pr.provider, pr.org))) return false;
  return scope.repo == null || pr.repo === scope.repo;
}

/** The PRs in scope, grouped (Needs you, Ready to merge, Waiting), newest first in each group. */
export function groupPrs(prs: readonly GitPr[], scope: GitScope): Array<{ key: GitPrGroup; label: string; prs: GitPr[] }> {
  const shown = prs.filter((pr) => inScope(pr, scope)).sort((a, b) => b.updatedAt - a.updatedAt);
  return GIT_PR_GROUPS.map((g) => ({ ...g, prs: shown.filter((pr) => gitPrGroup(pr) === g.key) }));
}

/** A switched-off org or a repository that no longer has open PRs drops out of the saved scope. */
export function toggleOrg(scope: GitScope, key: string, on: boolean): GitScope {
  const hidden = new Set(scope.hiddenOrgs);
  if (on) hidden.delete(key); else hidden.add(key);
  const repoOrgHidden = scope.repo != null && !on && scope.repo.toLowerCase().startsWith(`${key.slice(key.indexOf(':') + 1)}/`);
  return { hiddenOrgs: [...hidden].sort(), repo: repoOrgHidden ? null : scope.repo };
}

/** The repositories the cleanup check covers, narrowed to the picked repository when there is one. */
export function hygieneInScope(hygiene: GitHygiene | null, scope: GitScope): GitRepoHygiene[] {
  const repos = hygiene?.repos ?? [];
  return scope.repo == null ? repos : repos.filter((r) => r.repo === scope.repo);
}

export interface HygieneTotals {
  branches: { local: number; remote: number; canGo: number };
  /**
   * Worktree counts across all repos.
   * `local` is on this computer; `remoteTotal` and `remoteIdle` sum across
   * every connected computer that answered (#4259).
   */
  worktrees: { local: number; remoteTotal: number; remoteIdle: number; canGo: number };
  /** Repositories the check has not finished (waiting or checking). */
  pending: number;
  errors: number;
}

export function hygieneTotals(repos: readonly GitRepoHygiene[]): HygieneTotals {
  const t: HygieneTotals = {
    branches: { local: 0, remote: 0, canGo: 0 },
    worktrees: { local: 0, remoteTotal: 0, remoteIdle: 0, canGo: 0 },
    pending: 0,
    errors: 0,
  };
  for (const r of repos) {
    if (r.state === 'waiting' || r.state === 'checking') t.pending += 1;
    if (r.state === 'error') t.errors += 1;
    t.branches.local += r.branches.local;
    t.branches.remote += r.branches.remote;
    t.worktrees.local += r.worktrees.local;
    for (const cw of r.worktrees.remote) {
      if (cw.state === 'online') {
        t.worktrees.remoteTotal += cw.total;
        t.worktrees.remoteIdle += cw.idle;
      }
    }
    for (const c of r.candidates) {
      if (c.kind === 'worktree') t.worktrees.canGo += 1;
      else t.branches.canGo += 1;
    }
  }
  return t;
}

export const CLEANUP_REASON_LABEL: Record<GitCleanupItem['reason'], string> = {
  merged: 'Merged',
  gone: 'Gone from the remote',
  stale: 'No commits in 30 days',
  idle: 'Idle, nothing uncommitted',
};

export interface CleanupGroup {
  key: string;
  kind: 'branch' | 'worktree';
  reason: GitCleanupItem['reason'];
  label: string;
  items: GitCleanupItem[];
}

/** The review's groups: branches by reason, then worktrees by reason; safe groups first. */
export function cleanupGroups(repos: readonly GitRepoHygiene[]): CleanupGroup[] {
  const groups = new Map<string, CleanupGroup>();
  for (const r of repos) {
    for (const item of r.candidates) {
      const kind = item.kind === 'worktree' ? 'worktree' : 'branch';
      const key = `${kind}:${item.reason}`;
      const g = groups.get(key) ?? { key, kind, reason: item.reason, label: CLEANUP_REASON_LABEL[item.reason], items: [] };
      g.items.push(item);
      groups.set(key, g);
    }
  }
  const order = ['branch:merged', 'branch:gone', 'branch:stale', 'worktree:merged', 'worktree:idle', 'worktree:gone', 'worktree:stale'];
  return [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

/** The items a review starts with: every safe one. */
export function defaultCleanupSelection(repos: readonly GitRepoHygiene[]): Set<string> {
  return new Set(repos.flatMap((r) => r.candidates.filter((c) => c.safe).map((c) => c.id)));
}

const SCOPE_KEY = 'nekko.gitPanel.scope';

export function readScope(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): GitScope {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(SCOPE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return DEFAULT_GIT_SCOPE;
    const r = raw as Record<string, unknown>;
    const hiddenOrgs = Array.isArray(r.hiddenOrgs) ? r.hiddenOrgs.filter((v): v is string => typeof v === 'string') : [];
    return { hiddenOrgs, repo: typeof r.repo === 'string' && r.repo ? r.repo : null };
  } catch {
    return DEFAULT_GIT_SCOPE;
  }
}

export function writeScope(scope: GitScope, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(SCOPE_KEY, JSON.stringify(scope)); } catch { /* storage blocked: the scope lasts this session */ }
}

/** "4 min ago", "2 h ago": when the cleanup check last finished. */
export function agoLabel(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return tx('just now');
  const m = Math.round(s / 60);
  if (m < 60) return tx('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  return h < 48 ? tx('{n} h ago', { n: h }) : tx('{n} days ago', { n: Math.round(h / 24) });
}
