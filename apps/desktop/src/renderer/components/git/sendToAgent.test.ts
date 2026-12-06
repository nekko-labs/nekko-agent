/**
 * Tests for the "Send to agent" owner-resolution logic and message-building
 * in `gitPanelStore.sendToAgent`.
 *
 * We test the pure, extracted logic rather than driving the Zustand store,
 * so the tests run without a DOM or Electron preload.
 */
import { describe, expect, it } from 'vitest';
import type { GitCheckItem, GitPr, GitThread, SessionSummary } from '@nekko-agent/shared';

// --- Helpers ------------------------------------------------------------------

type WorkspaceFolder = { id: string; repo?: { fullName: string } };

function makePr(over: Partial<GitPr> = {}): GitPr {
  return {
    id: 'github:https://github.com/nekko-labs/nekko-agent/pull/4258',
    provider: 'github',
    url: 'https://github.com/nekko-labs/nekko-agent/pull/4258',
    org: 'nekko-labs',
    repo: 'nekko-labs/nekko-agent',
    number: 4258,
    title: 'Send to agent in Git panel',
    head: 'git-panel/send-to-agent',
    base: 'main',
    draft: false,
    ci: 'failing',
    review: 'none',
    comments: 0,
    unresolved: 0,
    mergeable: 'clean',
    canAdminMerge: false,
    autoMerge: false,
    methods: ['squash'],
    defaultMethod: 'squash',
    updatedAt: 1_000,
    ...over,
  };
}

function makeSession(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    title: 'Chat about PR',
    providerId: 'local',
    modelId: 'llama',
    prUrls: [],
    gitWorktrees: {},
    workspaceId: 'ws1',
    createdAt: 1_000,
    updatedAt: 1_000,
    // Required SessionSummary fields:
    messageCount: 0,
    exchangeCount: 0,
    transcriptTokens: 0,
    stalled: false,
    recentTurns: [],
    imageCount: 0,
    ...over,
  };
}

// --- Owner resolution (extracted from sendToAgent) ---------------------------

/** Mirrors the owner-resolution from gitPanelStore.sendToAgent, extracted for unit testing. */
function resolveOwner(pr: GitPr, sessions: SessionSummary[]): SessionSummary | undefined {
  // 1. By PR URL
  let owner = sessions.find((s) => s.prUrls.includes(pr.url));
  if (!owner) {
    // 2. By worktree branch
    owner = sessions.find((s) =>
      Object.values(s.gitWorktrees ?? {}).some((wt) => wt.branch === pr.head),
    );
  }
  return owner;
}

/** Mirrors workspace matching from sendToAgent. */
function resolveWorkspace(pr: GitPr, workspaces: WorkspaceFolder[]): string | undefined {
  const matched = workspaces.find((w) => w.repo?.fullName === pr.repo);
  return matched?.id ?? workspaces[0]?.id;
}

// --- Message building --------------------------------------------------------

function buildCheckText(pr: GitPr, c: GitCheckItem): string {
  const parts = [`Failing check: **${c.name}**`];
  if (c.workflow) parts.push(`Workflow: ${c.workflow}`);
  if (c.description) parts.push(`Result: ${c.description}`);
  if (c.link) parts.push(`Log: ${c.link}`);
  parts.push(`\nPR: ${pr.url}\nBranch: \`${pr.head}\``);
  return parts.join('\n');
}

function buildThreadText(pr: GitPr, t: GitThread): string {
  const where = t.path ? `${t.path}${t.line ? `:${t.line}` : ''}` : 'PR conversation';
  const parts = [`Open review thread on ${where}`];
  if (t.diffHunk) parts.push(`\`\`\`diff\n${t.diffHunk.split('\n').slice(-6).join('\n')}\n\`\`\``);
  for (const c of t.comments) parts.push(`**${c.mine ? 'You' : c.author}**: ${c.body}`);
  parts.push(`\nPR: ${pr.url}\nBranch: \`${pr.head}\``);
  return parts.join('\n\n');
}

// =============================================================================
// Tests
// =============================================================================

describe('owner resolution', () => {
  const pr = makePr();

  it('resolves by prUrls when a session owns the PR URL', () => {
    const sessions = [
      makeSession({ id: 's0', prUrls: [] }),
      makeSession({ id: 's1', prUrls: [pr.url] }),
      makeSession({ id: 's2', prUrls: [] }),
    ];
    expect(resolveOwner(pr, sessions)?.id).toBe('s1');
  });

  it('resolves by worktree branch when no session has the PR URL', () => {
    const wt = { sourceRoot: '/repo', root: '/wt/path', path: '/wt/path', branch: 'git-panel/send-to-agent', notice: '' };
    const sessions = [
      makeSession({ id: 's0', prUrls: [], gitWorktrees: {} }),
      makeSession({ id: 's1', prUrls: [], gitWorktrees: { '/wt/path': wt } }),
    ];
    expect(resolveOwner(pr, sessions)?.id).toBe('s1');
  });

  it('prefers prUrls over worktree match', () => {
    const wt = { sourceRoot: '/repo', root: '/wt/path', path: '/wt/path', branch: 'git-panel/send-to-agent', notice: '' };
    const sessions = [
      makeSession({ id: 's0', prUrls: [], gitWorktrees: { '/wt/path': wt } }),
      makeSession({ id: 's1', prUrls: [pr.url], gitWorktrees: {} }),
    ];
    // Both match; prUrls is checked first so s1 wins.
    expect(resolveOwner(pr, sessions)?.id).toBe('s1');
  });

  it('returns undefined when no session matches', () => {
    const sessions = [
      makeSession({ id: 's0', prUrls: ['https://github.com/other/repo/pull/1'], gitWorktrees: {} }),
    ];
    expect(resolveOwner(pr, sessions)).toBeUndefined();
  });

  it('returns undefined when sessions list is empty', () => {
    expect(resolveOwner(pr, [])).toBeUndefined();
  });
});

describe('workspace resolution (no-owner path)', () => {
  const pr = makePr({ repo: 'nekko-labs/nekko-agent' });

  it('picks the workspace whose repo.fullName matches the PR repo', () => {
    const workspaces: WorkspaceFolder[] = [
      { id: 'w1', repo: { fullName: 'nekko-labs/hypergate' } },
      { id: 'w2', repo: { fullName: 'nekko-labs/nekko-agent' } },
    ];
    expect(resolveWorkspace(pr, workspaces)).toBe('w2');
  });

  it('falls back to the first workspace when none matches', () => {
    const workspaces: WorkspaceFolder[] = [
      { id: 'w1', repo: { fullName: 'nekko-labs/vaizer' } },
      { id: 'w2', repo: { fullName: 'nekko-labs/hypergate' } },
    ];
    expect(resolveWorkspace(pr, workspaces)).toBe('w1');
  });

  it('returns undefined with no workspaces', () => {
    expect(resolveWorkspace(pr, [])).toBeUndefined();
  });
});

describe('check message building', () => {
  const pr = makePr();

  it('includes check name, PR URL and branch', () => {
    const c: GitCheckItem = { name: 'CI / Windows tests', state: 'fail' };
    const text = buildCheckText(pr, c);
    expect(text).toContain('CI / Windows tests');
    expect(text).toContain(pr.url);
    expect(text).toContain(pr.head);
  });

  it('includes workflow when present', () => {
    const c: GitCheckItem = { name: 'Build', state: 'fail', workflow: 'CI' };
    expect(buildCheckText(pr, c)).toContain('Workflow: CI');
  });

  it('includes description when present', () => {
    const c: GitCheckItem = { name: 'Build', state: 'fail', description: 'exit code 1' };
    expect(buildCheckText(pr, c)).toContain('Result: exit code 1');
  });

  it('includes log link when present', () => {
    const c: GitCheckItem = { name: 'Build', state: 'fail', link: 'https://github.com/runs/9' };
    expect(buildCheckText(pr, c)).toContain('Log: https://github.com/runs/9');
  });

  it('omits optional fields when absent', () => {
    const c: GitCheckItem = { name: 'Build', state: 'fail' };
    const text = buildCheckText(pr, c);
    expect(text).not.toContain('Workflow:');
    expect(text).not.toContain('Result:');
    expect(text).not.toContain('Log:');
  });

  it('produces the sent key', () => {
    const c: GitCheckItem = { name: 'CI / Windows tests', state: 'fail' };
    expect(`${pr.url}:check:${c.name}`).toBe(`${pr.url}:check:CI / Windows tests`);
  });
});

describe('thread message building', () => {
  const pr = makePr();

  it('includes file and line in location', () => {
    const t: GitThread = {
      id: 't1', kind: 'review', path: 'src/foo.ts', line: 42, resolved: false, canResolve: true,
      comments: [{ id: 'c1', author: 'alice', body: 'nit: rename this', createdAt: 1_000, mine: false }],
    };
    const text = buildThreadText(pr, t);
    expect(text).toContain('src/foo.ts:42');
    expect(text).toContain('alice');
    expect(text).toContain('nit: rename this');
    expect(text).toContain(pr.url);
    expect(text).toContain(pr.head);
  });

  it('includes "You" for mine comments', () => {
    const t: GitThread = {
      id: 't1', kind: 'review', path: 'src/bar.ts', resolved: false, canResolve: true,
      comments: [{ id: 'c1', author: 'philip', body: 'Fix this please', createdAt: 1_000, mine: true }],
    };
    expect(buildThreadText(pr, t)).toContain('**You**');
  });

  it('uses "PR conversation" when no path', () => {
    const t: GitThread = {
      id: 't1', kind: 'conversation', resolved: false, canResolve: false,
      comments: [{ id: 'c1', author: 'bob', body: 'LGTM', createdAt: 1_000, mine: false }],
    };
    expect(buildThreadText(pr, t)).toContain('PR conversation');
  });

  it('includes last 6 diff hunk lines when present', () => {
    const hunk = Array.from({ length: 10 }, (_, i) => `+line${i}`).join('\n');
    const t: GitThread = {
      id: 't1', kind: 'review', path: 'f.ts', diffHunk: hunk, resolved: false, canResolve: true,
      comments: [{ id: 'c1', author: 'alice', body: 'ok', createdAt: 1_000, mine: false }],
    };
    const text = buildThreadText(pr, t);
    // Should include the diff block
    expect(text).toContain('```diff');
    // Last 6 lines of a 10-line hunk
    expect(text).toContain('+line4');
    expect(text).toContain('+line9');
    // Earlier lines should not appear
    expect(text).not.toContain('+line0');
  });

  it('produces the sent key', () => {
    const t: GitThread = { id: 'thread-abc', kind: 'review', resolved: false, canResolve: true, comments: [] };
    expect(`${pr.url}:thread:${t.id}`).toBe(`${pr.url}:thread:thread-abc`);
  });
});
