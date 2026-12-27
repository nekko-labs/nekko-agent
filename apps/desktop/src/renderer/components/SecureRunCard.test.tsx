// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SecureRunState, SecureRunView } from '@nekko-agent/shared';
import { Markdown } from './Markdown.js';
import { ChatCodeRun, type ChatCodeRunTarget } from './ChatCodeRun.js';
import { ReplyChoicesChat, ReplyChoicesMessage } from './ReplyChoices.js';
import { cardKey, readDraft, saveDraft } from '../secureRun.js';

const openHypergatePane = vi.hoisted(() => vi.fn());
vi.mock('../store.js', () => {
  const state = { openHypergatePane, openBrowserPane: vi.fn(), hypergate: null, sessions: [], computers: [] };
  return { useStore: Object.assign((pick: (s: unknown) => unknown) => pick(state), { getState: () => state }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BODY = 'Set up push\nfile KEY: Push key\ntext ID: Key ID from KEY AuthKey_*.p8\nsecret TOKEN: Token\nrun fly secrets import\ninput\nK={{KEY}} I={{ID}}';
const REPLY = `Fill this in:\n\n\`\`\`secure-run\n${BODY}\n\`\`\``;
const CARD = {
  title: 'Set up push', command: 'fly secrets import', program: 'fly', input: 'K={{KEY}} I={{ID}}', env: ['TOKEN'],
  fields: [
    { kind: 'file', name: 'KEY', label: 'Push key', link: 'https://developer.apple.com/x' },
    { kind: 'text', name: 'ID', label: 'Key ID', from: { field: 'KEY', pattern: 'AuthKey_*.p8' } },
    { kind: 'secret', name: 'TOKEN', label: 'Token' },
  ],
} as const;
// jsdom has no SVG animation clock.
Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {}, getCurrentTime: () => 0 });

const KEY = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n';

let root: Root | undefined;
let host: HTMLDivElement;
let view: SecureRunView;
let state: SecureRunState;
const send = vi.fn();
const share = vi.fn();
const api = {
  secureRunCard: vi.fn(async () => view),
  secureRunState: vi.fn(async () => state),
  secureRun: vi.fn(async (): Promise<SecureRunState> => ({ status: 'running', startedAt: Date.now() })),
  secureRunEnd: vi.fn(async () => true),
  secureRunKey: vi.fn(async (): Promise<string | null> => '#credentials/fly-token/request'),
  startHypergate: vi.fn(async () => null),
  secureRunTrash: vi.fn(async () => state),
  pathForFile: vi.fn(() => '/Users/me/Downloads/AuthKey_7K2Q9XM4RT.p8'),
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  view = { card: CARD as never, run: { status: 'open' } };
  (window as unknown as { nekko: unknown }).nekko = api;
});
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; vi.clearAllMocks(); vi.useRealTimers(); saveDraft(cardKey('s1', 'a1', BODY), {}); });

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
async function mount(opts: { target?: ChatCodeRunTarget | null; send?: typeof send | null; text?: string; sessionId?: string } = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const target = opts.target === undefined ? { sessionId: opts.sessionId ?? 's1', share } : opts.target;
  act(() => root!.render(
    <div onDrop={paneDrop}><ChatCodeRun.Provider value={target}><ReplyChoicesChat.Provider value={{ messages: [], send: opts.send === null ? undefined : send }}><ReplyChoicesMessage.Provider value="a1">
      <Markdown text={opts.text ?? REPLY} runnable />
    </ReplyChoicesMessage.Provider></ReplyChoicesChat.Provider></ChatCodeRun.Provider></div>,
  ));
  await settle();
}
const paneDrop = vi.fn();
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel)!;
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const drop = async (el: Element, file: File) => {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(e, { dataTransfer: { types: ['Files'], files: [file] } });
  await act(async () => { el.dispatchEvent(e); await file.arrayBuffer(); });
  await settle();
};
const keyFile = () => {
  const f = new File([KEY], 'AuthKey_7K2Q9XM4RT.p8');
  // jsdom's File has no arrayBuffer.
  f.arrayBuffer = async () => new TextEncoder().encode(KEY).buffer as ArrayBuffer;
  return f;
};
const fill = async () => { await drop(q('[data-secure-run="open"]'), keyFile()); type(q('input[type=password]'), 'tok-1234'); };
const click = async (sel: string) => { await act(async () => { q(sel).click(); }); await settle(); };

describe('a reply\'s secure-run block', () => {
  it('asks for each field, shows the whole command and waits for every value', async () => {
    await mount();
    expect(api.secureRunCard).toHaveBeenCalledWith('s1', 'a1', BODY);
    const command = q('[data-secure-run-command]').textContent;
    expect(command).toContain('fly secrets import');
    expect(command).toContain('K=KEY I=ID');
    expect(command).toContain('environment variable:\nTOKEN');
    expect(q('a').getAttribute('href')).toBe('https://developer.apple.com/x');
    expect(q<HTMLButtonElement>('[data-secure-run-go]').disabled).toBe(true);
    await fill();
    expect(q<HTMLButtonElement>('[data-secure-run-go]').disabled).toBe(false);
  });

  it('takes a dropped file itself, fills the ID from its name and never shows it', async () => {
    await mount();
    await fill();
    expect(paneDrop).not.toHaveBeenCalled();
    expect(q<HTMLInputElement>('[data-secure-run-text="ID"]').value).toBe('7K2Q9XM4RT');
    expect(host.textContent).toContain('3 lines, hidden');
    expect(host.innerHTML).not.toContain('PRIVATE KEY');
  });

  it('runs, forgets the values, and tells the agent one line when it worked', async () => {
    await mount();
    await fill();
    await click('[data-secure-run-go]');
    expect(api.secureRun).toHaveBeenCalledWith('s1', 'a1', BODY, {
      KEY: { base64: btoa(KEY), fileName: 'AuthKey_7K2Q9XM4RT.p8', path: '/Users/me/Downloads/AuthKey_7K2Q9XM4RT.p8' }, ID: { text: '7K2Q9XM4RT' }, TOKEN: { text: 'tok-1234' },
    }, []);
    expect(readDraft(cardKey('s1', 'a1', BODY))).toEqual({ ID: { text: '7K2Q9XM4RT' } });
    expect(q('[data-secure-run="running"]')).not.toBeNull();
    expect(send).not.toHaveBeenCalled();
    state = { status: 'worked', exitCode: 0, output: 'set 3 secrets', startedAt: 1, endedAt: 2001 };
    await act(async () => { vi.advanceTimersByTime(500); });
    await settle();
    expect(q('[data-secure-run="worked"]').textContent).toContain('The values were forgotten');
    expect(send.mock.calls).toEqual([['Ran: Set up push. It worked.']]);
    expect(host.textContent).not.toContain('set 3 secrets');
    await click('[data-secure-run-output-toggle]');
    expect(q('[data-secure-run-output]').textContent).toBe('set 3 secrets');
  });

  it('says nothing when another window already told the agent', async () => {
    api.secureRunEnd.mockResolvedValueOnce(false);
    view = { card: CARD as never, run: { status: 'worked' } };
    await mount();
    expect(api.secureRunEnd).toHaveBeenCalledWith('s1', 'a1', BODY, 'tell');
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the values after a failure, and shares the output only when asked', async () => {
    view = { card: CARD as never, run: { status: 'failed', exitCode: 1, output: 'no such app', kept: { KEY: { fileName: 'AuthKey_1.p8', bytes: 9 }, ID: { bytes: 1 }, TOKEN: { bytes: 8 } } } };
    await mount();
    expect(send).not.toHaveBeenCalled();
    expect(host.textContent).toContain('no such app');
    expect(q<HTMLButtonElement>('[data-secure-run-go]').disabled).toBe(false);
    await click('[data-secure-run-share]');
    expect(share).toHaveBeenCalledWith('Ran: Set up push. It failed with exit code 1.\n\n```text\nno such app\n```');
    type(q('[data-secure-run-text="ID"]'), 'fixed');
    await click('[data-secure-run-go]');
    expect(api.secureRun).toHaveBeenCalledWith('s1', 'a1', BODY, { ID: { text: 'fixed' } }, []);
  });

  it('Skip tells the agent, and after a failure says it failed', async () => {
    await mount();
    await click('[data-secure-run-skip]');
    expect(send).toHaveBeenLastCalledWith('Skipped: Set up push.');
    act(() => root!.unmount());
    view = { card: CARD as never, run: { status: 'failed', exitCode: 3 } };
    await mount();
    await click('[data-secure-run-skip]');
    expect(send).toHaveBeenLastCalledWith('Ran: Set up push. It failed with exit code 3.');
  });

  it('shows why the engine refuses a block, with no fields and no Run', async () => {
    view = { refused: 'bash can run anything.' };
    await mount();
    expect(q('[data-secure-run="refused"]').textContent).toBe('bash can run anything.');
    expect(q('[data-code-block]').textContent).toContain('fly secrets import');
    expect(host.querySelector('[data-secure-run-go]')).toBeNull();
  });

  it('offers to tell the agent why only when nothing else has told it', async () => {
    view = { refused: 'KEY is part of the command itself.', fix: "The secure run card can't run: KEY is part of the command itself." };
    await mount();
    expect(host.querySelector('[data-secure-run-fix]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    await settle();
    await click('[data-secure-run-fix]');
    expect(send.mock.calls).toEqual([["The secure run card can't run: KEY is part of the command itself."]]);
    expect(host.querySelector('[data-secure-run-fix]')).toBeNull();
    expect(q('[data-secure-run="refused"]').textContent).toBe('KEY is part of the command itself.');
  });

  it('moves a key file to the Trash when asked, after a run that worked', async () => {
    const file = { field: 'KEY', fileName: 'AuthKey_7K2Q9XM4RT.p8', trashed: false };
    view = { card: CARD as never, run: { status: 'worked', startedAt: 1, endedAt: 2, files: [file] } };
    await mount();
    expect(q('[data-secure-run-trash="offer"]').textContent).toContain('AuthKey_7K2Q9XM4RT.p8');
    state = { status: 'worked', files: [{ ...file, error: 'It has changed since the run, so it was left where it is.' }] };
    await click('[data-secure-run-trash] button');
    expect(api.secureRunTrash).toHaveBeenCalledWith('s1', 'a1', BODY, 'KEY');
    expect(q('[data-secure-run-trash]').textContent).toContain('It has changed since the run');
    state = { status: 'worked', files: [{ ...file, trashed: true }] };
    await click('[data-secure-run-trash] button');
    expect(q('[data-secure-run-trash="done"]').textContent).toBe('AuthKey_7K2Q9XM4RT.p8 is in the Trash.');
  });

  it('stays code where nothing can run', async () => {
    for (const opts of [{ target: null }, { send: null }, { text: REPLY.slice(0, -3) }] as const) {
      await mount(opts);
      expect(host.querySelector('[data-secure-run]')).toBeNull();
      expect(q('[data-code-block]')).not.toBeNull();
      act(() => root!.unmount());
      host.remove();
    }
    await mount({ sessionId: '@other:s1' });
    expect(q('[data-secure-run="away"]')).not.toBeNull();
    expect(api.secureRunCard).not.toHaveBeenCalled();
  });

  it('waits for a key from Hypergate, asks for it there and turns on when it is allowed', async () => {
    const card = { ...CARD, fields: [], env: [], uses: ['fly'], input: undefined } as never;
    view = { card, run: { status: 'open' }, keys: [{ use: 'fly', name: 'Fly token', state: 'ask' }], canSave: [] };
    await mount();
    expect(q('[data-secure-run-key="ask"]').textContent).toContain('Needs Fly token from Hypergate');
    expect(q<HTMLButtonElement>('[data-secure-run-go]').disabled).toBe(true);
    await click('[data-secure-run-key] button');
    expect(api.secureRunKey).toHaveBeenCalledWith('s1', 'a1', BODY, 'fly');
    expect(openHypergatePane).toHaveBeenCalledWith('#credentials/fly-token/request');
    view = { card, run: { status: 'open' }, keys: [{ use: 'fly', name: 'Fly token', state: 'ready' }], canSave: [] };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    await settle();
    expect(q('[data-secure-run-key="ready"]').querySelector('button')).toBeNull();
    await click('[data-secure-run-go]');
    expect(api.secureRun).toHaveBeenCalledWith('s1', 'a1', BODY, {}, []);
  });

  it('saves a secret to Hypergate only when ticked, and says what came of it', async () => {
    view = { card: CARD as never, run: { status: 'open' }, keys: [], canSave: ['TOKEN'] };
    await mount();
    await fill();
    expect(host.querySelectorAll('[data-secure-run-save]').length).toBe(1);
    expect(q<HTMLInputElement>('[data-secure-run-save="TOKEN"]').checked).toBe(false);
    await click('[data-secure-run-save="TOKEN"]');
    state = { status: 'worked', startedAt: 1, endedAt: 2, saving: true };
    await click('[data-secure-run-go]');
    expect((api.secureRun.mock.calls as unknown[][])[0]![4]).toEqual(['TOKEN']);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await settle();
    expect(host.textContent).toContain('Saving to Hypergate');
    state = { ...state, saving: false, saved: [{ label: 'Token', error: 'You declined.' }] };
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await settle();
    expect(q('[data-secure-run-saved]').textContent).toBe('Token was not saved to Hypergate. You declined.');
  });
});
