import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../store.js';
import { videoEmbed } from '../videoEmbeds.js';
import { ChatArtifacts } from './ChatArtifacts.js';
import { Markdown, MarkdownSandbox } from './Markdown.js';
import { VideoEmbedPlayer } from './VideoEmbed.js';

const href = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
afterEach(() => { vi.unstubAllGlobals(); });
const player = () => renderToStaticMarkup(<VideoEmbedPlayer embed={videoEmbed(href)!} href={href} title="Demo" onClose={() => {}} />);

describe('videos in a chat', () => {
  it('a video link offers to play here, and requests nothing until asked', () => {
    const out = renderToStaticMarkup(<Markdown text={`Watch [the demo](${href})`} />);
    expect(out).toContain('Play here. This contacts YouTube.');
    expect(out).not.toContain('<iframe');
    expect(renderToStaticMarkup(<Markdown text="[site](https://example.com/a)" />)).toContain('Show live preview of');
  });
  it('the player gets only the frame rights it needs', () => {
    const out = player();
    expect(out).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?');
    expect(out).toContain('sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"');
  });
  it('stays off while the in-app browser is off', () => {
    // A server render reads the store's first state.
    const first = useStore.getInitialState() as { settings: unknown };
    const before = first.settings;
    for (const connections of [{ allOff: true }, { blocked: ['browser-pane'] }]) {
      first.settings = { connections };
      expect(player()).not.toContain('<iframe');
    }
    first.settings = before;
  });
  it('a linked recording is a card with Expand; a Sandbox chat never reads it', () => {
    vi.stubGlobal('window', { nekko: {}, addEventListener() {}, removeEventListener() {} });
    const card = <ChatArtifacts sessionId="s" artifacts={[{ path: '/r/motion.webm', title: 'Motion', filename: 'motion.webm' }]} />;
    const out = renderToStaticMarkup(card);
    expect(out).toContain('data-video-expand');
    // Nothing of the file is read before Play.
    expect(out).toContain('data-video-state="idle"');
    expect(out).toContain('aria-label="Play Motion"');
    const sandbox = renderToStaticMarkup(<MarkdownSandbox.Provider value>{card}</MarkdownSandbox.Provider>);
    expect(sandbox).toContain('unavailable in Sandbox');
    expect(sandbox).not.toContain('data-video-state');
  });
});
