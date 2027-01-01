import { excessPhotos } from './photoEdit.js';
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nekko-agent/shared';
import { refusedDraft, unsavedPrompt, withUnsavedPrompt } from './unsavedPrompt.js';

const msg = (id: string, role: ChatMessage['role'], content: string, createdAt: number): ChatMessage => ({ id, role, content, createdAt });

describe('unsavedPrompt', () => {
  const sent = msg('tmp', 'user', 'go ahead', 10_000_000);
  const reply = msg('a1', 'assistant', 'The split is underway', 9_000_000);

  it('keeps a sent prompt the saved chat does not have yet', () => {
    // A re-read while the turn waits for Claude Code: the optimistic copy is gone.
    expect(unsavedPrompt([reply], sent)).toBe(sent);
    // The pane's own copy is not the saved one.
    expect(unsavedPrompt([reply, sent], sent)).toBe(sent);
  });

  it('lets the saved prompt take its place', () => {
    expect(unsavedPrompt([reply, msg('u2', 'user', 'go ahead', sent.createdAt + 5)], sent)).toBeNull();
    // The engine's clock may trail the window's a little.
    expect(unsavedPrompt([reply, msg('u2', 'user', 'go ahead', sent.createdAt - 2_000)], sent)).toBeNull();
  });

  it('is not fooled by the same words sent long before', () => {
    expect(unsavedPrompt([msg('u0', 'user', 'go ahead', 1_000), reply], sent)).toBe(sent);
  });

  it('is nothing when nothing was sent', () => {
    expect(unsavedPrompt([reply], null)).toBeNull();
  });
});

describe('withUnsavedPrompt', () => {
  const sent = msg('tmp', 'user', 'go ahead', 2);
  const reply = msg('a1', 'assistant', 'done', 1);

  it('puts the prompt back last when the live turn cut it off', () => {
    expect(withUnsavedPrompt([reply], sent)).toEqual([reply, sent]);
  });

  it('never shows it twice', () => {
    const shown = [reply, sent];
    expect(withUnsavedPrompt(shown, sent)).toBe(shown);
    expect(withUnsavedPrompt([reply], null)).toEqual([reply]);
  });
});

describe('refusedDraft', () => {
  const sent = msg('tmp', 'user', 'build the docs hub', 10_000_000);
  const earlier = msg('u0', 'user', 'hello', 9_000_000);
  const kept = { text: 'build the docs hub', images: ['data:image/png;base64,AA'], videos: [], paths: ['/tmp/a.md'] };
  const empty = { text: '', images: [], videos: [], paths: [] };

  it('restores a refused repeat even with the same words in the last minute', () => {
    const prior = { ...sent, id: 'before', images: ['old'] };
    const next = { ...sent, images: ['new'] };
    const draft = { ...kept, images: next.images, paths: [] };
    const before = new Set([prior.id]);
    expect(refusedDraft([prior], next, draft, empty, before)).toBe(draft);
    expect(refusedDraft([prior], next, draft, empty, before, true)).toBe(draft);
    expect(refusedDraft([], next, draft, empty, undefined, true)).toBeNull();
    expect(refusedDraft([{ ...prior, images: next.images }], next, draft, empty, before)).toBe(draft);
    expect(refusedDraft([prior, { ...next, id: 'after' }], next, draft, empty, before)).toBeNull();
  });

  it('keeps all five photos until the user removes one before retry', () => {
    const recovered = refusedDraft([], sent, { ...kept, images: ['a', 'b', 'c', 'd'] }, { ...empty, images: ['new'] }, new Set());
    expect(recovered?.images).toEqual(['new', 'a', 'b', 'c', 'd']);
    expect(excessPhotos(recovered!.images)).toBe(1);
    expect(excessPhotos(recovered!.images.slice(1))).toBe(0);
  });

  it('keeps new edits and restores only what Photo removed', () => {
    const draft = { ...kept, videos: ['clip'] };
    const after = { ...draft, text: '', images: [] };
    expect(refusedDraft([], sent, draft, after, new Set<string>())).toBe(draft);
    expect(refusedDraft([], sent, draft, { ...after, paths: [] }, new Set<string>())).toEqual({ ...draft, paths: [] });
    expect(refusedDraft([], sent, draft, { ...after, text: 'next', images: ['new'] }, new Set<string>())).toEqual({ ...draft, text: ['next', draft.text].join('\n\n'), images: ['new', ...draft.images] });
  });

  it('gives the draft back when the engine refused it before saving', () => {
    // An admission refusal: an error event, and the chat still ends at the earlier prompt.
    expect(refusedDraft([earlier], sent, kept, empty)).toBe(kept);
    expect(refusedDraft([], sent, kept, null)).toBe(kept);
  });

  it('gives nothing back once the turn saved the prompt', () => {
    expect(refusedDraft([earlier, msg('u1', 'user', 'build the docs hub', sent.createdAt + 3)], sent, kept, empty)).toBeNull();
  });

  it('never overwrites something typed since', () => {
    expect(refusedDraft([earlier], sent, kept, { ...empty, text: 'a new thought' })).toBeNull();
    expect(refusedDraft([earlier], sent, kept, { ...empty, images: ['data:image/png;base64,BB'] })).toBeNull();
    // Whitespace alone is not a new draft.
    expect(refusedDraft([earlier], sent, kept, { ...empty, text: '  \n' })).toBe(kept);
  });

  it('has nothing to give back for an empty send', () => {
    expect(refusedDraft([earlier], sent, empty, empty)).toBeNull();
  });
});
