import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nekko-agent/shared';
import { CompactionSummary } from './CompactionSummary.js';

vi.mock('../Markdown.js', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }));

const message = { id: 'summary', role: 'system', content: 'Private summary body', createdAt: 1793757600000, compaction: { summarized: 198 } } as ChatMessage;
describe('CompactionSummary', () => {
  for (const latest of [true, false]) {
    it(`starts ${latest ? 'latest' : 'earlier'} compaction collapsed without rendering the summary`, () => {
      const html = renderToStaticMarkup(<CompactionSummary message={message} latest={latest} />);
      expect(html).toContain('Conversation compacted');
      expect(html).toContain('198 earlier messages summarized');
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('aria-controls=');
      expect(html).toContain('Show summary');
      expect(html).not.toContain(message.content);
      expect(html).not.toContain('role="separator"');
    });
  }
  it('handles one summarized message and missing metadata', () => {
    expect(renderToStaticMarkup(<CompactionSummary message={{ ...message, compaction: { ...message.compaction!, summarized: 1 } }} latest />)).toContain('1 earlier message summarized');
    expect(renderToStaticMarkup(<CompactionSummary message={{ ...message, compaction: undefined }} latest />)).toContain('Earlier conversation summarized');
  });
  it('distinguishes the actual completion from the cut and supports partial or absent counts', () => {
    const render = (result: ChatMessage['compaction'], content = 'summary') => renderToStaticMarkup(
      <CompactionSummary message={{ ...message, content, compaction: result }} latest />);
    const old = render(message.compaction);
    expect(old).not.toContain('<time');
    expect(old).not.toContain('tokens');
    const marker = render({ summarized: 2, estimated: true, completedAt: 123456, tokensBefore: 900, tokensAfter: 43 });
    expect(marker).toContain('Estimated context: 900 → 43 tokens');
    expect(marker).toContain(new Date(123456).toISOString());
    expect(marker).toContain('paper-cut-table');
    expect(marker).not.toContain('data-fresh');
    const empty = render({ summarized: 0, tokensAfter: 83 }, '  ');
    expect(empty).toContain('New context: 83 tokens');
    expect(empty).not.toContain('<button');
  });
  it('pulls apart only the latest compaction, and only as it finishes', () => {
    const at = (completedAt: number, latest = true) => renderToStaticMarkup(
      <CompactionSummary message={{ ...message, compaction: { summarized: 2, completedAt } }} latest={latest} />);
    expect(at(Date.now())).toContain('data-fresh');
    expect(at(Date.now(), false)).not.toContain('data-fresh');
    expect(at(Date.now() - 60_000)).not.toContain('data-fresh');
  });
  it("says when Claude Code compacted a Claude Agent chat itself, and how far the context fell", () => {
    const auto = { ...message, compaction: { summarized: 40, by: 'claude-code', trigger: 'auto', tokensBefore: 968_000, tokensAfter: 41_250 } } as ChatMessage;
    const html = renderToStaticMarkup(<CompactionSummary message={auto} latest />);
    expect(html).toContain('Claude Code compacted the conversation');
    expect(html).toContain('Automatically, near the context limit · 40 earlier messages summarized');
    expect(html).toContain('Context: ' + (968000).toLocaleString() + ' → ' + (41250).toLocaleString() + ' tokens');
    expect(html).toContain(new Date(message.createdAt).toISOString());
    const manual = { ...auto, compaction: { summarized: 3, by: 'claude-code', trigger: 'manual' } } as ChatMessage;
    expect(renderToStaticMarkup(<CompactionSummary message={manual} latest />)).toContain('On /compact · 3 earlier messages summarized');
    // Older Claude Code printed no summary: no toggle for an empty one.
    expect(renderToStaticMarkup(<CompactionSummary message={{ ...auto, content: '' }} latest />)).not.toContain('Show summary');
  });
});
