import { describe, expect, it } from 'vitest';
import { contextBundleOf, type ContextBundle } from './context.js';
import { phoneContextView } from './phone-views.js';

const item = (id: string, source: ContextBundle['items'][number]['source'], tokens: number, included = true) => ({
  id, source, label: `/Users/someone/${id}`, origin: `/Users/someone/${id}`, tokens, pinned: false, included, preview: 'secret text',
});

const local: ContextBundle = {
  contextWindow: 131072,
  totalTokens: 1400,
  items: [item('a', 'conversation', 1000), item('b', 'memory', 300), item('c', 'guideline', 100), item('d', 'attached-file', 500, false)],
};

describe('contextBundleOf', () => {
  it('passes this computer\'s bundle through as it is', () => {
    expect(contextBundleOf(local)).toBe(local);
  });

  // Another computer answers a chat of its own with the totals view (#4107 opened
  // synced copies as that computer's live chat, and the pane read `.items` of it).
  it('turns another computer\'s totals into one included item per kind of source', () => {
    const bundle = contextBundleOf(phoneContextView(local))!;
    expect(bundle.totalTokens).toBe(1400);
    expect(bundle.contextWindow).toBe(131072);
    expect(bundle.items.every((i) => i.included && !i.pinned && i.origin === '' && i.preview === '')).toBe(true);
    expect(Object.fromEntries(bundle.items.map((i) => [i.source, i.tokens]))).toEqual({ conversation: 1000, memory: 300, guideline: 100 });
    expect(bundle.items.filter((i) => i.included).reduce((s, i) => s + i.tokens, 0)).toBe(1400);
  });

  it('counts tokens of a kind it does not know as Other', () => {
    const bundle = contextBundleOf({ usedTokens: 500, sources: { conversation: 200, 'new-kind': 300 } })!;
    expect(bundle.items.map((i) => [i.label, i.tokens])).toEqual([['Conversation', 200], ['Other', 300]]);
  });

  it('is no estimate for anything else', () => {
    for (const raw of [null, undefined, 'x', [], {}, { usedTokens: 'many' }]) expect(contextBundleOf(raw)).toBeNull();
  });
});
