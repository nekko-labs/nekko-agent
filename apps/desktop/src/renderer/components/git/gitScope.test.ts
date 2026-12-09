import { describe, expect, it } from 'vitest';
import type { GitPr, GitRepoHygiene } from '@nekko-agent/shared';
import { gitPrGroup, gitPrRef } from '@nekko-agent/shared';
import {
  DEFAULT_GIT_SCOPE, agoLabel, cleanupGroups, defaultCleanupSelection, gitOrgs, gitRepos, groupPrs, hygieneTotals, inScope, orgKey, readScope, toggleOrg, writeScope,
} from './gitScope.js';

function pr(over: Partial<GitPr> = {}): GitPr {
  const base: GitPr = {
    id: 'github:https://github.com/nekko-labs/hypergate/pull/312', provider: 'github', url: 'https://github.com/nekko-labs/hypergate/pull/312',
    org: 'nekko-labs', repo: 'nekko-labs/hypergate', number: 312, title: 'Vault: per-profile credential rotation', head: 'vault/rotate', base: 'main',
    draft: false, ci: 'passing', checks: { passed: 12, failed: 0, running: 0, total: 12 }, review: 'approved', comments: 3, unresolved: 0,
    mergeable: 'clean', canAdminMerge: false, canMerge: true, canAutoMerge: true, autoMerge: false, methods: ['squash', 'merge'], defaultMethod: 'squash', updatedAt: 1_000,
  };
  const out = { ...base, ...over };
  return { ...out, id: `${out.provider}:${out.url}` };
}

const failing = pr({ url: 'u/4181', repo: 'nekko-labs/nekko-agent', number: 4181, ci: 'failing', review: 'changesRequested', updatedAt: 5 });
const question = pr({ url: 'u/309', number: 309, unresolved: 1, updatedAt: 4 });
const running = pr({ url: 'u/4188', repo: 'nekko-labs/nekko-agent', number: 4188, ci: 'running', review: 'none', updatedAt: 3 });
const needsReview = pr({ url: 'u/88', repo: 'nekko-labs/vaizer', number: 88, review: 'required', canAdminMerge: true, updatedAt: 2 });
const draft = pr({ url: 'u/57', repo: 'nekko-labs/getsu', number: 57, draft: true, ci: 'none', review: 'none', updatedAt: 1 });
const gitlab = pr({ provider: 'gitlab', url: 'g/142', org: 'acme', repo: 'acme/platform', number: 142, review: 'none', updatedAt: 6 });
const ALL = [failing, question, running, needsReview, draft, gitlab, pr()];

describe('grouping', () => {
  it('puts failing checks, requested changes, open threads and conflicts under Needs you', () => {
    expect(gitPrGroup(failing)).toBe('needsYou');
    expect(gitPrGroup(question)).toBe('needsYou');
    expect(gitPrGroup(pr({ mergeable: 'conflicts' }))).toBe('needsYou');
  });

  it('calls a PR ready only when it is not a draft, checks pass (or there are none) and no review is missing', () => {
    expect(gitPrGroup(pr())).toBe('ready');
    expect(gitPrGroup(gitlab)).toBe('ready');
    expect(gitPrGroup(running)).toBe('waiting');
    expect(gitPrGroup(needsReview)).toBe('waiting');
    expect(gitPrGroup(draft)).toBe('waiting');
    expect(gitPrGroup(pr({ mergeable: 'blocked' }))).toBe('waiting');
  });

  it('groups in the fixed order, newest first in each', () => {
    const groups = groupPrs(ALL, DEFAULT_GIT_SCOPE);
    expect(groups.map((g) => g.label)).toEqual(['Needs you', 'Ready to merge', 'Waiting']);
    expect(groups[0].prs.map((p) => p.number)).toEqual([4181, 309]);
    expect(groups[1].prs.map((p) => p.number)).toEqual([312, 142]);
    expect(groups[2].prs.map((p) => p.number)).toEqual([4188, 88, 57]);
  });

  it('uses # for GitHub and ! for GitLab', () => {
    expect(gitPrRef(failing)).toBe('#4181');
    expect(gitPrRef(gitlab)).toBe('!142');
  });
});

describe('scope', () => {
  it('lists every org with open PRs, most first, all on by default', () => {
    expect(gitOrgs(ALL, DEFAULT_GIT_SCOPE).map((o) => [o.name, o.provider, o.open, o.on])).toEqual([
      ['nekko-labs', 'github', 6, true],
      ['acme', 'gitlab', 1, true],
    ]);
  });

  it('switching an org off hides its PRs and its repositories, and clears a picked repository in it', () => {
    const picked = { hiddenOrgs: [], repo: 'acme/platform' };
    const off = toggleOrg(picked, orgKey('gitlab', 'acme'), false);
    expect(off).toEqual({ hiddenOrgs: ['gitlab:acme'], repo: null });
    expect(inScope(gitlab, off)).toBe(false);
    expect(gitRepos(ALL, off).map((r) => r.repo)).not.toContain('acme/platform');
    expect(toggleOrg(off, 'gitlab:acme', true)).toEqual({ hiddenOrgs: [], repo: null });
  });

  it('a picked repository narrows to it', () => {
    const scope = { hiddenOrgs: [], repo: 'nekko-labs/nekko-agent' };
    expect(groupPrs(ALL, scope).flatMap((g) => g.prs).map((p) => p.number)).toEqual([4181, 4188]);
    expect(gitRepos(ALL, DEFAULT_GIT_SCOPE).find((r) => r.repo === 'nekko-labs/nekko-agent')?.open).toBe(2);
  });

  it('remembers the scope, and reads anything malformed as all repos', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    writeScope({ hiddenOrgs: ['github:x'], repo: 'x/y' }, storage);
    expect(readScope(storage)).toEqual({ hiddenOrgs: ['github:x'], repo: 'x/y' });
    store.set('nekko.gitPanel.scope', '{"hiddenOrgs":"nope","repo":7}');
    expect(readScope(storage)).toEqual(DEFAULT_GIT_SCOPE);
    store.set('nekko.gitPanel.scope', 'not json');
    expect(readScope(storage)).toEqual(DEFAULT_GIT_SCOPE);
  });
});

describe('cleanup', () => {
  const repo = (over: Partial<GitRepoHygiene>): GitRepoHygiene => ({
    repo: 'nekko-labs/nekko-agent', path: '/c/nekko-agent', provider: 'github', state: 'done', branches: { local: 31, remote: 212 }, worktrees: { local: 14, remote: [] }, candidates: [], kept: [], ...over,
  });
  const item = (kind: 'localBranch' | 'remoteBranch' | 'worktree', name: string, reason: 'merged' | 'gone' | 'stale' | 'idle', safe = reason !== 'stale') =>
    ({ id: `${kind}:/c/nekko-agent:${name}`, kind, repoPath: '/c/nekko-agent', name, reason, sha: 'abc', safe });
  const repos = [
    repo({ candidates: [item('remoteBranch', 'a', 'merged'), item('localBranch', 'b', 'gone'), item('localBranch', 'c', 'stale'), item('worktree', '.worktrees/d', 'idle')] }),
    repo({ repo: 'nekko-labs/vaizer', path: '/c/vaizer', state: 'checking', branches: { local: 0, remote: 0 }, worktrees: { local: 0, remote: [] } }),
    repo({ repo: 'acme/infra', path: '/c/infra', state: 'error', error: 'no access', branches: { local: 3, remote: 9 }, worktrees: { local: 1, remote: [] } }),
  ];

  it('adds up the counts and says how many repositories are still being checked', () => {
    expect(hygieneTotals(repos)).toEqual({ branches: { local: 34, remote: 221, canGo: 3 }, worktrees: { local: 15, remoteTotal: 0, remoteIdle: 0, canGo: 1 }, pending: 1, errors: 1 });
  });

  it('groups what can go by kind and reason, branches first, and preselects only the safe ones', () => {
    expect(cleanupGroups(repos).map((g) => [g.key, g.items.length])).toEqual([['branch:merged', 1], ['branch:gone', 1], ['branch:stale', 1], ['worktree:idle', 1]]);
    expect([...defaultCleanupSelection(repos)].sort()).toEqual(['localBranch:/c/nekko-agent:b', 'remoteBranch:/c/nekko-agent:a', 'worktree:/c/nekko-agent:.worktrees/d']);
  });

  it('says when the check last finished in words', () => {
    expect(agoLabel(0, 30_000)).toBe('just now');
    expect(agoLabel(0, 4 * 60_000)).toBe('4 min ago');
    expect(agoLabel(0, 3 * 3_600_000)).toBe('3 h ago');
    expect(agoLabel(0, 72 * 3_600_000)).toBe('3 days ago');
  });
});
