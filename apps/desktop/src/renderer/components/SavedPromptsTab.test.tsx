// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SavedPromptsTab } from './SavedPromptsTab.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => ({ settings: {} as Record<string, any>, pushToast: vi.fn() }));
vi.mock('../store.js', () => ({ useStore: Object.assign((select: (s: typeof store) => unknown) => select(store), { getState: () => store, setState: (p: Partial<typeof store>) => Object.assign(store, p) }) }));

let host: HTMLDivElement;
let root: Root;
const updateSettings = vi.fn(async (patch: Record<string, unknown>) => ({ ...store.settings, ...patch }));
const q = (sel: string) => document.querySelector<HTMLElement>(sel);

beforeEach(() => {
  store.settings = { prompts: [{ id: 'p1', name: 'Be brief', body: 'Two sentences.' }] };
  Object.assign(window, { nekko: { updateSettings } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<SavedPromptsTab />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe('Saved prompts tab', () => {
  it('lists the saved prompts', () => {
    expect(q('[data-saved-prompt="p1"]')!.textContent).toContain('Be brief');
  });

  it('deletes one, writing against the list it read', async () => {
    await act(async () => { q('[data-saved-prompt="p1"] button[aria-label="Delete Be brief"]')!.click(); });
    expect(updateSettings).toHaveBeenCalledWith({ prompts: [] }, [{ id: 'p1', name: 'Be brief', body: 'Two sentences.' }]);
  });

  it('refuses a second prompt with the same name', async () => {
    act(() => { q('[data-saved-prompt-new]')!.click(); });
    const set = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => act(() => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    set(q('input[aria-label="Prompt name"]') as HTMLInputElement, 'BE BRIEF');
    set(q('textarea[aria-label="Prompt text"]') as HTMLTextAreaElement, 'x');
    await act(async () => { q('[data-saved-prompt-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(updateSettings).not.toHaveBeenCalled();
    expect(q('[role="alert"]')!.textContent).toContain('already exists');
  });
});
