import type { TodoBook, TodoSaveResult } from '@nekko-agent/shared';

/**
 * Keeps the panel's to-dos and notes in step with the daemon's `todos.json`
 * (crates/nekkod/src/todos.rs), which an agent's `todos` tool and the
 * reminders also change.
 *
 * A change is a function of the book, shown at once over the last book the
 * daemon confirmed, then saved on that book's revision. When the daemon has
 * moved on (an agent added a to-do meanwhile) the save is refused with its
 * current book, and the same change is made again on that, so neither side's
 * change is lost.
 */

export type Update = (book: TodoBook) => TodoBook;

export interface TodoBackend {
  load(): Promise<TodoBook>;
  save(book: TodoBook): Promise<TodoSaveResult>;
  /** Brings in the lists the panel kept in browser storage before, once. */
  importOld?(old: { todos: unknown[]; notes: unknown[] }): Promise<{ book: TodoBook } | { error: string }>;
}

const EMPTY: TodoBook = { rev: 0, todos: [], notes: [] };
/** A change refused this many times in a row (the book keeps moving) is dropped. */
const MAX_TRIES = 5;

export interface TodoSync {
  get(): TodoBook;
  update(change: Update): void;
  /** A book the daemon published (`todos:updated`). */
  receive(book: TodoBook): void;
  start(old?: () => { todos: unknown[]; notes: unknown[] } | null, forgetOld?: () => void): Promise<void>;
  /** Resolves once every change made so far is saved or dropped. */
  settled(): Promise<void>;
}

export function createTodoSync(backend: TodoBackend, onChange: (book: TodoBook) => void, onError: (message: string) => void = () => {}): TodoSync {
  let confirmed: TodoBook = EMPTY;
  let loaded = false;
  const queue: Update[] = [];
  let sending: Promise<void> | null = null;

  const view = () => queue.reduce((book, change) => change(book), confirmed);
  const emit = () => onChange(view());
  const adopt = (book: TodoBook | undefined) => {
    if (book && Array.isArray(book.todos) && Array.isArray(book.notes) && book.rev >= confirmed.rev) confirmed = book;
  };

  const pump = (): Promise<void> => {
    if (sending || !loaded || !queue.length) return sending ?? Promise.resolve();
    sending = (async () => {
      try {
        while (queue.length) {
          const change = queue[0];
          for (let tries = 1; ; tries++) {
            const result = await backend.save({ ...change(confirmed), rev: confirmed.rev });
            if ('error' in result) { onError(result.error); break; }
            adopt(result.book);
            if (!('conflict' in result)) break;
            if (tries >= MAX_TRIES) { onError('Your to-dos kept changing elsewhere; that change was not saved.'); break; }
          }
          queue.shift();
          emit();
        }
      } catch (e) {
        queue.length = 0;
        emit();
        onError((e as Error)?.message || 'Could not save your to-dos.');
      } finally {
        sending = null;
      }
    })();
    return sending;
  };

  return {
    get: view,
    update(change) {
      queue.push(change);
      emit();
      void pump();
    },
    receive(book) {
      adopt(book);
      emit();
    },
    async start(old, forgetOld) {
      try {
        adopt(await backend.load());
        if (!confirmed.imported && backend.importOld) {
          const lists = old?.();
          const result = await backend.importOld(lists ?? { todos: [], notes: [] });
          if ('error' in result) throw new Error(result.error);
          if (!result.book?.imported) throw new Error('Could not confirm the to-do import.');
          adopt(result.book);
          forgetOld?.();
        }
      } catch (e) {
        onError((e as Error)?.message || 'Could not read your to-dos.');
      }
      loaded = true;
      emit();
      await pump();
    },
    settled: () => pump(),
  };
}
