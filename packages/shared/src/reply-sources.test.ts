import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './chat.js';
import { mergeSources, sourcesByReply, sourcesOf } from './reply-sources.js';

const search = { name: 'web_search', input: { query: 'h200 price' } };
const CLAUDE_SEARCH = `Web search results for query: "h200 price"

Links: [{"title":"NEAR AI Cloud: GPU pricing","url":"https://cloud.near.ai/pricing#h200"},{"title":"H200 rental prices compared","url":"https://www.llm24.net/gpu/h200"}]

Prices run from $3 to $4.50 an hour.`;

describe('sourcesOf', () => {
  it('reads a fetch from its URL', () => {
    expect(sourcesOf({ name: 'fetch_url', input: { url: 'https://www.amcompute.com/h200' } })).toEqual([{ url: 'https://www.amcompute.com/h200', host: 'amcompute.com' }]);
  });

  it("reads Claude Code's WebSearch links with titles, without fragments", () => {
    expect(sourcesOf(search, CLAUDE_SEARCH)).toEqual([
      { url: 'https://cloud.near.ai/pricing', host: 'cloud.near.ai', title: 'NEAR AI Cloud: GPU pricing' },
      { url: 'https://www.llm24.net/gpu/h200', host: 'llm24.net', title: 'H200 rental prices compared' },
    ]);
  });

  it('falls back to markdown and bare links in other search output', () => {
    expect(sourcesOf(search, 'See [NEAR AI](https://near.ai/) and https://example.com/a.').map((s) => [s.url, s.title])).toEqual([
      ['https://near.ai/', 'NEAR AI'],
      ['https://example.com/a', undefined],
    ]);
  });

  it('ignores other tools, other schemes, and searches with no output', () => {
    expect(sourcesOf({ name: 'bash', input: { command: 'curl https://x.dev' } }, 'https://x.dev')).toEqual([]);
    expect(sourcesOf({ name: 'fetch_url', input: { url: 'file:///etc/passwd' } })).toEqual([]);
    expect(sourcesOf(search)).toEqual([]);
  });
  it('stays fast on hostile output (no backtracking scans)', () => {
    const search = { name: 'web_search', input: {} };
    const hostile = ['Links:['.repeat(20_000), '[!](http://'.repeat(20_000), 'https://a.dev/' + '!'.repeat(50_000)];
    const t0 = performance.now();
    for (const out of hostile) sourcesOf(search, out);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('mergeSources', () => {
  it('keeps the first order, skips repeats, and lets a later title fill in', () => {
    const a = { url: 'https://a.dev/', host: 'a.dev' };
    expect(mergeSources([a], [{ ...a, title: 'A' }, { url: 'https://b.dev/', host: 'b.dev' }])).toEqual([{ ...a, title: 'A' }, { url: 'https://b.dev/', host: 'b.dev' }]);
  });
});

describe('sourcesByReply', () => {
  const msg = (m: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage => ({ content: '', createdAt: 0, ...m });

  it("gives each turn's sources to its last reply, and nothing to turns that did not touch the web", () => {
    const messages = [
      msg({ id: 'u1', role: 'user', content: 'Who rents H200s?' }),
      msg({ id: 'a1', role: 'assistant', content: 'Searching.', toolCalls: [{ id: 's', ...search }, { id: 'f', name: 'fetch_url', input: { url: 'https://amcompute.com/' } }] }),
      msg({ id: 't1', role: 'tool', toolResult: { toolCallId: 's', output: CLAUDE_SEARCH } }),
      msg({ id: 't2', role: 'tool', toolResult: { toolCallId: 'f', output: 'https://amcompute.com/ (HTTP 200, 10 chars)\n\nhi' } }),
      msg({ id: 'a2', role: 'assistant', content: 'NEAR AI Cloud rents them.' }),
      msg({ id: 'u2', role: 'user', content: 'Thanks' }),
      msg({ id: 'a3', role: 'assistant', content: 'You are welcome.' }),
    ];
    const map = sourcesByReply(messages);
    expect([...map.keys()]).toEqual(['a2']);
    expect(map.get('a2')!.map((s) => s.host)).toEqual(['amcompute.com', 'cloud.near.ai', 'llm24.net']);
  });

  it('skips a failed search', () => {
    const map = sourcesByReply([
      msg({ id: 'a', role: 'assistant', content: 'Let me look.', toolCalls: [{ id: 's', ...search }] }),
      msg({ id: 't', role: 'tool', toolResult: { toolCallId: 's', output: CLAUDE_SEARCH, isError: true } }),
    ]);
    expect(map.size).toBe(0);
  });
});
