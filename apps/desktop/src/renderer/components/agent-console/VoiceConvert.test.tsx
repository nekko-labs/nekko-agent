import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MadeVoice, VoicePackStatus } from '@nekko-agent/shared';
import { DEFAULT_VOICE_CHAT_PARAMS } from '@nekko-agent/shared';
vi.mock('../Markdown.js', () => ({ Markdown: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock('./rowState.js', () => ({ useRowState: (_key: string, value: unknown) => [value, vi.fn()] }));
vi.mock('./ToolCard.js', () => ({ ToolCard: () => <div>Tool</div> }));
import { ClipStep, ConsentStep, OpenVoiceSetupCardView, VoiceLibraryList, convertSource, convertTargetName, isConvertTarget } from './VoiceConvert.js';
import { RUNNABLE_VOICE_TASKS, VoiceTaskSettings } from './VoiceConfigurations.js';
import { MessageBubble, spokenSummary } from './MessageBubble.js';

const statements = [
  { basis: 'own' as const, statement: 'This is my own voice.' },
  { basis: 'permission' as const, statement: 'I have the permission of the person whose voice this is to make a copy of it and use it.' },
];
const noop = () => {};
const consent = (over: Partial<React.ComponentProps<typeof ConsentStep>> = {}) =>
  renderToStaticMarkup(<ConsentStep statements={statements} basis="own" speaker="" confirmed={false} onBasis={noop} onSpeaker={noop} onConfirmed={noop} onContinue={noop} onCancel={noop} {...over} />);

describe('consent comes before a voice is made', () => {
  it('shows the statement and keeps Continue off until it is confirmed', () => {
    const html = consent();
    expect(html).toContain('This is my own voice.');
    expect(html).toMatch(/data-consent-continue[^>]*disabled|disabled=""[^>]*data-consent-continue/);
    expect(html).not.toContain('data-consent-speaker');
    expect(consent({ confirmed: true })).not.toMatch(/disabled=""[^>]*data-consent-continue|data-consent-continue[^>]*disabled/);
  });

  it('asks whose voice it is when it is someone else’s, and needs a name before Continue', () => {
    const base = { basis: 'permission' as const, confirmed: true };
    expect(consent(base)).toContain('data-consent-speaker');
    expect(consent(base)).toContain('permission of the person');
    expect(consent(base)).toMatch(/disabled=""[^>]*data-consent-continue|data-consent-continue[^>]*disabled/);
    expect(consent({ ...base, speaker: 'Ada' })).not.toMatch(/disabled=""[^>]*data-consent-continue|data-consent-continue[^>]*disabled/);
  });

  it('says what is saved with the voice', () => {
    expect(consent()).toContain('fingerprint of the clip');
  });

  it('asks for the clip and a name only on the second step, and makes only when both are there', () => {
    const step = (p: Partial<React.ComponentProps<typeof ClipStep>>) => renderToStaticMarkup(<ClipStep name="" clipLabel={null} recording={false} busy={false} error="" onName={noop} onChoose={noop} onRecord={noop} onMake={noop} onBack={noop} {...p} />);
    const blocked = /disabled=""[^>]*data-voice-make|data-voice-make[^>]*disabled/;
    expect(step({})).toMatch(blocked);
    expect(step({ clipLabel: 'dad.m4a' })).toMatch(blocked);
    expect(step({ clipLabel: 'dad.m4a', name: 'Dad' })).not.toMatch(blocked);
    expect(step({ error: 'too little speech' })).toContain('too little speech');
    expect(step({ busy: true, clipLabel: 'a', name: 'b' })).toContain('Learning the voice');
  });
});

describe('OpenVoice setup card', () => {
  const pack: VoicePackStatus = { id: 'openvoice', label: 'OpenVoice', version: 'v', licence: 'MIT, BSD-3-Clause, PSF-2.0', notice: '', bytes: 238_000_000, installed: false, installing: false, progress: 0, error: null };
  it('shows size and licence before Get it, then progress, then setup', () => {
    const idle = renderToStaticMarkup(<OpenVoiceSetupCardView pack={pack} act={vi.fn()} />);
    expect(idle).toContain('238 MB');
    expect(idle).toContain('MIT');
    expect(idle).toContain('data-pack-install="openvoice"');
    const going = renderToStaticMarkup(<OpenVoiceSetupCardView pack={{ ...pack, installing: true, progress: 0.4 }} act={vi.fn()} />);
    expect(going).toContain('40%');
    const setup = renderToStaticMarkup(<OpenVoiceSetupCardView pack={{ ...pack, installing: true, finishing: true, progress: 1 }} act={vi.fn()} />);
    expect(setup).toContain('Setting up');
    const failed = renderToStaticMarkup(<OpenVoiceSetupCardView pack={{ ...pack, error: 'The download did not match its checksum.' }} act={vi.fn()} />);
    expect(failed).toContain('did not match its checksum');
  });
});

describe('Convert panel and sending', () => {
  it('is runnable and no longer offers Keep my pitch', () => {
    expect(RUNNABLE_VOICE_TASKS.has('convert')).toBe(true);
    const html = renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'convert' }} save={noop} withVoice={false} />);
    expect(html).not.toContain('Keep my pitch');
    expect(html).toContain('File type');
  });

  it('converts to Kokoro voices and made voices only', () => {
    expect(isConvertTarget('kokoro:bf_emma')).toBe(true);
    expect(isConvertTarget('voice_1abc')).toBe(true);
    for (const bad of [undefined, '', 'Samantha', 'voice_../x', 'voice_']) expect(isConvertTarget(bad)).toBe(false);
    const mine = [{ id: 'voice_a', name: 'Dad' }] as MadeVoice[];
    expect(convertTargetName('voice_a', [], mine)).toBe('Dad');
    expect(convertTargetName('kokoro:bf_emma', [{ id: 'kokoro:bf_emma', name: 'Emma', locale: 'en-GB' }], mine)).toBe('Emma (Kokoro)');
    expect(convertTargetName('Samantha', [], mine)).toBeNull();
  });

  it('takes exactly one recording or video from what is attached', () => {
    expect(convertSource(['/a/talk.mp4', '/a/notes.md'])).toEqual({ path: '/a/talk.mp4' });
    expect('error' in convertSource(['/a/notes.md'])).toBe(true);
    expect('error' in convertSource([])).toBe(true);
    expect(convertSource(['/a/a.m4a', '/a/b.wav'])).toEqual({ error: 'Convert takes one recording at a time. Attach just one.' });
  });
});

describe('the voices a person made', () => {
  const voices = [
    { id: 'voice_a', name: 'Dad', createdAt: 2, engine: 'mine', consent: { basis: 'permission', speaker: 'Dad', at: 1, statement: 's' } },
    { id: 'voice_b', name: 'Me', createdAt: 1, engine: 'mine', consent: { basis: 'own', speaker: null, at: 1, statement: 's' } },
  ] as MadeVoice[];
  it('lists them with how each was allowed, and offers rename, delete and make another', () => {
    const html = renderToStaticMarkup(<VoiceLibraryList voices={voices} onRename={noop} onDelete={noop} onMake={noop} />);
    expect(html).toContain('Dad, with permission');
    expect(html).toContain('Your own voice');
    expect(html).toContain('Rename');
    expect(html).toContain('Delete');
    expect(html).toContain('data-make-voice-open');
    expect(renderToStaticMarkup(<VoiceLibraryList voices={[]} onRename={noop} onDelete={noop} onMake={noop} />)).toContain('not made a voice yet');
  });
});

describe('a converted reply', () => {
  const spoken = { task: 'convert' as const, engine: 'openvoice' as const, voiceId: 'kokoro:bf_emma', speed: 1, format: 'mp3' as const, askedFormat: 'mp3' as const, parts: [], ms: 5, convert: { source: 'talk.m4a', voice: 'Emma (Kokoro)', kind: 'audio' as const } };
  it('names the source and the voice, and plays the result', () => {
    const message = { id: 'c1', role: 'assistant' as const, content: '', createdAt: 1, audio: [{ src: 'data:audio/mpeg;base64,AA==', mime: 'audio/mpeg', name: 'converted.mp3' }], spoken };
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological />);
    expect(spokenSummary(spoken)).toBe('Converted talk.m4a to Emma (Kokoro) · MP3');
    expect(html).toContain('Converted talk.m4a to Emma (Kokoro)');
    expect(html).toMatch(/<audio[^>]*src="data:audio\/mpeg/);
  });
  it('points to the saved file when a video (or a very long recording) was written beside the source', () => {
    const message = { id: 'c2', role: 'assistant' as const, content: '', createdAt: 1, spoken: { ...spoken, format: 'mp4' as const, convert: { ...spoken.convert, source: 'talk.mp4', kind: 'video' as const, path: '/Users/p/talk - Emma -Kokoro-.mp4' } } };
    const html = renderToStaticMarkup(<MessageBubble message={message} chronological />);
    expect(html).toContain('data-converted-file');
    expect(html).toContain('talk - Emma -Kokoro-.mp4');
    expect(html).toContain('Open');
    expect(html).not.toContain('<audio');
  });
});
