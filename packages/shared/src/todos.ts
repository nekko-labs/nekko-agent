/**
 * The person's to-dos and notes (spec/agents/to-dos-and-reminders.md), kept
 * by the engine daemon in the profile's `todos.json` (crates/nekkod/src/todos.rs)
 * so the agent's `todos` tool and the reminders share them with Next up.
 *
 * Order is the order of the lists; nesting is `parentId` (three levels at most).
 */

export type TodoEvery = 'day' | 'weekday' | 'week' | 'month' | 'year';
export interface TodoRepeat { every: TodoEvery; /** Every this many days, weeks, months or years (1 to 99). */ interval: number }

export interface Todo {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  doneAt?: number;
  parentId?: string;
  /** The day it is due, `YYYY-MM-DD`. */
  due?: string;
  /** When to remind, ms since the epoch. */
  remindAt?: number;
  repeat?: TodoRepeat;
  /** The `remindAt` the daemon last told (daemon-owned). */
  remindedAt?: number;
  /** When a repeating one was last checked off (daemon-owned). */
  lastDoneAt?: number;
  /** The chat whose agent added it (daemon-owned). */
  fromChat?: string;
}

export interface Note { id: string; text: string; createdAt: number; updatedAt: number }

export interface TodoBook {
  /** Bumped on every change; a save names the one it was made on. */
  rev: number;
  todos: Todo[];
  notes: Note[];
  /** The panel's old browser-storage lists were brought in. */
  imported?: boolean;
}

/** `todos:save`: the saved book, or the current one when the save was made on an older one. */
export type TodoSaveResult = { book: TodoBook } | { conflict: true; book: TodoBook } | { error: string };

/** `todos:reminder`: a reminder's moment came. */
export interface TodoReminder { id: string; remindAt?: number; title: string; body: string }

export const TODO_MAX_DEPTH = 3;
