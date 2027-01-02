import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionSummary } from '@nekko-agent/shared';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
});
vi.mock('./hostDraft.js', () => {
  const live = { text: '', images: [], videos: [], paths: [] };
  return { liveDraft: () => live, seedHostDraft() {}, pauseHostDraft: async () => ({ resume() {}, finish() {} }) };
});
const { useStore } = await import('./store.js');
const { windowKey } = await import('./windowKeys.js');
const { getCachedSession } = await import('./sessionCache.js');
const { moveBlankChat } = await import('./components/RunOnPicker.js');

const blank = { id: 'here_1', title: 'New chat', createdAt: 1, updatedAt: 1, messages: [] } as Session;
const there = { id: 'desk:abc', title: 'New chat', createdAt: 2, updatedAt: 2, messages: [] } as Session;

describe('switching a blank chat to another computer', () => {
  beforeEach(() => {
    useStore.setState({ sessions: [blank as unknown as SessionSummary], workspaces: [], activeWorkspaceId: null, activeSessionId: blank.id });
  });

  it('keeps the new chat listed even when that computer has not listed it yet', async () => {
    window.nekko = {
      getSession: vi.fn(async (id: string) => (id === blank.id ? blank : there)),
      getComposerDraft: vi.fn(async () => ({ revision: '', draft: null })),
      createSessionOn: vi.fn(async () => there),
      // The other computer's cached list does not hold its new chat yet.
      listSessionSummaries: vi.fn(async () => [blank as unknown as SessionSummary]),
      deleteSession: vi.fn(async () => true),
    } as unknown as typeof window.nekko;
    await moveBlankChat(blank.id, 'desk');
    expect(useStore.getState().activeSessionId).toBe('desk:abc');
    expect(useStore.getState().sessions.some((s) => s.id === 'desk:abc')).toBe(true);
    expect(useStore.getState().sessions.some((s) => s.id === blank.id)).toBe(false);
  });

  it('goes on in the same window, painted from the new chat', async () => {
    useStore.setState({ view: 'command', focusRequest: null } as never);
    window.nekko = {
      getSession: vi.fn(async (id: string) => (id === 'here_2' ? { ...blank, id } : there)),
      getComposerDraft: vi.fn(async () => ({ revision: '', draft: null })),
      createSessionOn: vi.fn(async () => ({ ...there, id: 'desk:two' })),
      deleteSession: vi.fn(async () => true),
    } as unknown as typeof window.nekko;
    await moveBlankChat('here_2', 'desk');
    expect(windowKey('desk:two')).toBe('here_2');
    expect(getCachedSession('desk:two')?.id).toBe('desk:two');
    expect(useStore.getState().focusRequest).toMatchObject({ sessionId: 'desk:two', replaces: 'here_2' });
  });

  it('leaves the chat and its window alone when the other computer refuses', async () => {
    const pushToast = vi.fn();
    useStore.setState({ pushToast } as never);
    window.nekko = {
      getSession: vi.fn(async (id: string) => ({ ...blank, id })),
      getComposerDraft: vi.fn(async () => ({ revision: '', draft: null })),
      createSessionOn: vi.fn(async () => { throw new Error('That computer is offline.'); }),
      deleteSession: vi.fn(async () => true),
    } as unknown as typeof window.nekko;
    await moveBlankChat(blank.id, 'desk');
    expect(useStore.getState().activeSessionId).toBe(blank.id);
    expect(window.nekko.deleteSession).not.toHaveBeenCalled();
    expect(pushToast).toHaveBeenCalledWith('error', 'That computer is offline.');
  });

  it('stays put when the folder chosen on this computer is gone', async () => {
    const pushToast = vi.fn();
    useStore.setState({ pushToast } as never);
    const createSession = vi.fn(async () => { throw new Error('Workspace not found'); });
    window.nekko = {
      getSession: vi.fn(async (id: string) => ({ ...blank, id })),
      getComposerDraft: vi.fn(async () => ({ revision: '', draft: null })),
      createSession,
      deleteSession: vi.fn(async () => true),
    } as unknown as typeof window.nekko;
    await moveBlankChat(blank.id, null, 'gone');
    expect(createSession.mock.calls).toEqual([['gone']]);
    expect(useStore.getState().activeSessionId).toBe(blank.id);
    expect(window.nekko.deleteSession).not.toHaveBeenCalled();
    expect(pushToast).toHaveBeenCalledWith('error', 'Workspace not found');
  });
});
