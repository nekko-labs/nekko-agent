// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceSettings } from '@nekko-agent/shared';
import { VoiceWords, addWord, heardList } from './VoiceWords.js';

let root: Root;
let host: HTMLElement;
let saved: VoiceSettings;
function Page() {
  const [voice, setVoice] = useState<VoiceSettings>({ words: [{ text: 'getsu', heard: ['get sue'] }], ignoredWords: ['Floop'] });
  saved = voice;
  return <VoiceWords voice={voice} update={async (patch) => setVoice((v) => ({ ...v, ...patch }))} />;
}
const press = (label: string) => act(async () => (host.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement).click());

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const learned = [{ text: 'findadoc', from: 'project' }, { text: 'Floop', from: 'chats', chats: 3 }, { text: 'Kallarity', from: 'chats', chats: 4 }];
  Object.assign(window, { nekko: { voiceWords: vi.fn(async () => ({ learned })) } });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Settings > Dictation > Words', () => {
  it('offers what was picked up, without the ignored names', () => {
    const list = host.querySelector('[aria-label="Picked-up words"]')!;
    expect(list.textContent).toContain('findadocProject');
    expect(list.textContent).toContain('In 4 chats');
    expect(list.textContent).not.toContain('Floop');
  });
  it('keeps one, ignores one and removes one', async () => {
    await press('Keep findadoc');
    expect(saved.words?.map((w) => w.text)).toEqual(['findadoc', 'getsu']);
    await press('Ignore Kallarity');
    expect(saved.ignoredWords).toEqual(['Floop', 'Kallarity']);
    expect(host.querySelector('[aria-label="Picked-up words"]')).toBeNull();
    await press('Remove getsu');
    expect(saved.words?.map((w) => w.text)).toEqual(['findadoc']);
  });
  it('saves how a word is misheard when the field is left', async () => {
    const input = host.querySelector('[aria-label="getsu: also heard as"]') as HTMLInputElement;
    await act(async () => { input.focus(); input.value = 'get sue,  gets you , '; input.blur(); });
    expect(saved.words).toEqual([{ text: 'getsu', heard: ['get sue', 'gets you'] }]);
  });
  it('never lists a word twice or over the limit', () => {
    const words = [{ text: 'getsu' }];
    expect(addWord(words, ' Getsu ')).toBe(words);
    expect(addWord(words, '  ')).toBe(words);
    expect(addWord(words, 'nekko   apfs')[0]).toEqual({ text: 'nekko apfs' });
    const many = Array.from({ length: 200 }, (_, i) => ({ text: `w${i}` }));
    expect(addWord(many, 'one more')).toBe(many);
    expect(heardList('a, a, b')).toEqual(['a', 'b']);
  });
});
