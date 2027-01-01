// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecoveryKeyPage } from './RecoveryKeyPage.js';
import { emptyKey, enterKey, groupState, normalizeKey } from './recoveryKeyText.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Made up; no account has it.
const KEY = 'K7QMX-2RTWB-9HFNC-V4JPD-X8S1G-3MZKA-Q6YTE-5BNRW-H2CV0-7DJXF-P9GKS';
const confirm = vi.fn(async (_typed: string) => {});
const onConfirmed = vi.fn();
const onLater = vi.fn();
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn(() => ({ matches: false })) as never;
  (window as unknown as { nekko: object }).nekko = { syncConfirmRecoveryKey: confirm };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = (recoveryKey: string | null, confirmed = false) => act(async () => root.render(<RecoveryKeyPage recoveryKey={recoveryKey} confirmed={confirmed} email="you@example.com" onConfirmed={onConfirmed} onLater={onLater} />));
const q = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const press = (id: string) => act(async () => q(id).click());
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('.key-groups input')];
const type = (i: number, text: string) => act(async () => {
  const el = boxes()[i];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const states = () => boxes().map((b) => b.dataset.state);

describe('the key as people type it', () => {
  it('reads look-alikes, case and separators as the engine does', () => {
    expect(normalizeKey(' k7qmx-2rtwb olI')).toBe('K7QMX2RTWB011');
    expect(groupState('V4JP')).toBe('typing');
    expect(groupState('V4JPU')).toBe('no');
    expect(groupState('V4JPD')).toBe('full');
    expect(groupState('V4JP0', 'V4JPD')).toBe('no');
  });
  it('spreads what is pasted, and a whole key fills every group wherever it lands', () => {
    expect(enterKey(emptyKey(), 2, '9HFNC-V4J')).toMatchObject({ next: 3, groups: ['', '', '9HFNC', 'V4J', '', '', '', '', '', '', ''] });
    expect(enterKey(emptyKey(), 6, KEY).groups.join('-')).toBe(KEY);
  });
});

describe('Recovery key page', () => {
  it('never says the kit was saved, and says when it could not be made', async () => {
    const url = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
    url.createObjectURL = () => { throw new Error('no'); };
    url.revokeObjectURL = () => {};
    await show(KEY);
    const kit = async (until: () => unknown) => {
      await press('recovery-kit');
      for (let n = 0; n < 200 && !until(); n++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    };
    await kit(() => host.querySelector('[role=alert]'));
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Could not make the kit');
    expect(q('recovery-kit').textContent).not.toContain('Check that');
    await press('recovery-continue');
    expect(host.querySelector('[role=alert]')?.textContent ?? '').toBe('');
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show the key again')!.click());
    url.createObjectURL = () => 'blob:kit';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await kit(() => q('recovery-kit').textContent!.includes('Check that'));
    expect(click).toHaveBeenCalledOnce();
    expect(q('recovery-kit').textContent).toContain('Check that the file is where you want it');
    expect(host.textContent).not.toContain('kit saved');
    click.mockRestore();
  });
  it('shows a new key, checks it group by group, and only the wrong group is marked', async () => {
    await show(KEY);
    expect(q('recovery-key').textContent).toBe(KEY.replace(/-/g, ''));
    await press('recovery-continue');
    await type(0, 'k7qmx');
    expect(states()[0]).toBe('ok');
    expect(document.activeElement).toBe(boxes()[1]);
    await type(1, '2RTW8');
    expect(states().slice(0, 3)).toEqual(['ok', 'no', 'typing']);
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Group 2 does not match');
    expect(document.activeElement).toBe(boxes()[1]);
    expect(confirm).not.toHaveBeenCalled();
    // The rest of it pasted right: nothing is left to press, and the engine has the last word.
    await type(1, KEY);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Saved');
  });

  it('without the key at hand leaves the verdict to the engine, and never claims a group is right', async () => {
    confirm.mockRejectedValueOnce(new Error("That isn't the recovery key for this account."));
    await show(null);
    await type(0, KEY);
    expect(new Set(states())).toEqual(new Set(['full']));
    expect(confirm).not.toHaveBeenCalled();
    await press('recovery-confirm');
    expect(host.textContent).toContain("isn't the recovery key");
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('opens as saved once confirmed, and checks again without changing that', async () => {
    await show(null, true);
    expect(q('recovery-page').dataset.step).toBe('saved');
    await press('recovery-check');
    expect(q('recovery-page').dataset.step).toBe('check');
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Later')!.click());
    expect(q('recovery-page').dataset.step).toBe('saved');
    expect(onLater).not.toHaveBeenCalled();
  });
});
