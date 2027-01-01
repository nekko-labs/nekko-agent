import { describe, expect, it, vi } from 'vitest';
import type { TodoBook, TodoSaveResult } from '@nekko-agent/shared';
import { createTodoSync, type TodoBackend } from './todoSync.js';

/** A daemon in memory: refuses a save made on an older revision, as todos.rs does. */
function daemon(start: TodoBook) {
  let book = start;
  const backend: TodoBackend = {
    load: async () => book,
    save: async (next): Promise<TodoSaveResult> => {
      if (next.rev !== book.rev) return { conflict: true, book };
      book = { ...next, rev: book.rev + 1 };
      return { book };
    },
    importOld: async (old) => {
      book = { ...book, todos: [...book.todos, ...(old.todos as TodoBook['todos'])], imported: true, rev: book.rev + 1 };
      return { book };
    },
  };
  return { backend, get: () => book, agentAdds: (text: string) => { book = { ...book, rev: book.rev + 1, todos: [...book.todos, { id: text, text, done: false, createdAt: 1 }] }; } };
}

const add = (text: string) => (b: TodoBook): TodoBook => ({ ...b, todos: [...b.todos, { id: text, text, done: false, createdAt: 1 }] });

describe('to-dos kept by the daemon', () => {
  it('shows a change at once and saves it on the revision it was made on', async () => {
    const d = daemon({ rev: 3, todos: [], notes: [], imported: true });
    const seen: TodoBook[] = [];
    const sync = createTodoSync(d.backend, (b) => seen.push(b));
    await sync.start();
    sync.update(add('Milk'));
    expect(sync.get().todos.map((t) => t.text)).toEqual(['Milk']);
    await sync.settled();
    expect(d.get()).toMatchObject({ rev: 4, todos: [{ text: 'Milk' }] });
    expect(sync.get().rev).toBe(4);
  });

  it('makes the change again on the newer book when an agent changed it meanwhile', async () => {
    const d = daemon({ rev: 1, todos: [], notes: [], imported: true });
    const sync = createTodoSync(d.backend, () => {});
    await sync.start();
    d.agentAdds('From the agent');
    sync.update(add('Mine'));
    await sync.settled();
    expect(d.get().todos.map((t) => t.text)).toEqual(['From the agent', 'Mine']);
    expect(sync.get().todos.map((t) => t.text)).toEqual(['From the agent', 'Mine']);
  });

  it('takes a newer published book and ignores an older one', async () => {
    const d = daemon({ rev: 5, todos: [], notes: [], imported: true });
    const sync = createTodoSync(d.backend, () => {});
    await sync.start();
    sync.receive({ rev: 7, todos: [{ id: 'x', text: 'x', done: false, createdAt: 1 }], notes: [] });
    sync.receive({ rev: 6, todos: [], notes: [] });
    expect(sync.get().todos).toHaveLength(1);
  });

  it('brings the old browser lists in once, then forgets them', async () => {
    const d = daemon({ rev: 0, todos: [], notes: [] });
    const forget = vi.fn();
    const sync = createTodoSync(d.backend, () => {});
    await sync.start(() => ({ todos: [{ id: 'old', text: 'Old', done: false, createdAt: 1 }], notes: [] }), forget);
    expect(sync.get()).toMatchObject({ imported: true, todos: [{ text: 'Old' }] });
    expect(forget).toHaveBeenCalledOnce();
  });

  it('keeps browser data when import fails, so it can be retried on restart', async () => {
    const forget = vi.fn();
    const errors: string[] = [];
    const sync = createTodoSync({
      load: async () => ({ rev: 0, todos: [], notes: [] }),
      save: async (book) => ({ book }),
      importOld: async () => ({ error: 'Import failed' }),
    }, () => {}, (message) => errors.push(message));
    await sync.start(() => ({ todos: [{ id: 'old', text: 'Keep me' }], notes: [] }), forget);
    expect(forget).not.toHaveBeenCalled();
    expect(errors).toEqual(['Import failed']);
  });

  it('says so and drops the change when the daemon refuses it', async () => {
    const errors: string[] = [];
    const sync = createTodoSync({ load: async () => ({ rev: 0, todos: [], notes: [], imported: true }), save: async () => ({ error: 'Not a to-do list.' }) }, () => {}, (m) => errors.push(m));
    await sync.start();
    sync.update(add('x'));
    await sync.settled();
    expect(errors).toEqual(['Not a to-do list.']);
    expect(sync.get().todos).toEqual([]);
  });
});
