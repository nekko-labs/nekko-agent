import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../Markdown.js', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock('./rowState.js', () => ({ useRowState: (_key: string, value: unknown) => [value, vi.fn()] }));
vi.mock('./ToolCard.js', () => ({ ToolCard: () => <div>Tool</div> }));
import { MessageBubble, stillLong, editedSummary, misfitNote, voiceOverSummary, spokenSummary, transcriptTime, voiceLabel } from './MessageBubble.js';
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

describe('an imported message with attached documents (#4097)', () => {
  const message = {
    id: 'm1', role: 'user' as const, content: 'Summarise this.', createdAt: 1,
    attachments: [{ name: 'notes.txt', text: 'abc' }, { name: 'page.html', text: '<script>alert(1)</script>' }],
  };

  it('shows each one closed, by name, with its text as plain text inside', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} />);

    const shown = [...html.matchAll(/<details[^>]*>(.*?)<\/details>/g)].map((m) => m[1]);
    expect(shown).toHaveLength(2);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    expect(shown[0]).toMatch(/<summary[^>]*>notes\.txt<span[^>]*> · 1 KB<\/span><\/summary><pre[^>]*>abc<\/pre>/);
    expect(shown[1]).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html.indexOf('notes.txt')).toBeLessThan(html.indexOf('Summarise this.'));
  });

  it.each([false, true])('shows documents attached to a reply (chronological=%s)', (chronological) => {
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, role: 'assistant' as const, attachments: [{ name: 'out.md', text: '# Out' }] }} chronological={chronological} />);

    expect(html).toContain('out.md');
    expect(html).toContain('# Out');
  });

  it('offers no Edit, Reset here or Split here, which would re-send it without its attachments', () => {
    const actions = { onResend: vi.fn(), onReset: vi.fn(), onSplit: vi.fn() };

    const attached = renderToStaticMarkup(<MessageBubble message={message} {...actions} />);
    const plain = renderToStaticMarkup(<MessageBubble message={{ ...message, attachments: undefined }} {...actions} />);

    for (const label of ['>Edit<', '>Reset here<', '>Split here<']) {
      expect(attached).not.toContain(label);
      expect(plain).toContain(label);
    }
    expect(attached).toContain('Copy');
  });

  it.each(['user', 'assistant'] as const)('shows an attachment-only %s message in chronological mode', (role) => {
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, role, content: '', attachments: [{ name: 'a.md', text: '# A' }] }} chronological />);

    expect(html).toContain('<summary');
    expect(html).toContain('# A');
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

describe('redo per part, with versions', () => {
  const v = (n: number, text: string, speed: number, voiceId = 'kokoro:af_heart') => ({ n, text, speed, voiceId, engine: 'kokoro' as const, src: 'data:audio/wav;base64,AA==', mime: 'audio/wav', at: n });
  const spoken = {
    task: 'narrate' as const, engine: 'kokoro' as const, voiceId: 'kokoro:af_heart', speed: 1, format: 'wav' as const, askedFormat: 'wav' as const, ms: 10,
    parts: [
      { title: 'Intro', text: 'Hi.', start: 0, version: 1, versions: [v(1, 'Hi.', 1)] },
      { title: 'Install', text: 'Get it now.', start: 3, version: 2, versions: [v(1, 'Get it.', 1), v(2, 'Get it now.', 0.9, 'kokoro:bf_emma')] },
    ],
  };
  const message = { id: 'n2', role: 'assistant' as const, content: '', createdAt: 1, audio: [{ src: 'data:audio/wav;base64,AA==', mime: 'audio/wav', name: 'narration.wav' }], spoken };
  const handlers = { onRedo: async () => {}, onVersion: async () => {}, onRedoAll: async () => {} };

  it('puts Redo on every part and a version switch only on a part with more than one', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological partRedo={handlers} />);
    expect(html.match(/data-part-redo-open/g)).toHaveLength(2);
    expect(html.match(/data-part-version/g)).toHaveLength(1);
    expect(html).toContain('v1 \u00B7 Heart (Kokoro) \u00B7 1\u00D7');
    expect(html).toMatch(/<option value="2" selected[^>]*>v2 \u00B7 Emma \(Kokoro\) \u00B7 0.9\u00D7/);
  });

  it('offers nothing for a reply made before parts kept their own recordings, or without handlers', () => {
    const old = { ...message, spoken: { ...spoken, parts: spoken.parts.map(({ title, text, start }) => ({ title, text, start })) } };
    expect(renderToStaticMarkup(<MessageBubble message={old} chronological partRedo={handlers} />)).not.toContain('data-part-redo');
    expect(renderToStaticMarkup(<MessageBubble message={message} chronological />)).not.toContain('data-part-redo');
  });

  it('offers Redo all parts once every part has a recording', () => {
    expect(renderToStaticMarkup(<MessageBubble message={message} chronological partRedo={handlers} />)).toContain('data-redo-all="part"');
    const single = { ...message, spoken: { ...spoken, parts: [spoken.parts[0]] } };
    expect(renderToStaticMarkup(<MessageBubble message={single} chronological partRedo={handlers} />)).not.toContain('data-redo-all');
  });

  it('greys Redo while a part is being read again', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological partRedo={{ ...handlers, redoing: 'n2:1' }} />);
    expect(html).toContain('Reading again');
  });
});

describe('redo per line of a voice over', () => {
  const take = (n: number, text: string, speed = 1) => ({ n, text, speed, voiceId: 'kokoro:af_heart', engine: 'kokoro' as const, src: 'data:audio/mp4;base64,AA==', mime: 'audio/mp4', at: n });
  const meta = (kept: boolean) => ({
    task: 'voiceover' as const, source: 'demo.mp4', engine: 'kokoro' as const, voiceId: 'kokoro:af_heart', words: 'mine' as const, from: 'typed' as const, timing: 'continuous' as const,
    original: 'lower' as const, subtitles: true, speed: 1, format: 'mp4', video: true, encoder: null, seconds: 20, targetLufs: -14, afterLufs: -14, didNotFit: [], files: [], path: null, ms: 5,
    lines: [
      { start: 0, end: 5, text: 'One.', tempo: 1, ...(kept ? { version: 1, versions: [take(1, 'One.')] } : {}) },
      { start: 5.5, end: 9, text: 'Two now.', tempo: 1, ...(kept ? { version: 2, versions: [take(1, 'Two.'), take(2, 'Two now.', 0.9)] } : {}) },
    ],
  });
  const message = (kept: boolean) => ({ id: 'v1', role: 'assistant' as const, content: '', createdAt: 1, voiceOver: meta(kept) });
  const handlers = { onRedo: async () => {}, onVersion: async () => {}, onRedoAll: async () => {} };

  it('puts Redo on every line, a version switch where there are two, and Redo all lines', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message(true)} chronological partRedo={handlers} />);
    expect(html.match(/data-part-redo-open/g)).toHaveLength(2);
    expect(html.match(/data-part-version/g)).toHaveLength(1);
    expect(html).toContain('data-redo-all="line"');
    expect(html).toContain('aria-label="Version of line 2"');
  });

  it('offers nothing for a voice over made before lines kept their own takes', () => {
    expect(renderToStaticMarkup(<MessageBubble message={message(false)} chronological partRedo={handlers} />)).not.toContain('data-part-redo');
    expect(renderToStaticMarkup(<MessageBubble message={message(true)} chronological />)).not.toContain('data-part-redo');
  });
});

describe('transcript replies', () => {
  const transcript = {
    task: 'transcribe' as const, engine: 'whisper-base', source: 'Team sync.mp4', language: null, duration: 3125, speakers: 2, timestamps: true,
    segments: [], ms: 5000,
    paragraphs: [{ start: 4, end: 8, text: 'Let\u2019s start with the release.', speaker: 'Speaker 1' }, { start: 65.4, end: 70, text: 'Voice ships this week.', speaker: 'Speaker 2' }],
    files: [{ format: 'txt' as const, name: 'Team sync.txt', mime: 'text/plain', src: 'data:text/plain;base64,AA==' }, { format: 'srt' as const, name: 'Team sync.srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,AA==' }],
  };
  const message = { id: 't1', role: 'assistant' as const, content: '[00:00:04] Speaker 1: Let\u2019s start with the release.', createdAt: 1, transcript };

  it.each([true, false])('draws each paragraph with its time and speaker, with Save TXT and Save SRT (chronological=%s)', (chronological) => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological={chronological} />);
    expect(html).toContain('data-transcript');
    expect(html.match(/data-transcript-line/g)).toHaveLength(2);
    expect(html).toContain('>00:01:05</span>');
    expect(html).toContain('>Speaker 2</span>');
    expect(html).toContain('download="Team sync.srt"');
    expect(html).toContain('Save TXT');
    expect(html).toContain('Team sync.mp4 · 52:05 · 2 speakers · Language detected');
    // The text is the message's content for Copy and search, not drawn a second time as Markdown.
    expect(html.match(/Let\u2019s start with the release\./g)).toHaveLength(1);
  });

  it('leaves out the time when timestamps were off and says when speakers were not named', () => {
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, transcript: { ...transcript, timestamps: false, speakers: 0, language: 'de', paragraphs: [{ start: 0, end: 2, text: 'Hallo.' }] } }} chronological />);
    expect(html).not.toContain('00:00:00');
    expect(html).toContain('Speakers not named · de');
    expect(transcriptTime(3725)).toBe('01:02:05');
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

  it('counts the ums and uhs removed, and says when there were none or the picture was re-encoded', () => {
    expect(editedSummary({ ...edited, steps: ['fillers'], fillers: 7, beforeLufs: null, afterLufs: null })).toBe('41:12 \u2192 37:40 \u00B7 7 ums and uhs removed \u00B7 MP3');
    expect(editedSummary({ ...edited, fillers: 1, beforeLufs: null, afterLufs: null })).toContain('1 um or uh removed');
    expect(editedSummary({ ...edited, fillers: 0, beforeLufs: null, afterLufs: null })).toContain('no ums or uhs found');
    expect(editedSummary({ ...edited, video: true, format: 'mp4', askedFormat: 'mp3', fillers: 2, encoder: 'h264_videotoolbox', beforeLufs: null, afterLufs: null })).toBe('41:12 \u2192 37:40 \u00B7 2 ums and uhs removed \u00B7 MP4 \u00B7 picture re-encoded (h264_videotoolbox)');
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, edited: { ...edited, steps: ['fillers' as const, 'loudness' as const], fillers: 3 } }} chronological />);
    expect(html).toContain('Ums and uhs removed');
  });

  it('leaves loudness out when it was left alone, and plays an edited video in a video player', () => {
    expect(editedSummary({ ...edited, beforeLufs: null, afterLufs: null, steps: ['denoise'] })).toBe('41:12 \u2192 37:40 \u00B7 MP3');
    const video = { ...message, audio: [{ src: 'data:video/mp4;base64,AA==', mime: 'video/mp4', name: 'clip (edited).mp4' }], edited: { ...edited, video: true, format: 'mp4', askedFormat: 'mp3' } };
    const html = renderToStaticMarkup(<MessageBubble message={video} chronological />);
    expect(html).toMatch(/<video[^>]*src="data:video\/mp4/);
    expect(html).not.toContain('needs ffmpeg');
  });
});

describe('voice overs', () => {
  const voiceOver = {
    task: 'voiceover' as const, source: 'demo.mp4', engine: 'kokoro' as const, voiceId: 'kokoro:af_heart', words: 'mine' as const, from: 'typed' as const,
    timing: 'continuous' as const, original: 'lower' as const, subtitles: true, speed: 1, format: 'mp4', video: true, encoder: null, seconds: 48, targetLufs: -14, afterLufs: -14,
    lines: [{ start: 0, end: 4, text: 'This is Models.', tempo: 1 }, { start: 65, end: 70, text: 'Pick one.', tempo: 1.2 }],
    didNotFit: [{ line: 2, start: 65, text: 'Pick one.', over: 1.5, cut: false }, { line: 3, start: 80, text: 'Gone.', over: 2, cut: true }],
    files: [{ format: 'srt' as const, name: 'demo (voice over).srt', mime: 'application/x-subrip', src: 'data:application/x-subrip;base64,AA==' }],
    path: null, ms: 900,
  };
  const message = { id: 'v1', role: 'assistant' as const, content: '', createdAt: 1, audio: [{ src: 'data:video/mp4;base64,AA==', mime: 'video/mp4', name: 'demo (voice over).mp4' }], voiceOver };

  it('plays the video, says how it was made, lists what did not fit and offers the SRT', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological />);
    expect(html).toMatch(/<video[^>]*src="data:video\/mp4/);
    expect(html).toContain('Heart (Kokoro) \u00B7 Original lowered \u00B7 Subtitles \u00B7 MP4');
    expect(html).toContain('Line 2 (1:05) runs 1.5 s past its room.');
    expect(html).toContain('Line 3 (1:20) runs past the end of the video and is cut.');
    expect(html).toContain('data-voiceover-save="srt"');
    expect(html).toContain('download="demo (voice over).srt"');
    expect(html).toContain('Script · 2 lines');
    expect(html).toContain('This is Models.');
  });

  it('offers one-tap fixes for lines that run long only when Runs long is Ask me, and hides those let run over', () => {
    const onFit = vi.fn().mockResolvedValue(undefined);
    const handlers = { onRedo: vi.fn(), onVersion: vi.fn(), onRedoAll: vi.fn(), onFit };
    const asking = renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, runsLong: 'ask' as const } }} partRedo={handlers} chronological />);
    expect(asking).toContain('data-voiceover-fix="trim" data-voiceover-fix-line="2"');
    expect(asking).toContain('data-voiceover-fix="speed"');
    expect(asking).toContain('data-voiceover-fix="over"');
    expect(asking).toContain('data-voiceover-fix-all-of="trim"');
    const chosen = renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, runsLong: 'speed' as const } }} partRedo={handlers} chronological />);
    expect(chosen).toContain('Line 2 (1:05)');
    expect(chosen).not.toContain('data-voiceover-fix=');
    const some = renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, runsLong: 'ask' as const, accepted: [1] } }} partRedo={handlers} chronological />);
    expect(some).not.toContain('Line 2 (1:05)');
    expect(some).toContain('Line 3 (1:20)');
    expect(stillLong({ ...voiceOver, accepted: [1, 2] })).toEqual([]);
    expect(renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, runsLong: 'trim' as const, runsLongNote: 'Runs long could not shorten the words: no model.' } }} chronological />)).toContain('data-voiceover-long-note');
  });

  it('says when subtitles are burned in, and why a burn became a soft track', () => {
    const burned = { ...voiceOver, subtitleMode: 'burned' as const, subtitleNote: null, encoder: 'h264_videotoolbox' };
    expect(voiceOverSummary(burned)).toBe('Heart (Kokoro) \u00B7 Original lowered \u00B7 Subtitles burned in \u00B7 MP4 \u00B7 picture converted (h264_videotoolbox)');
    expect(renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: burned }} chronological />)).not.toContain('data-voiceover-subtitle-note');
    const note = 'This ffmpeg cannot draw subtitles into a picture (no libass), so they are a track in the video and a .srt file instead.';
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, subtitleMode: 'soft' as const, subtitleNote: note } }} chronological />);
    expect(html).toContain('data-voiceover-subtitle-note');
    expect(html).toContain('no libass');
    expect(voiceOverSummary({ ...voiceOver, subtitleMode: 'soft' as const })).toContain('Subtitles \u00B7 MP4');
  });

  it('names a converted picture and a muted original, and leaves the misfit list out when all fit', () => {
    expect(voiceOverSummary({ ...voiceOver, original: 'mute', subtitles: false, encoder: 'h264_videotoolbox' })).toBe('Heart (Kokoro) \u00B7 Original muted \u00B7 MP4 \u00B7 picture converted (h264_videotoolbox)');
    expect(misfitNote(voiceOver.didNotFit[1])).toContain('cut');
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, voiceOver: { ...voiceOver, didNotFit: [], files: [] } }} chronological />);
    expect(html).not.toContain('data-voiceover-misfits');
  });

  it('shows where a big result was saved', () => {
    const big = { ...message, audio: undefined, voiceOver: { ...voiceOver, path: '/v/demo - voice over.mp4' } };
    const html = renderToStaticMarkup(<MessageBubble message={big} chronological />);
    expect(html).toContain('Saved next to the original as demo - voice over.mp4');
  });
});
