import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '@nekko-agent/shared';
import { closedChatIds, emptyChatsToDelete, isUntouchedChat, STALE_EMPTY_CHAT_MS } from './emptyChats.js';

const chat = (over: Partial<SessionSummary> = {}): SessionSummary =>
  ({ id: 'a', title: 'New chat', updatedAt: 0, messageCount: 0, exchangeCount: 0, imageCount: 0, ...over }) as SessionSummary;

const none = new Set<string>();

describe('isUntouchedChat', () => {
  it('is true for a brand new chat', () => expect(isUntouchedChat(chat())).toBe(true));
  it.each([
    ['a draft on the host', { hasComposerDraft: true }],
    ['a message', { messageCount: 1, exchangeCount: 1 }],
    ['a queued message', { queue: [{ id: 'q', text: 'hi' }] }],
    ['a running turn', { activeRun: { startedAt: 1 } }],
    ['archived', { archivedAt: 5 }],
    ['pinned', { pinned: true }],
    ['a tag', { tags: ['x'] }],
    ['attached files', { attachedPaths: ['/a'] }],
    ['a task', { taskId: 't' }],
    ['a parent', { parentSessionId: 'p' }],
    ['a PR stack', { gitStackParent: { workspaceId: 'w', url: 'u', branch: 'b', sha: 's' } }],
    ['a picture', { imageCount: 1 }],
  ] as [string, Partial<SessionSummary>][])('is false with %s', (_n, over) => expect(isUntouchedChat(chat(over))).toBe(false));
});

describe('emptyChatsToDelete', () => {
  const base = { sessions: [chat()], openIds: none, draftIds: none, busyIds: none };
  it('deletes an untouched chat that is closed', () => expect(emptyChatsToDelete(base)).toEqual(['a']));
  it('keeps an open chat', () => expect(emptyChatsToDelete({ ...base, openIds: new Set(['a']) })).toEqual([]));
  it('keeps a chat with a composer draft', () => expect(emptyChatsToDelete({ ...base, draftIds: new Set(['a']) })).toEqual([]));
  it('keeps a chat that is being sent', () => expect(emptyChatsToDelete({ ...base, busyIds: new Set(['a']) })).toEqual([]));
  it('honours the only list', () => expect(emptyChatsToDelete({ ...base, only: new Set(['b']) })).toEqual([]));
  it('leaves recent chats when staleOnly', () => {
    expect(emptyChatsToDelete({ ...base, staleOnly: true, now: STALE_EMPTY_CHAT_MS - 1 })).toEqual([]);
    expect(emptyChatsToDelete({ ...base, staleOnly: true, now: STALE_EMPTY_CHAT_MS })).toEqual(['a']);
  });
});

describe('closedChatIds', () => {
  it('lists ids that left', () => expect([...closedChatIds(new Set(['a', 'b']), new Set(['b']))]).toEqual(['a']));
});
