import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null, setItem: () => {} } }); });
import type { GitPr, GitThread } from '@nekko-agent/shared';
import { resetGitPanel, sendLabel, sendTarget, useGitPanel } from './gitPanelStore.js';
import { useStore } from '../../store.js';

const pr = (over: Partial<GitPr> = {}): GitPr => ({
  id: 'github:u', provider: 'github', url: 'https://github.com/nekko-labs/nekko-agent/pull/4181', org: 'nekko-labs', repo: 'nekko-labs/nekko-agent',
  number: 4181, title: 'Daemon: stream tool output', head: 'daemon/chunked', base: 'main', draft: false, ci: 'failing', review: 'none',
  comments: 1, unresolved: 1, mergeable: 'clean', canAdminMerge: false, autoMerge: false, methods: ['squash'], defaultMethod: 'squash', updatedAt: 1, ...over,
});
const opener = { id: 's-open', title: 'chunked-tool-output', prUrls: ['https://github.com/nekko-labs/nekko-agent/pull/4181'] };
const onBranch = { id: 's-branch', title: 'branch chat', prUrls: [], gitWorktrees: { f1: { branch: 'daemon/chunked' } } };
const folders = [{ id: 'other', repo: { fullName: 'nekko-labs/hypergate' } }, { id: 'agent', repo: { fullName: 'Nekko-Labs/Nekko-Agent' } }];

describe('where Send to agent goes', () => {
  it('the chat that opened the PR first, then a chat on its branch', () => {
    expect(sendTarget(pr(), [onBranch, opener], folders)).toEqual({ kind: 'chat', sessionId: 's-open', title: 'chunked-tool-output' });
    expect(sendTarget(pr(), [onBranch], folders)).toEqual({ kind: 'chat', sessionId: 's-branch', title: 'branch chat' });
  });

  it('a new chat in the folder of the same repository, matched without case', () => {
    expect(sendTarget(pr(), [], folders)).toEqual({ kind: 'new', workspaceId: 'agent' });
  });

  it('never another repository\'s folder', () => {
    expect(sendTarget(pr(), [], [folders[0]])).toEqual({ kind: 'none' });
    expect(sendTarget(pr(), [], [])).toEqual({ kind: 'none' });
  });

  it('names the target on the button', () => {
    expect(sendLabel({ kind: 'chat', sessionId: 'x', title: 'chunked-tool-output' })).toBe('Send to chunked-tool-output');
    expect(sendLabel({ kind: 'new', workspaceId: 'agent' })).toBe('Start a chat');
  });
});

describe('sending', () => {
  const thread: GitThread = { id: 't1', kind: 'review', path: 'crates/nekkod/src/tool.rs', line: 214, diffHunk: '- a\n+ b', resolved: false, canResolve: true,
    comments: [{ id: 'c1', author: 'mika', body: 'Chunks can split a UTF-8 char.', createdAt: 0, mine: false }] };
  let nekko: Record<string, ReturnType<typeof vi.fn>>;
  beforeEach(() => {
    resetGitPanel();
    nekko = { runningSessions: vi.fn(async () => []), queuePrompt: vi.fn(async () => {}), createSession: vi.fn(async () => ({ id: 's-new' })) };
    (globalThis as unknown as { window: { nekko: unknown } }).window.nekko = nekko;
    useStore.setState({ sessions: [opener] as never, settings: { workspaces: folders } as never, composerInbox: null as never, toasts: [] } as never);
    useStore.setState({ showNewChat: vi.fn(), refreshSessions: vi.fn(async () => {}) } as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('sends to an idle owning chat now, with the thread as context', async () => {
    await useGitPanel.getState().sendToAgent(pr(), { kind: 'thread', thread });
    const inbox = (useStore.getState() as unknown as { composerInbox: { sessionId: string; text: string; run: boolean } }).composerInbox;
    expect(inbox.sessionId).toBe('s-open');
    expect(inbox.run).toBe(true);
    expect(inbox.text).toContain('crates/nekkod/src/tool.rs:214');
    expect(inbox.text).toContain('Chunks can split a UTF-8 char.');
    expect(nekko.queuePrompt).not.toHaveBeenCalled();
    expect(useGitPanel.getState().sent.has(`${pr().url}:thread:t1`)).toBe(true);
  });

  it('queues for a running owning chat instead of interrupting it', async () => {
    nekko.runningSessions.mockResolvedValue(['s-open']);
    await useGitPanel.getState().sendToAgent(pr(), { kind: 'check', check: { name: 'ci · windows daemon', state: 'fail', link: 'https://x/log' } as never });
    expect(nekko.queuePrompt).toHaveBeenCalledWith('s-open', expect.stringContaining('ci · windows daemon'));
  });

  it('starts a chat in the repository folder, on the PR branch, when no chat owns it', async () => {
    useStore.setState({ sessions: [] as never } as never);
    await useGitPanel.getState().sendToAgent(pr(), { kind: 'thread', thread });
    expect(nekko.createSession).toHaveBeenCalledWith('agent');
    const inbox = (useStore.getState() as unknown as { composerInbox: { sessionId: string; text: string; run: boolean } }).composerInbox;
    expect(inbox).toMatchObject({ sessionId: 's-new', run: true });
    expect(inbox.text).toContain('`daemon/chunked`');
  });

  it('sends nothing when no folder is that repository', async () => {
    useStore.setState({ sessions: [] as never, settings: { workspaces: [folders[0]] } as never } as never);
    await useGitPanel.getState().sendToAgent(pr(), { kind: 'thread', thread });
    expect(nekko.createSession).not.toHaveBeenCalled();
    expect(useGitPanel.getState().sent.size).toBe(0);
  });
});
