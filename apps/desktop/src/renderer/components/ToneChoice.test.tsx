// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { withTone } from '../experienceTone.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MINE = 'Use tabs.';
let onDisk = withTone(MINE, 'Friendly');
let useStore: typeof import('../store.js').useStore;
let ToneChoice: typeof import('./ToneChoice.js').ToneChoice;
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  (window as unknown as { nekko: object }).nekko = { getSettings: vi.fn(async () => ({ systemInstructions: onDisk })) };
  ({ useStore } = await import('../store.js'));
  ({ ToneChoice } = await import('./ToneChoice.js'));
});
afterEach(() => { act(() => root?.unmount()); host?.remove(); });

const picked = () => host.querySelector('[aria-checked="true"]')?.getAttribute('data-tone');

it('shows the tone a phone picked, on opening and on coming back to the window', async () => {
  useStore.setState({ settings: { theme: 'dark', systemInstructions: MINE } as never });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<ToneChoice />));
  expect(picked()).toBe('Friendly');
  onDisk = withTone(MINE, 'Concise');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(picked()).toBe('Concise');
  // Only the instructions are taken: the rest of the settings stay as they were.
  expect(useStore.getState().settings).toEqual({ theme: 'dark', systemInstructions: onDisk });
});
