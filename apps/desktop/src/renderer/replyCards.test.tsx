import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from './components/Markdown.js';
import { chatArtifacts, type ChatArtifact } from './chatArtifacts.js';
import { cardsBySegment, ReplyArtifactCards, type ReplyCards } from './replyCards.js';

const find = (src: string) => chatArtifacts(src, '/repo');

describe('cardsBySegment', () => {
  it('gives each file one card, after the first block that names it', () => {
    const out = cardsBySegment(['See [a](a.html).', 'Nothing here.', 'Again [a](a.html) and [b](b.md).'], find);
    expect(out.map((list) => list.map((a) => a.filename))).toEqual([['a.html'], [], ['b.md']]);
  });

  it('gives a picture the reply draws no card, even where another block only links it', () => {
    const out = cardsBySegment(['[shot](shot.png)', '![shot](shot.png)'], find);
    expect(out.flat()).toEqual([]);
  });
});

describe('cards inside a reply', () => {
  const cards: ReplyCards<ChatArtifact> = {
    find,
    render: (artifacts) => <div data-cards>{artifacts.map((a) => a.filename).join(',')}</div>,
  };
  const reply = 'First I made [the design](nekko-designs/a-design.html).\n\nThen some talk.\n\nAnd [the notes](notes.md).';

  it('sits right after the paragraph that names the file', () => {
    const html = renderToStaticMarkup(<ReplyArtifactCards.Provider value={cards}><Markdown text={reply} /></ReplyArtifactCards.Provider>);
    const design = html.indexOf('<div data-cards="true">a-design.html</div>');
    const notes = html.indexOf('<div data-cards="true">notes.md</div>');
    expect(design).toBeGreaterThan(html.indexOf('First I made'));
    expect(design).toBeLessThan(html.indexOf('Then some talk'));
    expect(notes).toBeGreaterThan(html.indexOf('And '));
  });

  it('draws nothing without a chat to supply them', () => {
    expect(renderToStaticMarkup(<Markdown text={reply} />)).not.toContain('data-cards');
  });
});
