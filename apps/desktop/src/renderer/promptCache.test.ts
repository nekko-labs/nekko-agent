import { describe, expect, it } from 'vitest';
import type { ChatMessage, TurnStats } from '@nekko-agent/shared';
import { DEFAULT_CACHE_TTL_MS, cacheTtlLookup, cacheTtlMs, chatCache, coldPrompts, formatCountdown, formatIdle, resendCost } from './promptCache.js';

const MIN = 60_000;
const stats = (over: Partial<TurnStats> = {}): TurnStats => ({
  providerId: 'claude', modelId: 'claude-sonnet-4-5', inputTokens: 10, outputTokens: 50, cacheReadTokens: 9000, cacheWriteTokens: 100, wallMs: 20_000, calls: 1, ...over,
});
const user = (id: string, at: number): ChatMessage => ({ id, role: 'user', content: 'hi', createdAt: at }) as ChatMessage;
const reply = (id: string, at: number, s?: TurnStats): ChatMessage => ({ id, role: 'assistant', content: 'ok', createdAt: at, ...(s ? { turnStats: s } : {}) }) as ChatMessage;
const ttl = cacheTtlLookup([{ id: 'claude', kind: 'anthropic' }, { id: 'oai', kind: 'openai' }], true);

describe('cacheTtlMs', () => {
  it('knows the providers Nekko marks for a 5-minute cache', () => {
    for (const kind of ['anthropic', 'bedrock', 'vertex', 'foundry'] as const) expect(cacheTtlMs(kind, 'x')).toBe(DEFAULT_CACHE_TTL_MS);
    expect(cacheTtlMs('openrouter', 'anthropic/claude-sonnet-4.5')).toBe(DEFAULT_CACHE_TTL_MS);
    expect(cacheTtlMs('openrouter', '~anthropic/claude-opus')).toBe(DEFAULT_CACHE_TTL_MS);
  });
  it('claims nothing where the lifetime is the provider’s own business', () => {
    for (const kind of ['openai', 'chatgpt', 'claude-code', 'ollama', 'llamacpp', 'acp-agent'] as const) expect(cacheTtlMs(kind, 'x')).toBeUndefined();
    expect(cacheTtlMs('openrouter', 'google/gemini-2.5-pro')).toBeUndefined();
  });
  it('is off with the Prompt caching switch', () => {
    expect(cacheTtlLookup([{ id: 'claude', kind: 'anthropic' }], false)('claude', 'm')).toBeUndefined();
  });
});

describe('chatCache', () => {
  it('runs five minutes from the end of the last reply (send time plus wall time)', () => {
    const c = chatCache([user('u', 1000), reply('a', 2000, stats({ wallMs: 30_000 }))], ttl);
    expect(c).toEqual({ providerId: 'claude', modelId: 'claude-sonnet-4-5', touchedAt: 31_000, expiresAt: 31_000 + 5 * MIN });
  });
  it('is null when the last reply reported no cache use', () => {
    expect(chatCache([user('u', 0), reply('a', 1, stats({ cacheReadTokens: 0, cacheWriteTokens: 0 }))], ttl)).toBeNull();
    expect(chatCache([user('u', 0), reply('a', 1, stats({ cacheReadTokens: undefined, cacheWriteTokens: undefined }))], ttl)).toBeNull();
  });
  it('is null on a provider without a known lifetime, or with no replies', () => {
    expect(chatCache([user('u', 0), reply('a', 1, stats({ providerId: 'oai' }))], ttl)).toBeNull();
    expect(chatCache([user('u', 0)], ttl)).toBeNull();
  });
  it('reads the latest reply, not an older cached one', () => {
    const msgs = [user('u1', 0), reply('a1', 1, stats()), user('u2', 10), reply('a2', 11, stats({ cacheReadTokens: 0, cacheWriteTokens: 0 }))];
    expect(chatCache(msgs, ttl)).toBeNull();
  });
});

describe('coldPrompts', () => {
  it('marks a prompt sent after the cache expired, with the idle time', () => {
    const msgs = [user('u1', 0), reply('a1', 1000, stats({ wallMs: 1000 })), user('u2', 1000 + 12 * MIN)];
    expect([...coldPrompts(msgs, ttl)]).toEqual([['u2', { idleMs: 12 * MIN, expiredAt: 1000 + 5 * MIN }]]);
  });
  it('leaves a prompt sent while warm, and the first prompt', () => {
    const msgs = [user('u1', 0), reply('a1', 1000, stats({ wallMs: 1000 })), user('u2', 1000 + 4 * MIN)];
    expect(coldPrompts(msgs, ttl).size).toBe(0);
  });
  it('needs the earlier reply to have used the cache', () => {
    const msgs = [user('u1', 0), reply('a1', 1000, stats({ wallMs: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 })), user('u2', 60 * MIN)];
    expect(coldPrompts(msgs, ttl).size).toBe(0);
  });
});

describe('formatting and cost', () => {
  it('formats', () => {
    expect(formatCountdown(245_000)).toBe('4:05');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(formatIdle(12 * MIN)).toBe('12 min');
    expect(formatIdle(125 * MIN)).toBe('2 h 5 min');
    expect(formatIdle(72 * 60 * MIN)).toBe('3 days');
  });
  it('prices a cold re-send above a warm one, and shows none on a subscription or unpriced model', () => {
    const c = resendCost('claude-sonnet-4-5', 100_000);
    expect(c).toBeDefined();
    expect(c!.cold).toBeGreaterThan(c!.warm);
    expect(resendCost('claude-sonnet-4-5', 100_000, 'subscription')).toBeUndefined();
    expect(resendCost('no-such-model-xyz', 100_000)).toBeUndefined();
  });
});
