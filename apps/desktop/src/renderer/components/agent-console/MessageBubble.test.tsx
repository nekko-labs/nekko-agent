import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../Markdown.js', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock('./rowState.js', () => ({ useRowState: (_key: string, value: unknown) => [value, vi.fn()] }));
vi.mock('./ToolCard.js', () => ({ ToolCard: () => <div>Tool</div> }));
import { MessageBubble, editedSummary, spokenSummary, voiceLabel } from './MessageBubble.js';
import { cssRule, cssValue, stylesheet } from '../../tests/css.js';

describe('message actions and completion', () => {
  const message = { id: 'saved', role: 'assistant' as const, content: 'Finished reply', createdAt: 1 };
  it.each([false, true])('adds an icon to Copy and removes To composer (chronological=%s)', (chronological) => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological={chronological} onCopyToComposer={vi.fn()} />);
    expect(html).toContain('Copy');
    expect(html).toContain('<svg');
    expect(html).not.toContain('To composer');
    expect(html).toContain('Done.');
  });
  it.each([
    { ...message, id: 'live' },
    { ...message, interrupted: true },
    { ...message, toolCalls: [{ id: 'call', name: 'read_file', input: {} }] },
    { ...message, role: 'user' as const },
  ])('does not claim an unfinished or user message is done', (message) => {
    expect(renderToStaticMarkup(<MessageBubble message={message} />)).not.toContain('Done.');
  });
});

describe('voices', () => {
  it('keeps only the colored left rule on summaries without moving their text', () => {
    const css = stylesheet('styles.css');
    const shared = cssRule(css, ".msg-ai:is([data-voice='reply'], [data-voice='attention'])");
    expect(shared).toMatchObject({
      width: 'calc(100%+14px)', 'margin-inline': '-14px 0', padding: '10px 14px 2px 12px',
      border: '0', 'border-inline-start': '2px solid var(--accent)',
      'border-radius': '0', background: 'transparent',
    });
    // Attention messages keep their existing card treatment, unlike closing replies.
    expect(cssRule(css, ".msg-ai[data-voice='attention']")).toMatchObject({
      'border-inline-start-color': 'var(--attention)', 'border-radius': '12px',
      background: cssValue('color-mix(in srgb, var(--attention) 8%, transparent)'),
    });
  });
  const message = { id: 'a1_said_1', role: 'assistant' as const, content: 'Reading the test.', createdAt: 1 };
  it('a note is quiet, carries the thought icon and claims nothing is done', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} voice="working" chronological />);
    expect(html).toContain('data-voice="working"');
    expect(html).toContain('msg-voice-icon');
    expect(html).not.toContain('Done.');
  });
  it('something left for the reader mid-turn is raised and is not done either', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} voice="attention" chronological />);
    expect(html).toContain('data-voice="attention"');
    expect(html).not.toContain('msg-voice-icon');
    expect(html).not.toContain('Done.');
  });
  it('a reply stands out and finishes the turn', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} voice="reply" chronological />);
    expect(html).toContain('data-voice="reply"');
    expect(html).toContain('Done.');
  });
});

describe('Delete and Restart from here', () => {
  const reply = { id: 'a1', role: 'assistant' as const, content: 'An answer', createdAt: 1 };
  const user = { id: 'u1', role: 'user' as const, content: 'with a picture', images: ['data:image/png;base64,AA'], createdAt: 1 };
  it.each([false, true])('a reply offers Restart from here only when given the handler (chronological=%s)', (chronological) => {
    expect(renderToStaticMarkup(<MessageBubble message={reply} chronological={chronological} onRestart={vi.fn()} />)).toContain('Restart from here');
    expect(renderToStaticMarkup(<MessageBubble message={reply} chronological={chronological} />)).not.toContain('Restart from here');
  });
  it('a user message offers Delete only when given the handler, and never Restart', () => {
    const html = renderToStaticMarkup(<MessageBubble message={user} onDelete={vi.fn()} onRestart={vi.fn()} />);
    expect(html).toContain('data-message-delete');
    expect(html).not.toContain('Restart from here');
    expect(renderToStaticMarkup(<MessageBubble message={user} />)).not.toContain('data-message-delete');
  });
});

describe('pictures of a synced chat that are not here (#3298)', () => {
  const pic = 'data:image/png;base64,iVBORw0KGgo=';
  const user = (images: string[]) => ({ id: 'u1', role: 'user' as const, content: 'look', createdAt: 1, images });
  it('draws a picture on its way and one an older sync left out as placeholders, never a broken image', () => {
    const html = renderToStaticMarkup(<MessageBubble message={user([pic, `nekko-blob:${'a'.repeat(64)}.png`, '[picture not synced]'])} />);
    expect(html.match(/<img /g)?.length).toBe(1);
    expect(html).toContain(`src="${pic}"`);
    expect(html).toContain('data-picture-missing="coming"');
    expect(html).toContain('Picture on its way');
    expect(html).toContain('data-picture-missing="left"');
    expect(html).toContain('Picture not synced');
    expect(html).not.toContain('src="nekko-blob:');
    expect(html).not.toContain('src="[picture not synced]"');
  });
  it('a generated picture still on its way keeps its size and offers no Edit', () => {
    const generated = { modelId: 'm/flux', width: 768, height: 512, steps: 4, cfgScale: 1, seed: 7, ms: 900 };
    const message = { id: 'a1', role: 'assistant' as const, content: '', createdAt: 1, images: [`nekko-blob:${'b'.repeat(64)}.png`], generated };
    const html = renderToStaticMarkup(<MessageBubble message={message as never} chronological onEditImage={vi.fn()} />);
    expect(html).toContain('data-picture-missing="coming"');
    expect(html).toContain('aspect-ratio:768 / 512');
    expect(html).not.toContain('data-edit-image');
  });
});

describe('narration replies', () => {
  const spoken = { task: 'narrate' as const, engine: 'system' as const, voiceId: 'Samantha', speed: 1.1, format: 'm4a' as const, askedFormat: 'mp3' as const, parts: [{ title: 'Intro', text: 'Hello there.' }, { title: null, text: 'Bye.' }], ms: 900 };
  const message = { id: 'n1', role: 'assistant' as const, content: '', createdAt: 1, audio: [{ src: 'data:audio/mp4;base64,AA==', mime: 'audio/mp4', name: 'narration.m4a' }], spoken };

  it('plays the recording, offers Save, says what it was read with and folds the script by part', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological />);
    expect(html).toContain('data-narration');
    expect(html).toMatch(/<audio[^>]*src="data:audio\/mp4;base64,AA=="/);
    expect(html).toContain('download="narration.m4a"');
    expect(html).toContain('Script · 2 parts');
    expect(html).toContain('Intro: </span>Hello there.');
  });

  it('names the file type it fell back to', () => {
    expect(spokenSummary(spoken)).toBe('Samantha · 1.1× · M4A (MP3 needs ffmpeg: Settings › Voice downloads)');
    expect(spokenSummary({ ...spoken, voiceId: null, askedFormat: 'm4a' })).toBe('System voice · 1.1× · M4A');
  });

  it('names Kokoro voices and lets a part with a start play from there', () => {
    expect(voiceLabel('kokoro:bf_emma')).toBe('Emma (Kokoro)');
    expect(voiceLabel(null)).toBe('System voice');
    const kokoro = { ...message, spoken: { ...spoken, engine: 'kokoro' as const, voiceId: 'kokoro:af_heart', parts: [{ title: 'Intro', text: 'Hi.', start: 0 }, { title: 'Install', text: 'Get it.', start: 72.4 }] } };
    const html = renderToStaticMarkup(<MessageBubble message={kokoro} chronological />);
    expect(html).toContain('Heart (Kokoro)');
    expect(html).toContain('data-part-start="72.4"');
    expect(html).toContain('>1:12</button>');
  });
});

describe('edited recordings', () => {
  const edited = { task: 'edit' as const, source: 'ep12.wav', steps: ['denoise' as const, 'pauses' as const, 'loudness' as const], noise: 'medium' as const, maxPause: 1, format: 'mp3', askedFormat: 'mp3', video: false, beforeSeconds: 2472.3, afterSeconds: 2260, beforeLufs: -27.6, afterLufs: -16, targetLufs: -16, ms: 900 };
  const message = { id: 'e1', role: 'assistant' as const, content: '', createdAt: 1, audio: [{ src: 'data:audio/mpeg;base64,AA==', mime: 'audio/mpeg', name: 'ep12 (edited).mp3' }], edited };

  it('plays the file and says what changed, in length and loudness', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological />);
    expect(html).toContain('data-edited');
    expect(html).toContain('Noise reduced');
    expect(html).toContain('Pauses shortened');
    expect(html).toContain('41:12 \u2192 37:40 \u00B7 -27.6 \u2192 -16 LUFS \u00B7 MP3');
    expect(html).toContain('download="ep12 (edited).mp3"');
    expect(html).toMatch(/<audio[^>]*aria-label="Edited recording 1"/);
  });

  it('leaves loudness out when it was left alone, and plays an edited video in a video player', () => {
    expect(editedSummary({ ...edited, beforeLufs: null, afterLufs: null, steps: ['denoise'] })).toBe('41:12 \u2192 37:40 \u00B7 MP3');
    const video = { ...message, audio: [{ src: 'data:video/mp4;base64,AA==', mime: 'video/mp4', name: 'clip (edited).mp4' }], edited: { ...edited, video: true, format: 'mp4', askedFormat: 'mp3' } };
    const html = renderToStaticMarkup(<MessageBubble message={video} chronological />);
    expect(html).toMatch(/<video[^>]*src="data:video\/mp4/);
    expect(html).not.toContain('needs ffmpeg');
  });
});
