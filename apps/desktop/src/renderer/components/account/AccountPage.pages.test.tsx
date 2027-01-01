// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AppSettings, CloudStatus } from '@nekko-agent/shared';
import '../../tests/browserGlobals.js';
import { liveStore } from '../../tests/liveStore.js';

vi.mock('../../chrome.js', () => ({ hasAppChrome: false, windowChrome: null }));
vi.mock('../../store.js', (original) => liveStore(original as never));

let now: CloudStatus;
let change: (s: CloudStatus) => void;
vi.mock('../cloud/useCloudStatus.js', async () => {
  const { useState } = await import('react');
  return { useCloudStatus: () => { const [s, set] = useState(now); change = set; return [s, set]; } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const status = (signedIn: boolean) => ({
  signedIn, account: signedIn ? { email: 'alex@example.com', plan: 'pro', canSync: true } : null, oauthPending: false, keysStoredIn: '',
  sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: 1, error: null, progress: null, chats: 1, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices: [], usage: null },
}) as unknown as CloudStatus;

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  now = status(true);
});

const show = async () => {
  (window as unknown as { nekko: unknown }).nekko = new Proxy({ cloudSignOut: async () => { throw new Error('The server did not answer'); } } as Record<string, unknown>, {
    get: (t, k: string) => t[k] ?? (k.startsWith('on') ? () => () => {} : async () => { throw new Error('offline'); }),
  });
  const { AccountPage } = await import('./AccountPage.js');
  const { SettingsPageId } = await import('../SettingsPanel.js');
  const panels = await import('../settingsPanels.js');
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => { createRoot(host).render(
    <SettingsPageId.Provider value="account"><AccountPage settings={{} as AppSettings} update={() => {}} active goTo={() => {}} /></SettingsPageId.Provider>,
  ); });
  return { host, panels };
};

it('goes back to the overview when closing the account takes the open page away', async () => {
  const { host, panels } = await show();
  await act(async () => panels.openSettingsPanel('data'));
  const home = () => host.querySelector<HTMLElement>('.settings-hub-home')!;
  expect(home().hidden).toBe(true);
  await act(async () => change(status(false)));
  expect(home().hidden).toBe(false);
  // Signing in again does not land on Privacy and data.
  await act(async () => change(status(true)));
  expect(home().hidden).toBe(false);
}, 60_000);

it('says on the profile page that signing out failed', async () => {
  const { host, panels } = await show();
  await act(async () => panels.openSettingsPanel('profile'));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="account-sign-out"]')!.click());
  const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert.textContent).toContain('did not answer');
  expect(alert.closest('[hidden]')).toBeNull();
}, 60_000);
