import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickVoice, speakable, speakLocally, speechParts } from './speakLocally.js';

describe('speakable', () => {
  it('reads the words and leaves out code, addresses and Markdown marks', () => {
    expect(speakable('## Done\n\nI fixed **the bug** in `login.ts`, see [the PR](https://x.test/1).\n\n```ts\nconst a = 1;\n```\n\n- First\n- _Second_\n\nhttps://x.test/2')).toBe('Done\nI fixed the bug in login.ts, see the PR.\nFirst\nSecond\nlink');
  });
  it('keeps names with underscores, and reads a table as its cells', () => {
    expect(speakable('Set snake_case_name to 2 * 3')).toBe('Set snake_case_name to 2 * 3');
    expect(speakable('| A | B |\n|---|---|\n| 1 | 2 |')).toBe('A, B\n1, 2');
  });
  it('leaves no tag behind when removing one forms another', () => {
    expect(speakable('A <<b>i>word')).toBe('A word');
  });
  it('drops a code block that was never closed', () => {
    expect(speakable('Run this:\n```sh\nnpm test')).toBe('Run this:');
  });
});

it('splits long lines at sentences', () => {
  expect(speechParts('One. Two. Three.\nFour', 10)).toEqual(['One. Two.', 'Three.', 'Four']);
});

it('picks a voice in the language asked for, its default first', () => {
  const voices = [{ lang: 'en-US', default: true }, { lang: 'ja-JP', default: false }, { lang: 'en-GB', default: false }];
  expect(pickVoice(voices, 'ja')).toBe(voices[1]);
  expect(pickVoice(voices, 'en-GB')).toBe(voices[0]);
  expect(pickVoice(voices, 'fr')).toBe(voices[0]);
  expect(pickVoice([], 'en')).toBeUndefined();
});

describe('speakLocally', () => {
  afterEach(() => vi.unstubAllGlobals());
  const speech = (voices: object[], speak: (u: { text: string; onend(): void }) => void) => {
    const s = { getVoices: () => voices, speak: vi.fn(speak), cancel: vi.fn(), addEventListener: (_: string, fn: () => void) => fn(), removeEventListener: () => {} };
    vi.stubGlobal('window', { speechSynthesis: s });
    vi.stubGlobal('navigator', { language: 'en-US' });
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
    return s;
  };
  it('never uses a voice that sends the text to a server', async () => {
    const s = speech([{ lang: 'en-US', localService: false, default: true }], () => {});
    await expect(speakLocally('Hi', new AbortController().signal)).rejects.toThrow('no voice');
    expect(s.speak).not.toHaveBeenCalled();
  });
  it('reads every part, and stops at once when told to', async () => {
    const local = [{ lang: 'en-US', localService: true, default: true }];
    const all = speech(local, (u) => u.onend());
    await speakLocally('One\nTwo', new AbortController().signal);
    expect(all.speak).toHaveBeenCalledTimes(2);
    const stop = new AbortController();
    const cut = speech(local, () => stop.abort());
    await speakLocally('One\nTwo', stop.signal);
    expect(cut.speak).toHaveBeenCalledTimes(1);
    expect(cut.cancel).toHaveBeenCalled();
  });
});
