import { describe, expect, it } from 'vitest';
import { earlierNote, savedCopyNote } from './savedCopy.js';

describe('earlierNote', () => {
  it('counts the messages left on the other computer', () => {
    expect(earlierNote(700, 'gomi')).toBe('700 earlier messages are only on gomi.');
    expect(earlierNote(1, ' ')).toBe('1 earlier message is only on its computer.');
  });
});

describe('savedCopyNote', () => {
  const now = new Date(2026, 11, 16, 15, 0).getTime();

  it('says when the copy was saved and that it updates when the computer is back', () => {
    const at = new Date(2026, 11, 16, 10, 42).getTime();
    const note = savedCopyNote({ at }, 'MacBook Pro', now);
    expect(note).toMatch(/^Saved copy from .*10.42.*\. It updates when MacBook Pro is back\.$/);
    expect(note).not.toMatch(/Dec/);
  });

  it('names the day of an older copy, and counts the messages it left out', () => {
    const at = new Date(2026, 11, 14, 9, 5).getTime();
    expect(savedCopyNote({ at, earlier: 3 }, 'gomi', now)).toMatch(/Dec 14.*3 earlier messages are only on gomi\.$/);
    expect(savedCopyNote({ at, earlier: 1 }, undefined, now)).toMatch(/1 earlier message is only on its computer\.$/);
  });
});
