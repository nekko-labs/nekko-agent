// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Session } from '@nekko-agent/shared';
import { SavedPromptPills } from './SavedPromptPills.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => ({ pushToast: vi.fn() }));
vi.mock('../store.js', () => ({ useStore: Object.assign((select: (s: typeof store) => unknown) => select(store), { getState: () => store }) }));

const prompts = [
  { id: 'p1', name: 'Be brief', body: 'Answer in two sentences.' },
  { id: 'p2', name: 'Cite', body: 'Link every claim.' },
  { id: 'p3', name: 'Formal', body: 'Write formally.' },
  { id: 'p4', name: 'Plain', body: 'Plain words.' },
];
let host: HTMLDivElement;
let root: Root;
const setSessionOptions = vi.fn(async (_id: string, patch: Partial<Session>) => ({ id: 'chat', ...patch }) as Session);
const mount = (ids: string[], onSaved = vi.fn()) => { act(() => root.render(<SavedPromptPills sessionId="chat" ids={ids} prompts={prompts} onSaved={onSaved} />)); return onSaved; };

beforeEach(() => {
  Object.assign(window, { nekko: { setSessionOptions } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.clearAllMocks(); });

describe('saved prompt pills above the composer', () => {
  it('render nothing when the chat picked none', () => {
    mount([]);
    expect(document.querySelector('[data-composer-prompts]')).toBeNull();
  });

  it('show a pill per prompt, by name, and a +N counter past three', () => {
    mount(['p1', 'p2']);
    expect([...document.querySelectorAll('[data-pill]')].map((p) => p.textContent?.trim())).toEqual(['Be brief', 'Cite']);
    expect(document.querySelector('[data-pill-overflow]')).toBeNull();
    mount(['p1', 'p2', 'p3', 'p4']);
    expect(document.querySelector('[data-pill-overflow]')!.textContent).toBe('+1');
  });

  it('name a prompt that was deleted, so it can still be taken off', () => {
    mount(['gone']);
    expect(document.querySelector('[data-pill="gone"]')!.textContent).toContain('Removed prompt');
  });

  it('save the shorter list on the chat when a pill\'s X is pressed, and hand back the saved chat', async () => {
    const onSaved = mount(['p1', 'p2', 'p3']);
    await act(async () => { document.querySelector<HTMLElement>('[data-pill="p2"] button')!.click(); });
    expect(setSessionOptions).toHaveBeenCalledExactlyOnceWith('chat', { savedPromptIds: ['p1', 'p3'] });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ savedPromptIds: ['p1', 'p3'] }));
  });

  it('can empty the list, and tells the user when saving fails', async () => {
    mount(['p1']);
    await act(async () => { document.querySelector<HTMLElement>('[data-pill="p1"] button')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: [] });
    setSessionOptions.mockRejectedValueOnce(new Error('daemon down'));
    mount(['p1']);
    await act(async () => { document.querySelector<HTMLElement>('[data-pill="p1"] button')!.click(); });
    expect(store.pushToast).toHaveBeenCalledWith('error', expect.stringContaining('daemon down'));
  });
});
