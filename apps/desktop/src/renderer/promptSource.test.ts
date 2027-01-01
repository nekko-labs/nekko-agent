import { describe, expect, it } from 'vitest';
import { acceptSuggestion, choiceSource, draftSource, editPrompt, suggestedReply } from './promptSource.js';

describe('custom text in a submitted prompt', () => {
  it.each([[1, '1_20'], [20, '1_20'], [21, '21_100'], [100, '21_100'], [101, '101_500'], [500, '101_500'], [501, '501_plus']] as const)('buckets %i code points without the text', (length, range) => {
    expect(draftSource({ text: `  ${'🐈'.repeat(length)}\n` })).toEqual({ action: 'custom', detail: `chars_${range}` });
  });

  it('requires acceptance, does not infer it from words, and resets on clear or replacement', () => {
    const picked = acceptSuggestion('Try this');
    expect(draftSource(picked)).toEqual(suggestedReply);
    expect(draftSource({ text: picked.text })?.action).toBe('custom');
    expect(draftSource(editPrompt(picked, 'Another idea'))?.action).toBe('custom');
    expect(draftSource(editPrompt(editPrompt(picked, ''), picked.text))?.action).toBe('custom');
    expect(draftSource({ text: '  ' })).toBeUndefined();
  });

  it('counts additions, not retained words between edits; deletions alone are mixed with zero added', () => {
    const picked = acceptSuggestion('Please check every single one of these files.');
    const more = editPrompt(picked, 'Now ' + picked.text);
    expect(draftSource(editPrompt(more, more.text + ' Then stop.'))).toEqual({ action: 'mixed', detail: 'chars_1_20' });
    expect(draftSource(editPrompt(more, picked.text))).toEqual(suggestedReply);
    expect(draftSource(editPrompt(picked, picked.text.slice(7)))).toEqual({ action: 'mixed', detail: 'chars_0' });
    expect(draftSource(editPrompt(acceptSuggestion('🐈 Go'), '🐕 Go'))).toEqual({ action: 'mixed', detail: 'chars_1_20' });
  });

  it('counts only notes across the whole card, not choices, whitespace or skipped answers', () => {
    const chosen = { labels: ['a private suggestion'] };
    expect(choiceSource([])).toBeUndefined();
    expect(choiceSource([{ labels: [], note: '  ' }])).toBeUndefined();
    expect(choiceSource([chosen])).toEqual(suggestedReply);
    expect(choiceSource([{ labels: [], note: 'my note' }])).toEqual({ action: 'custom', detail: 'chars_1_20' });
    expect(choiceSource([{ ...chosen, note: 'my first note' }, { labels: [], note: 'my second note' }])).toEqual({ action: 'mixed', detail: 'chars_21_100' });
  });
});
