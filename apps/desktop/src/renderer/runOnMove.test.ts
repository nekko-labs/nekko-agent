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
});
