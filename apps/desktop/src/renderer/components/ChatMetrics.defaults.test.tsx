// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { EffortSlider } from './ChatMetrics.js';
const store = vi.hoisted(() => ({ settings: { effort: 'normal' }, refreshSettings: vi.fn(async () => {}), pushToast: vi.fn() }));
const popover = vi.hoisted(() => ({ open: false }));
vi.mock('./ModeViews.js', () => ({ EffortDial: () => null, usePopover: () => ({ open: popover.open, setOpen: vi.fn(), anchor: { current: null }, pop: { current: null }, style: {} }) }));
vi.mock('../store.js', () => ({ useStore: Object.assign((select: (s: typeof store) => unknown) => select(store), { getState: () => store, setState: vi.fn() }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  popover.open = false;
  store.settings = { effort: 'normal' };
  vi.clearAllMocks();
  delete (window as { nekko?: unknown }).nekko;
});
const mount = (el: React.ReactElement) => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
};
/** Moves a range the way a drag does: the browser sets its value and fires input. */
const slide = (range: HTMLInputElement, value: number) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, String(value));
  range.dispatchEvent(new Event('input', { bubbles: true }));
});
const stub = (nekko: Record<string, unknown>) => { (window as { nekko?: unknown }).nekko = nekko; };
const metadata = { levels: [{ effort: 'low' }, { effort: 'high', description: 'More thinking' }], default: 'low' };

it('saves effort globally and refreshes it for other and future windows', async () => {
  const updateSettings = vi.fn(async () => ({}));
  stub({ updateSettings });
  const host = mount(<EffortSlider modelId="llama3" metadata={metadata} />);
  act(() => host.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  await vi.waitFor(() => expect(store.refreshSettings).toHaveBeenCalledOnce());
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ effort: 'high' });
});

it('uses a range with provider stops and persists a future level on the chat and globally', async () => {
  popover.open = true;
  const session = { id: 'chat', effort: 'low' as const };
  const setSessionOptions = vi.fn(async () => ({ ...session, effort: 'future-level' }));
  const updateSettings = vi.fn(async () => ({}));
  const onSessionChange = vi.fn();
  stub({ setSessionOptions, updateSettings });
  mount(<EffortSlider modelId="new-model" session={session} onSessionChange={onSessionChange} metadata={{ levels: [{ effort: 'low' }, { effort: 'future-level' as never }], default: 'low' }} />);
  const range = document.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect([range.min, range.max, range.step, range.value]).toEqual(['0', '1', '1', '0']);
  expect(document.querySelector('[role="radio"]')).toBeNull();
  slide(range, 1);
  await vi.waitFor(() => expect(store.refreshSettings).toHaveBeenCalledOnce());
  expect(setSessionOptions).toHaveBeenCalledExactlyOnceWith('chat', { effort: 'future-level' });
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ effort: 'future-level' });
  expect(onSessionChange).toHaveBeenCalledExactlyOnceWith({ ...session, effort: 'future-level' });
});

it('moves with a drag at once and writes only the newest level, not every step', async () => {
  popover.open = true;
  let release!: () => void;
  const first = new Promise<void>((r) => { release = r; });
  const setSessionOptions = vi.fn(async (_id: string, patch: { effort: string }) => {
    if (setSessionOptions.mock.calls.length === 1) await first;
    return { id: 'chat', effort: patch.effort };
  });
  const updateSettings = vi.fn(async () => ({}));
  stub({ setSessionOptions, updateSettings });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map((effort) => ({ effort })) as never;
  mount(<EffortSlider modelId="m" session={{ id: 'chat', effort: 'low' }} metadata={{ levels, default: 'low' } as never} />);
  const range = () => document.querySelector<HTMLInputElement>('input[type="range"]')!;
  // The first write is still in flight: the slider follows the pointer anyway.
  slide(range(), 1);
  slide(range(), 2);
  slide(range(), 3);
  slide(range(), 4);
  expect(range().value).toBe('4');
  expect(setSessionOptions).toHaveBeenCalledTimes(1);
  await act(async () => { release(); await first; });
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledOnce());
  // The steps in between were never written: the first pick, then the newest.
  expect(setSessionOptions.mock.calls.map(([, p]) => p.effort)).toEqual(['medium', 'max']);
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ effort: 'max' });
});

it('leaves legacy saved effort untouched when choices are unavailable', () => {
  const updateSettings = vi.fn();
  stub({ updateSettings });
  const host = mount(<EffortSlider modelId="gpt-5" />);
  const button = host.querySelector('button')!;
  expect(button.disabled).toBe(true);
  act(() => button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(updateSettings).not.toHaveBeenCalled();
});
