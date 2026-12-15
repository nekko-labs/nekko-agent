import { describe, expect, it } from 'vitest';
import type { ChatNote } from '@nekko-agent/shared';
import { addNote, deleteNote, moveNote, NOTE_BODY_MAX, NOTE_TITLE_MAX, NOTES_MAX, orderedNotes, togglePin } from './notes.js';

const note = (id: string, pinned = false): ChatNote => ({ id, title: `Note ${id}`, body: `Body ${id}`, pinned });
const ids = (notes: ChatNote[]) => notes.map((n) => n.id);

describe('notes model', () => {
  it('adds a note at the end of the manual order, with its title and body trimmed where needed', () => {
    const next = addNote([note('a')], { title: '  Parser  ', body: 'Check UTF-8.' }, 'b');
    expect(next).toEqual([note('a'), { id: 'b', title: 'Parser', body: 'Check UTF-8.', pinned: false }]);
  });

  it('adds nothing for a blank title, and nothing past the cap', () => {
    const notes = [note('a')];
    expect(addNote(notes, { title: '   ', body: 'text' }, 'b')).toEqual(notes);
    const full = Array.from({ length: NOTES_MAX }, (_, i) => note(`n${i}`));
    expect(addNote(full, { title: 'More', body: '' }, 'x')).toHaveLength(NOTES_MAX);
  });

  it('keeps titles and bodies within their limits', () => {
    const [added] = addNote([], { title: 'x'.repeat(NOTE_TITLE_MAX + 5), body: 'y'.repeat(NOTE_BODY_MAX + 5) }, 'a');
    expect(added.title).toHaveLength(NOTE_TITLE_MAX);
    expect(added.body).toHaveLength(NOTE_BODY_MAX);
  });

  it('shows pinned notes first, each group in manual order', () => {
    const notes = [note('a'), note('b', true), note('c'), note('d', true)];
    expect(ids(orderedNotes(notes))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('pins a note to the end of the pinned group, and unpins it to the end of the rest', () => {
    const notes = [note('a'), note('b', true), note('c')];
    expect(ids(togglePin(notes, 'c'))).toEqual(['b', 'c', 'a']);
    expect(togglePin(notes, 'c').find((n) => n.id === 'c')?.pinned).toBe(true);
    expect(ids(togglePin(notes, 'b'))).toEqual(['a', 'c', 'b']);
    expect(togglePin(notes, 'b').find((n) => n.id === 'b')?.pinned).toBe(false);
  });

  it('moves a note up and down within its own group only', () => {
    const notes = [note('a', true), note('b', true), note('c'), note('d')];
    expect(ids(orderedNotes(moveNote(notes, 'b', -1)))).toEqual(['b', 'a', 'c', 'd']);
    expect(ids(orderedNotes(moveNote(notes, 'c', 1)))).toEqual(['a', 'b', 'd', 'c']);
    // The top pinned note cannot move above the group, and the first unpinned note cannot cross into the pinned group.
    expect(moveNote(notes, 'a', -1)).toEqual(notes);
    expect(moveNote(notes, 'c', -1)).toEqual(notes);
    expect(moveNote(notes, 'd', 1)).toEqual(notes);
  });

  it('deletes a note and leaves the others in order', () => {
    expect(ids(deleteNote([note('a'), note('b', true), note('c')], 'b'))).toEqual(['a', 'c']);
  });

  it('never changes the list it was given', () => {
    const notes = [note('a'), note('b')];
    moveNote(notes, 'b', -1);
    togglePin(notes, 'a');
    deleteNote(notes, 'a');
    expect(ids(notes)).toEqual(['a', 'b']);
    expect(notes.every((n) => !n.pinned)).toBe(true);
  });
});
