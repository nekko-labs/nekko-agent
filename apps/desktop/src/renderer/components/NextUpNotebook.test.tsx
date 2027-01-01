// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TodoBook } from '@nekko-agent/shared';
import { DEFAULT_NEXT_UP, NOTEBOOK_KEY } from '../nextUp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(SVGSVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

// A revisioned daemon book, including events sent after a paired phone edits it.
let kept: TodoBook = { rev: 1, todos: [{ id: 'e1', text: 'From the engine', done: false, createdAt: 1 }], notes: [] };
let changed: ((b: TodoBook) => void) | undefined;
const nekko = {
  todos: vi.fn(async () => kept),
  importTodos: vi.fn(async (old: Pick<TodoBook, 'todos' | 'notes'>) => {
    kept = { ...kept, rev: kept.rev + 1, imported: true, todos: [...kept.todos, ...old.todos], notes: [...kept.notes, ...old.notes] };
    return { book: kept };
  }),
  saveTodos: vi.fn(async (book: TodoBook) => { kept = { ...book, rev: kept.rev + 1 }; return { book: kept }; }),
  onTodosUpdated: vi.fn((cb: (b: TodoBook) => void) => { changed = cb; return () => undefined; }),
  assignedTasks: vi.fn(async () => ({ me: [], items: [] })),
  listConnectors: vi.fn(async () => []),
  telemetryCapture: vi.fn(async () => null),
};
(window as unknown as { nekko: object }).nekko = nekko;
// A to-do this window kept before the engine did.
localStorage.setItem(NOTEBOOK_KEY, JSON.stringify({ todos: [{ id: 'l1', text: 'Kept in this window', done: false, createdAt: 2 }], notes: [] }));
const { useStore } = await import('../store.js');
const { NextUpPanel } = await import('./NextUpPanel.js');

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); host.remove(); });

const texts = () => [...host.querySelectorAll('.next-up__item-title')].map((t) => t.textContent);

describe('to-dos kept by the engine', () => {
  it('moves this window\'s to-dos over once, sends each new one up and follows changes from elsewhere', async () => {
    useStore.setState({ settings: { connectors: [] } } as never);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<NextUpPanel prefs={{ ...DEFAULT_NEXT_UP, show: true, tab: 'todos' }} setPrefs={vi.fn()} pending={{}} sessions={[]} running={new Set()} onOpenChat={vi.fn()} onHandToAgent={vi.fn()} onReviewUnfinished={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(nekko.importTodos).toHaveBeenCalledWith({ rev: 0, todos: [{ id: 'l1', text: 'Kept in this window', done: false, createdAt: 2 }], notes: [] });
    expect(localStorage.getItem(NOTEBOOK_KEY)).toBeNull();
    expect(texts()).toEqual(['From the engine', 'Kept in this window']);

    const input = host.querySelector<HTMLInputElement>('[aria-label="Add a to-do"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Book the venue');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const sent = nekko.saveTodos.mock.calls.at(-1)![0];
    expect(sent.todos).toContainEqual(expect.objectContaining({ text: 'Book the venue', done: false }));
    expect(texts()).toContain('Book the venue');

    // A phone or another computer ticked one off.
    await act(async () => { changed!({ ...kept, rev: kept.rev + 1, todos: kept.todos.map((t) => t.id === 'e1' ? { ...t, done: true, doneAt: 5 } : t) }); });
    expect(host.querySelector('.next-up__done')?.textContent).toBe('From the engine');
  });
});
