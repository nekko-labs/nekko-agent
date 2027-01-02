import { beforeEach, describe, expect, it } from 'vitest';
import type { Session, SessionSummary } from '@nekko-agent/shared';
import {
  MAX_BYTES,
  MAX_CHATS,
  __resetSessionCache,
  withSummaryFields,
  cachedBytes,
  cachedSessionIds,
  getCachedSession,
  putCachedSession,
  transcriptBytes,
} from './sessionCache.js';

const chat = (id: string, chars = 10): Session => ({
  id,
  title: id,
  messages: [{ id: `${id}_m`, role: 'assistant', content: 'x'.repeat(chars), createdAt: 0 }],
  createdAt: 0,
  updatedAt: 0,
});

describe('session cache', () => {
  beforeEach(() => __resetSessionCache());

  it('serves what it was given, newest copy first', () => {
    putCachedSession(chat('a'));
    const fresh = { ...chat('a'), title: 'renamed' };
    putCachedSession(fresh);
    expect(getCachedSession('a')).toBe(fresh);
    expect(getCachedSession('missing')).toBeUndefined();
  });

  it(`keeps at most ${MAX_CHATS} chats, dropping the least recently used`, () => {
    for (let i = 0; i < MAX_CHATS; i++) putCachedSession(chat(`c${i}`));
    getCachedSession('c0'); // touched, so c1 is now the oldest
    putCachedSession(chat('new'));
    const ids = cachedSessionIds();
    expect(ids).toHaveLength(MAX_CHATS);
    expect(ids).toContain('c0');
    expect(ids).not.toContain('c1');
    expect(ids[ids.length - 1]).toBe('new');
  });

  it('holds its text under the byte budget', () => {
    const big = Math.floor(MAX_BYTES / 2 / 2) - 1_000; // just under half the budget each
    putCachedSession(chat('a', big));
    putCachedSession(chat('b', big));
    expect(cachedSessionIds()).toEqual(['a', 'b']);
    putCachedSession(chat('c', big));
    expect(cachedSessionIds()).toEqual(['b', 'c']);
    expect(cachedBytes()).toBeLessThanOrEqual(MAX_BYTES);
  });

  it('keeps the chat just opened even when it alone is over budget', () => {
    putCachedSession(chat('small'));
    putCachedSession(chat('huge', MAX_BYTES));
    expect(cachedSessionIds()).toEqual(['huge']);
    expect(cachedBytes()).toBe(transcriptBytes(chat('huge', MAX_BYTES)));
  });
});

describe('withSummaryFields', () => {
  const base = (): Session => ({ id: 's', title: 'Old', createdAt: 0, updatedAt: 1, messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 0 }], notice: 'stale' } as unknown as Session);
  const summary = (extra: Record<string, unknown> = {}) => ({ id: 's', title: 'Old', createdAt: 0, updatedAt: 1, notice: 'stale', messageCount: 1, exchangeCount: 1, transcriptTokens: 3, stalled: false, prUrls: [], imageCount: 0, ...extra }) as unknown as SessionSummary;

  it('returns the same session when nothing but summary-only fields differ', () => {
    const s = base();
    expect(withSummaryFields(s, summary({ transcriptTokens: 99 }))).toBe(s);
  });

  it('takes a changed field and drops a cleared one, keeping the transcript object', () => {
    const s = base();
    const next = withSummaryFields(s, summary({ title: 'New', notice: undefined, updatedAt: 2 }));
    expect(next).not.toBe(s);
    expect(next!.title).toBe('New');
    expect(next!.messages).toBe(s.messages);
    const cleared = withSummaryFields(s, (() => { const { notice: _n, ...rest } = summary() as unknown as Record<string, unknown>; return rest as unknown as SessionSummary; })());
    expect('notice' in cleared!).toBe(false);
  });

  it('is null when the summary counts other messages than the copy holds', () => {
    expect(withSummaryFields(base(), summary({ messageCount: 3 }))).toBeNull();
  });

  it('is null when the notice is under a message the copy does not hold, one replaced in place', () => {
    const s = { ...base(), turnFailure: { message: 'x', afterMessageId: 'm1' } } as unknown as Session;
    expect(withSummaryFields(s, summary({ turnFailure: { message: 'x', afterMessageId: 'm2' } }))).toBeNull();
    // The same notice again is no news, whatever it is under.
    expect(withSummaryFields(s, summary({ turnFailure: { message: 'x', afterMessageId: 'm1' } }))).toBe(s);
  });

  it('counts the messages a connected computer left out, so a long chat is not read again', () => {
    const long = { ...base(), omittedMessages: 700 };
    expect(withSummaryFields(long, summary({ messageCount: 701 }))).toBe(long);
    const renamed = withSummaryFields(long, summary({ messageCount: 701, title: 'New' }));
    expect(renamed).toMatchObject({ title: 'New', omittedMessages: 700 });
    expect(withSummaryFields(long, summary({ messageCount: 702 })), 'a new message is still read').toBeNull();
  });
});
