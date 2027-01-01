import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, ChatMessage } from '@nekko-agent/shared';
import { collectSessionPrUrls, extractPrUrls } from '../../../../../../packages/shared/src/pr.js';
import { __resetLiveRuns, applyEvent, getLiveRun } from '../../liveRuns.js';
import { SOURCES_SHOWN, SourcesRow } from './SourcesRow.js';
import { estimateRowHeight, toTranscriptRows } from './transcript.js';

vi.stubGlobal('requestAnimationFrame', () => 0);
vi.stubGlobal('cancelAnimationFrame', () => {});

const SEARCH = 'Links: [{"title":"NEAR AI Cloud: GPU pricing","url":"https://cloud.near.ai/pricing"},{"title":"H200 prices","url":"https://www.llm24.net/h200"}]';
const src = (host: string, title?: string) => ({ url: `https://${host}/`, host, ...(title ? { title } : {}) });

describe('SourcesRow', () => {
  it('numbers each page by its initial, number and bare host, with the title on hover', () => {
    const html = renderToStaticMarkup(<SourcesRow sources={[src('near.ai', 'NEAR AI'), src('llm24.net')]} />);
    expect(html).toContain('>Sources<');
    expect(html).toMatch(/title="NEAR AI\nhttps:\/\/near.ai\/"/);
    expect(html).toMatch(/reply-source-initial" aria-hidden="true">N<\/span><span class="reply-source-n">1<\/span><span class="reply-source-host">near.ai</);
    expect(html).toContain('<span class="reply-source-n">2</span><span class="reply-source-host">llm24.net</span>');
    expect(html).not.toContain('<img');
  });

  it('folds the rest behind +N, but never a lone one', () => {
    const many = Array.from({ length: SOURCES_SHOWN + 3 }, (_, i) => src(`s${i}.dev`));
    const html = renderToStaticMarkup(<SourcesRow sources={many} />);
    expect(html.match(/reply-source-host/g)).toHaveLength(SOURCES_SHOWN);
    expect(html).toContain('>+3<');
    const seven = renderToStaticMarkup(<SourcesRow sources={many.slice(0, SOURCES_SHOWN + 1)} />);
    expect(seven.match(/reply-source-host/g)).toHaveLength(SOURCES_SHOWN + 1);
  });

  it('draws nothing without sources', () => {
    expect(renderToStaticMarkup(<SourcesRow sources={[]} />)).toBe('');
  });
});

describe('where sources come from', () => {
  const msg = (id: string, role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, content, createdAt: 0, ...extra });

  it("puts a saved turn's sources on its reply row, and makes room for them", () => {
    const rows = toTranscriptRows([
      msg('u', 'user', 'Who rents H200s?'),
      msg('a1', 'assistant', '', { toolCalls: [{ id: 's', name: 'web_search', input: { query: 'h200' } }] }),
      msg('t', 'tool', '', { toolResult: { toolCallId: 's', output: SEARCH } }),
      msg('a2', 'assistant', 'NEAR AI Cloud rents them by the hour.'),
    ], extractPrUrls, collectSessionPrUrls);
    const reply = rows.find((r) => r.kind === 'msg' && r.message.id === 'a2');
    expect(reply?.kind === 'msg' && reply.sources?.map((s) => s.host)).toEqual(['cloud.near.ai', 'llm24.net']);
    const bare = { ...reply!, sources: undefined } as typeof reply;
    expect(estimateRowHeight(reply!, 600)).toBeGreaterThan(estimateRowHeight(bare!, 600));
  });

  it('fills in on the live run as pages are fetched and searches return', () => {
    __resetLiveRuns();
    const ev = (e: Omit<AgentEvent, 'sessionId'>) => applyEvent({ sessionId: 'x', ...e } as AgentEvent);
    ev({ type: 'tool_call', call: { id: 'f', name: 'fetch_url', input: { url: 'https://amcompute.com/' } } } as never);
    expect(getLiveRun('x')?.sources?.map((s) => s.host)).toEqual(['amcompute.com']);
    ev({ type: 'tool_call', call: { id: 's', name: 'web_search', input: { query: 'h200' } } } as never);
    ev({ type: 'tool_result', result: { toolCallId: 's', output: SEARCH } } as never);
    expect(getLiveRun('x')?.sources?.map((s) => s.host)).toEqual(['amcompute.com', 'cloud.near.ai', 'llm24.net']);
  });
});
