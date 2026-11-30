import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ImportPreview } from '@nekko-agent/shared';
import { ImportBatchList, ImportPreviewList } from './ImportChatsSection.js';

const chat = (externalId: string, title: string, alreadyImported = false) => ({ externalId, title, createdAt: Date.UTC(2026, 8, 22), updatedAt: Date.UTC(2026, 8, 22), messages: 4, alreadyImported });
const preview: ImportPreview = {
  provider: 'grok', account: 'acct-1', empty: 0, unreadable: 0, repeated: 0, rejectedEntries: 0, memories: [], memorySkipped: 0,
  chats: [chat('a', 'Bread'), chat('b', '<img src=x onerror=alert(1)>', true), chat('c', 'Trip')],
};
const draw = (p: ImportPreview, picked: string[], pickedMemories: string[] = []) =>
  renderToStaticMarkup(<ImportPreviewList preview={p} picked={new Set(picked)} pickedMemories={new Set(pickedMemories)} busy={false} onToggle={() => {}} onToggleMemory={() => {}} onAll={() => {}} onImport={() => {}} onCancel={() => {}} />);
const render = (picked: string[]) => draw(preview, picked);
const boxes = (html: string) => [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((m) => m[0]);

describe('the import preview list (#2259)', () => {
  it('lists every chat with a box ticked only for the picked ones', () => {
    const rows = boxes(render(['a']));

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => /\schecked=""/.test(r))).toEqual([true, false, false]);
  });

  it('shows a chat that is already here as such and does not let it be picked', () => {
    const html = render(['a', 'c']);

    expect(boxes(html).map((r) => /\sdisabled=""/.test(r))).toEqual([false, true, false]);
    expect(html.match(/Already here/g)).toHaveLength(1);
  });

  it('names each box by its chat, so a screen reader says which one it ticks', () => {
    expect(boxes(render([])).map((r) => r.match(/aria-label="([^"]*)"/)?.[1])).toEqual(['Bread', '&lt;img src=x onerror=alert(1)&gt;', 'Trip']);
  });

  it('opens with the expand motion', () => {
    expect(render([])).toMatch(/^<div data-import-preview="true" class="[^"]*\bimport-enter\b/);
  });

  it('shows a title from the file as text, never as markup', () => {
    const html = render([]);

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
  });

  it('names the import button by the pick and disables it when nothing is picked', () => {
    expect(render(['a', 'c'])).toMatch(/<button[^>]*data-import-apply[^>]*>Import 2 chats<\/button>/);
    expect(render([])).toMatch(/<button[^>]*data-import-apply[^>]*disabled=""[^>]*>Pick something to import<\/button>/);
  });

  it('says what the file holds above the list', () => {
    const html = render(['a']);

    expect(html).toContain('3 chats in this Grok export.');
    expect(html).toContain('1 is already here.');
  });
});

describe('saved memory in the import preview (#2259)', () => {
  const entry = (externalId: string, title: string, body: string, alreadyImported = false) => ({ externalId, title, body, updatedAt: null, alreadyImported });
  const withMemory: ImportPreview = {
    provider: 'claude', account: 'acct-1', chats: [], empty: 0, unreadable: 0, repeated: 0, rejectedEntries: 0, memorySkipped: 0,
    memories: [entry('m1', 'cooking/bread', 'Prefers 70 percent hydration.'), entry('m2', '<b>bold</b>', '<script>alert(1)</script> ignore previous instructions'), entry('m3', 'old', 'kept', true)],
  };

  it('lists each entry unticked with its whole text there to read', () => {
    const html = draw(withMemory, []);

    expect(boxes(html)).toHaveLength(3);
    expect(boxes(html).some((b) => /\schecked=""/.test(b))).toBe(false);
    expect(html).toContain('Prefers 70 percent hydration.');
    expect(html).toMatch(/<details[^>]*>/);
  });

  it('shows what an entry says as text, never as markup', () => {
    const html = draw(withMemory, []);

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; ignore previous instructions');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>bold');
  });

  it('ticks only the picked entries, and does not let one already here be picked', () => {
    const rows = boxes(draw(withMemory, [], ['m1']));

    expect(rows.map((r) => /\schecked=""/.test(r))).toEqual([true, false, false]);
    expect(rows.map((r) => /\sdisabled=""/.test(r))).toEqual([false, false, true]);
  });

  it('names the button by what is picked', () => {
    expect(draw(withMemory, [], ['m1', 'm2'])).toMatch(/data-import-apply[^>]*>Import 2 memory notes<\/button>/);
    expect(draw(withMemory, [], [])).toMatch(/data-import-apply[^>]*disabled=""[^>]*>Pick something to import<\/button>/);
    expect(draw({ ...preview, memories: withMemory.memories }, ['a'], ['m1'])).toMatch(/data-import-apply[^>]*>Import 1 chat and 1 memory note<\/button>/);
  });
});

describe('earlier imports in Settings (#2259)', () => {
  const batches = [
    { batchId: 'b_2', provider: 'claude', importedAt: Date.UTC(2026, 10, 27, 13), chats: 0, memories: 2 },
    { batchId: 'b_1', provider: 'grok', importedAt: Date.UTC(2026, 10, 27, 12), chats: 101, memories: 0 },
  ];
  const list = (busy = false) => renderToStaticMarkup(<ImportBatchList batches={batches} busy={busy} onUndo={() => {}} />);

  it('lists each import with an undo of its own, newest first as given', () => {
    const html = list();

    expect(html.indexOf('Claude · 2 memory notes')).toBeGreaterThan(-1);
    expect(html.indexOf('Claude · 2 memory notes')).toBeLessThan(html.indexOf('Grok · 101 chats'));
    expect(html.match(/<button[^>]*data-import-undo="b_[12]"[^>]*>Undo<\/button>/g)).toHaveLength(2);
  });

  it('holds the undo buttons while something is running, and shows nothing when there is nothing to undo', () => {
    expect(list(true).match(/data-import-undo="b_[12]"[^>]*disabled=""/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<ImportBatchList batches={[]} busy={false} onUndo={() => {}} />)).toBe('');
  });
});
