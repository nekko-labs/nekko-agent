import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CacheChip, CacheExpiredNote, CacheGapDivider } from './CacheExpiry.js';

const now = Date.now();
const warm = { providerId: 'claude', modelId: 'claude-sonnet-4-5', touchedAt: now - 60_000, expiresAt: now + 4 * 60_000 };
const ending = { ...warm, touchedAt: now - 4.5 * 60_000, expiresAt: now + 30_000 };
const gone = { ...warm, touchedAt: now - 10 * 60_000, expiresAt: now - 5 * 60_000 };
const note = (over: Partial<React.ComponentProps<typeof CacheExpiredNote>> = {}) => renderToStaticMarkup(
  <CacheExpiredNote cache={gone} tokens={48_000} conversationTokens={40_000} onNewChat={() => {}} onSummarize={() => {}} {...over} />,
);

describe('cache chip', () => {
  it('counts down while warm and turns to its warning tone in the last minute', () => {
    const html = renderToStaticMarkup(<CacheChip cache={warm} tokens={48_000} />);
    expect(html).toContain('data-cache-chip="warm"');
    expect(html).toMatch(/cache [34]:\d\d/);
    expect(html).toContain('reuses about 48');
    expect(renderToStaticMarkup(<CacheChip cache={ending} tokens={48_000} />)).toContain('data-cache-chip="ending"');
  });
  it('is gone once the cache is cold', () => {
    expect(renderToStaticMarkup(<CacheChip cache={gone} tokens={48_000} />)).toBe('');
  });
  it('shows no price on a subscription', () => {
    expect(renderToStaticMarkup(<CacheChip cache={warm} tokens={48_000} auth="subscription" />)).not.toContain('$');
  });
});

describe('cache expired note', () => {
  it('says what the next message re-sends and suggests a new chat for a long one', () => {
    const html = note();
    expect(html).toContain('Cache expired');
    expect(html).toContain('re-sends about 48');
    expect(html).toContain('$');
    expect(html).toContain('A new chat is cheaper');
    expect(html).toContain('New chat');
    expect(html).toContain('Summarize into new chat');
  });
  it('does not push a new chat when there is little conversation to leave behind', () => {
    const html = note({ conversationTokens: 3_000 });
    expect(html).toContain('Cache expired');
    expect(html).not.toContain('New chat');
  });
  it('drops the summary where Nekko does not compact, and the price on a subscription', () => {
    expect(note({ onSummarize: undefined })).not.toContain('Summarize into new chat');
    expect(note({ auth: 'subscription' })).not.toContain('$');
  });
  it('never claims zero tokens when the estimate is missing', () => {
    expect(note({ tokens: 0 })).toContain('re-sends the whole chat');
  });
});

describe('earlier expiry divider', () => {
  it('names the idle stretch', () => {
    expect(renderToStaticMarkup(<CacheGapDivider idleMs={12 * 60_000} />)).toContain('idle 12 min');
  });
});
