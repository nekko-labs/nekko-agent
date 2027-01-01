import { afterEach, describe, expect, it } from 'vitest';
import { chatFamily, chatUsage, recordCallUsage, resetTokenRate, rootChat, tokenRate } from './tokenRate.js';

const call = (sessionId: string, tokens: Partial<Record<'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens', number>>) =>
  ({ type: 'call_usage' as const, sessionId, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, ...tokens });

afterEach(() => resetTokenRate());

describe('token rate', () => {
  const t0 = 1_000_000_000;
  it('counts everything a call sent and received, cache reads as cached', () => {
    recordCallUsage(call('a', { inputTokens: 2, cacheReadTokens: 100_000, cacheWriteTokens: 3000, outputTokens: 500 }), t0);
    const r = tokenRate(['a'], t0 + 1000, t0);
    expect(r).toMatchObject({ perMin: 103_502, total: 103_502, cached: 100_000, subagents: 0 });
  });
  it('rates the last minute, and keeps the reply total after the minute passes', () => {
    recordCallUsage(call('a', { outputTokens: 600 }), t0);
    recordCallUsage(call('a', { outputTokens: 400 }), t0 + 50_000);
    expect(tokenRate(['a'], t0 + 55_000, t0).perMin).toBe(1000);
    expect(tokenRate(['a'], t0 + 90_000, t0)).toMatchObject({ perMin: 400, total: 1000 });
  });
  it('counts only what came after the reply started', () => {
    recordCallUsage(call('a', { outputTokens: 700 }), t0 - 5000);
    recordCallUsage(call('a', { outputTokens: 300 }), t0 + 1000);
    expect(tokenRate(['a'], t0 + 2000, t0).total).toBe(300);
  });
  it('draws ten minutes as twenty bars, newest last', () => {
    recordCallUsage(call('a', { outputTokens: 10 }), t0 - 9.5 * 60_000);
    recordCallUsage(call('a', { outputTokens: 20 }), t0 - 1000);
    const { bars } = tokenRate(['a'], t0, 0);
    expect(bars).toHaveLength(20);
    expect(bars[0]).toBe(10);
    expect(bars[19]).toBe(20);
    expect(bars.reduce((x, y) => x + y)).toBe(30);
  });
  it('keeps a long reply\'s total once its calls fold into minutes', () => {
    recordCallUsage(call('a', { outputTokens: 1000, cacheReadTokens: 9000 }), t0);
    recordCallUsage(call('a', { outputTokens: 1 }), t0 + 30 * 60_000);
    expect(tokenRate(['a'], t0 + 30 * 60_000, t0 - 60_000)).toMatchObject({ total: 10_001, cached: 9000 });
  });
  it('adds sub-agents to their chat and says how many used tokens', () => {
    recordCallUsage(call('parent', { outputTokens: 100 }), t0);
    recordCallUsage(call('child', { outputTokens: 50 }), t0);
    const ids = chatFamily('parent', [{ id: 'parent' }, { id: 'child', parentSessionId: 'parent' }, { id: 'idle', parentSessionId: 'parent' }, { id: 'other' }]);
    expect(ids).toEqual(['parent', 'child', 'idle']);
    expect(tokenRate(ids, t0 + 1, t0)).toMatchObject({ perMin: 150, total: 150, subagents: 1 });
  });
  it('finds grandchildren and survives a loop in the links', () => {
    expect(chatFamily('a', [{ id: 'b', parentSessionId: 'a' }, { id: 'c', parentSessionId: 'b' }, { id: 'a', parentSessionId: 'c' }])).toEqual(['a', 'b', 'c']);
  });
});

describe('chat usage', () => {
  it('folds sub-agents into their top chat, ranks fastest first, and drops chats quiet for a minute', () => {
    const now = 2_000_000_000;
    recordCallUsage(call('slow', { outputTokens: 100 }), now - 1000);
    recordCallUsage(call('top', { cacheReadTokens: 50 }), now - 1000);
    recordCallUsage(call('kid', { cacheReadTokens: 80 }), now - 1000);
    recordCallUsage(call('grandkid', { cacheReadTokens: 20 }), now - 1000);
    recordCallUsage(call('old', { outputTokens: 999 }), now - 61_000);
    const sessions = [{ id: 'top' }, { id: 'kid', parentSessionId: 'top' }, { id: 'grandkid', parentSessionId: 'kid' }, { id: 'slow' }, { id: 'old' }];
    expect(chatUsage(now, sessions)).toEqual([{ id: 'top', perMin: 150, subagents: 2 }, { id: 'slow', perMin: 100, subagents: 0 }]);
  });
  it('finds the top chat even through a loop in the links', () => {
    expect(rootChat('a', [{ id: 'a', parentSessionId: 'b' }, { id: 'b', parentSessionId: 'a' }])).toMatch(/^[ab]$/);
    expect(rootChat('x', [])).toBe('x');
  });
});
