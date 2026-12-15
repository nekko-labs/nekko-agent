// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatNote, Session } from '@nekko-agent/shared';
import { __resetSessionCache } from '../sessionCache.js';

const undo = vi.hoisted(() => ({ removeWithUndo: vi.fn() }));
vi.mock('../undoableRemoval.js', () => ({ removeWithUndo: undo.removeWithUndo }));
import { NotesPane } from './NotesPane.js';

// Each chat's notes as the engine would keep them on the session record.
const saved: Record<string, ChatNote[]> = {};
const session = (id: string): Session => ({ id, title: `Chat ${id}`, messages: [], notes: saved[id] ?? [] }) as unknown as Session;
const note = (id: string, title: string, pinned = false): ChatNote => ({ id, title, body: `${title} body`, pinned });
const setOptions = vi.fn(async (id: string, patch: { notes?: ChatNote[] }) => {
  if (patch.notes) saved[id] = patch.notes;
  return session(id);
});

let container: HTMLDivElement;
let root: Root;

const render = async (sessionId: string) => {
  await act(async () => { root.render(<NotesPane sessionId={sessionId} />); });
};
const titles = () => [...container.querySelectorAll('[data-note-id]')].map((li) => li.querySelector('span.truncate')?.textContent);
const ids = () => [...container.querySelectorAll('[data-note-id]')].map((li) => li.getAttribute('data-note-id'));
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label) as HTMLButtonElement;
/** A button on the card titled `title`: by its visible text, or its aria-label. */
const inNote = (title: string, text: string) => {
  const item = [...container.querySelectorAll('[data-note-id]')].find((n) => n.querySelector('span.truncate')?.textContent === title) as HTMLElement;
  return [...item.querySelectorAll('button')].find((b) => b.textContent?.trim() === text || b.getAttribute('title') === text) as HTMLButtonElement;
};
const type = (label: string, value: string) => {
  const el = container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const click = async (el: HTMLButtonElement | undefined) => {
  if (!el) throw new Error('button not found');
  await act(async () => { el.click(); });
};
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  for (const k of Object.keys(saved)) delete saved[k];
  __resetSessionCache();
  setOptions.mockClear();
  undo.removeWithUndo.mockReset();
  (window as unknown as { nekko: unknown }).nekko = { getSession: vi.fn(async (id: string) => session(id)), setSessionOptions: setOptions };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('notes panel', () => {
  it('adds a note to the chat, saves it on the chat and counts it in the header', async () => {
    await render('chat_a');
    expect(container.textContent).toContain('0 notes');
    expect(container.textContent).toContain('No notes yet');
    type('Note title', 'Parser');
    type('Note text', 'Check UTF-8 input.');
    await click(button('Add note'));
    expect(setOptions).toHaveBeenLastCalledWith('chat_a', { notes: [expect.objectContaining({ title: 'Parser', body: 'Check UTF-8 input.', pinned: false })] });
    expect(titles()).toEqual(['Parser']);
    expect(container.textContent).toContain('1 note');
    expect(container.textContent).not.toContain('1 notes');
  });

  it('pins a note to the top and saves the new order', async () => {
    saved.chat_a = [note('a', 'Alpha'), note('b', 'Beta'), note('c', 'Gamma')];
    await render('chat_a');
    await click(inNote('Gamma', 'Pin'));
    expect(titles()).toEqual(['Gamma', 'Alpha', 'Beta']);
    expect(container.querySelector('[data-note-id="c"]')?.hasAttribute('data-pinned')).toBe(true);
    expect(saved.chat_a.map((n) => [n.id, n.pinned])).toEqual([['c', true], ['a', false], ['b', false]]);
    await click(inNote('Gamma', 'Unpin'));
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('reorders a note up and down within its group, and disables the moves at the edges', async () => {
    saved.chat_a = [note('a', 'Alpha'), note('b', 'Beta'), note('c', 'Gamma')];
    await render('chat_a');
    expect(inNote('Alpha', 'Move up').disabled).toBe(true);
    expect(inNote('Gamma', 'Move down').disabled).toBe(true);
    await click(inNote('Beta', 'Move up'));
    expect(titles()).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(saved.chat_a.map((n) => n.id)).toEqual(['b', 'a', 'c']);
    await click(inNote('Beta', 'Move down'));
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('deletes a note only after its Undo toast leaves, and keeps it on Undo', async () => {
    saved.chat_a = [note('a', 'Alpha'), note('b', 'Beta'), note('c', 'Gamma')];
    await render('chat_a');
    let commit: (() => Promise<unknown>) | undefined;
    let hide: ((hidden: boolean) => void) | undefined;
    undo.removeWithUndo.mockImplementation((args: { hide: (h: boolean) => void; commit: () => Promise<unknown>; message: string }) => {
      hide = args.hide;
      commit = args.commit;
      args.hide(true);
      return 'toast';
    });
    await click(inNote('Beta', 'Delete note'));
    expect(undo.removeWithUndo).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Beta') }));
    expect(titles()).toEqual(['Alpha', 'Gamma']);
    expect(setOptions).not.toHaveBeenCalled();
    // Undo: the card comes back and nothing is saved.
    await act(async () => { hide!(false); });
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
    // The toast leaves without Undo: the deletion is saved.
    await click(inNote('Beta', 'Delete note'));
    await act(async () => { await commit!(); });
    expect(saved.chat_a.map((n) => n.id)).toEqual(['a', 'c']);
    expect(titles()).toEqual(['Alpha', 'Gamma']);
  });

  it('keeps each chat\'s notes apart', async () => {
    saved.chat_a = [note('a1', 'Only in A')];
    saved.chat_b = [note('b1', 'Only in B')];
    await render('chat_a');
    expect(titles()).toEqual(['Only in A']);
    await render('chat_b');
    await flush();
    expect(titles()).toEqual(['Only in B']);
    type('Note title', 'New in B');
    await click(button('Add note'));
    expect(setOptions).toHaveBeenLastCalledWith('chat_b', { notes: expect.any(Array) });
    expect(saved.chat_b.map((n) => n.title)).toEqual(['Only in B', 'New in B']);
    expect(saved.chat_a.map((n) => n.title)).toEqual(['Only in A']);
  });

  it('has its notes again after a restart, read back from the chat', async () => {
    await render('chat_a');
    type('Note title', 'Keep me');
    await click(button('Add note'));
    await act(async () => { root.unmount(); });
    __resetSessionCache();
    root = createRoot(container);
    await render('chat_a');
    await flush();
    expect(titles()).toEqual(['Keep me']);
  });
});
