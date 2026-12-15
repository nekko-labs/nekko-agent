import type { ChatNote } from '@nekko-agent/shared';

/**
 * The notes panel's model, as pure functions over one chat's list (`Session.notes`).
 *
 * The stored list is the manual order. The panel shows pinned notes first, each
 * group in that order, so pin and move only ever rearrange within what the panel
 * shows. Every function returns a new list and leaves its input alone.
 */

export const NOTE_TITLE_MAX = 200;
export const NOTE_BODY_MAX = 4000;
export const NOTES_MAX = 200;

/**
 * The panel's order: pinned notes first, then the rest, each in manual order. Every
 * write returns the list in this order, so the stored order is the shown order.
 */
export function orderedNotes(notes: readonly ChatNote[]): ChatNote[] {
  return [...notes.filter((n) => n.pinned), ...notes.filter((n) => !n.pinned)];
}

/** Add a note at the end of its group (the unpinned one). Blank titles add nothing. */
export function addNote(notes: readonly ChatNote[], draft: { title: string; body: string }, id: string): ChatNote[] {
  const title = draft.title.trim().slice(0, NOTE_TITLE_MAX);
  if (!title || notes.length >= NOTES_MAX) return orderedNotes(notes);
  return orderedNotes([...notes, { id, title, body: draft.body.slice(0, NOTE_BODY_MAX), pinned: false }]);
}

/** Pin or unpin a note. It moves to the end of the group it joins. */
export function togglePin(notes: readonly ChatNote[], id: string): ChatNote[] {
  const target = notes.find((n) => n.id === id);
  if (!target) return orderedNotes(notes);
  const others = notes.filter((n) => n.id !== id);
  return orderedNotes([...others, { ...target, pinned: !target.pinned }]);
}

/** Move a note one place up (-1) or down (+1) within its own group. At the edge of the group, nothing moves. */
export function moveNote(notes: readonly ChatNote[], id: string, step: -1 | 1): ChatNote[] {
  const ordered = orderedNotes(notes);
  const target = ordered.find((n) => n.id === id);
  if (!target) return ordered;
  const group = ordered.filter((n) => !!n.pinned === !!target.pinned);
  const other = group[group.indexOf(target) + step];
  if (!other) return ordered;
  const a = ordered.indexOf(target), b = ordered.indexOf(other);
  [ordered[a], ordered[b]] = [ordered[b], ordered[a]];
  return ordered;
}

/** Delete a note. */
export function deleteNote(notes: readonly ChatNote[], id: string): ChatNote[] {
  return orderedNotes(notes.filter((n) => n.id !== id));
}
