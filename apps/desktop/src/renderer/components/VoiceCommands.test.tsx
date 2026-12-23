// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VoiceSettings } from '@nekko-agent/shared';
import { VoiceCommands } from './VoiceCommands.js';

let root: Root;
let host: HTMLElement;
let saved: VoiceSettings;
function Page() {
  const [voice, setVoice] = useState<VoiceSettings>({ commands: [{ id: 'a', say: 'standup', text: 'Post the standup' }] });
  saved = voice;
  return <VoiceCommands voice={voice} update={async (patch) => setVoice((v) => ({ ...v, ...patch }))} />;
}
const type = (label: string, value: string) => act(async () => {
  const input = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const add = () => act(async () => host.querySelector('form')!.requestSubmit());

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Settings > Dictation > Your commands', () => {
  it('adds one, replaces the same phrase and removes one', async () => {
    await type('What you say', 'Nekko, ship notes'); await type('What it sends', 'Write the release notes'); await add();
    expect(saved.commands).toEqual([{ id: 'a', say: 'standup', text: 'Post the standup' }, { id: expect.any(String), say: 'ship notes', text: 'Write the release notes' }]);
    await type('What you say', 'Standup'); await type('What it sends', 'New'); await add();
    expect(saved.commands?.map((c) => c.text)).toEqual(['Write the release notes', 'New']);
    await act(async () => (host.querySelector('[aria-label="Remove standup"]') as HTMLButtonElement).click());
    expect(saved.commands?.map((c) => c.say)).toEqual(['ship notes']);
  });
  it('refuses words that already do something, and keeps what was typed', async () => {
    await type('What you say', 'Send it'); await type('What it sends', 'x'); await add();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('already does something');
    expect(saved.commands).toHaveLength(1);
  });
});
