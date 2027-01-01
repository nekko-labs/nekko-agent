// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { liveStore } from '../tests/liveStore.js';

vi.mock('../chrome.js', () => ({ hasAppChrome: false, windowChrome: null }));
vi.mock('../store.js', (original) => liveStore(original as never));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let Page: typeof import('../components/look/NotificationsPage.js').NotificationsPage;
beforeEach(async () => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  // jsdom draws no SVG animation.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  (window as unknown as { nekko: unknown }).nekko = {};
  ({ NotificationsPage: Page } = await import('../components/look/NotificationsPage.js'));
}, 60_000);

const show = async (settings: Partial<AppSettings>, update = vi.fn()) => {
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => { createRoot(host).render(<Page settings={settings as AppSettings} update={update} onPhone={() => {}} />); });
  const level = () => [...host.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Desktop notifications"] [role="radio"]')];
  const shown = () => [...host.querySelectorAll('.notice[data-on="true"] b')].map((b) => b.textContent);
  return { host, level, shown, update };
};

describe('Settings > Notifications', () => {
  it.each([
    [{}, 'Everything', ['Approval needed', 'Nekko Agent has a question', 'Reply finished']],
    [{ notifyWhenNeeded: true }, 'When I’m needed', ['Approval needed', 'Nekko Agent has a question']],
    [{ desktopNotifications: false, notifyWhenNeeded: true }, 'Off', []],
  ] as const)('shows what %j lets through', async (settings, picked, titles) => {
    const { host, level, shown } = await show(settings);
    expect(level().find((r) => r.getAttribute('aria-checked') === 'true')?.textContent).toBe(picked);
    expect(shown()).toEqual(titles);
    expect(host.querySelector('[aria-label="Billing notifications"]') !== null).toBe(picked !== 'Off');
  });

  it('saves each level', async () => {
    const { level, update } = await show({});
    for (const [i, patch] of [[1, { desktopNotifications: true, notifyWhenNeeded: true }], [2, { desktopNotifications: false }], [0, { desktopNotifications: true, notifyWhenNeeded: false }]] as const) {
      await act(async () => level()[i].click());
      expect(update).toHaveBeenLastCalledWith(patch);
    }
  });

  it('counts paired phones again each time it is shown', async () => {
    let devices = [{ revoked: false }];
    (window as unknown as { nekko: unknown }).nekko = { getRemoteStatus: async () => ({ devices }) };
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const at = (active: boolean) => act(async () => { root.render(<Page settings={{} as AppSettings} update={vi.fn()} active={active} onPhone={() => {}} />); });
    await at(true);
    expect(host.textContent).toContain('1 phone');
    await at(false);
    devices = [{ revoked: false }, { revoked: false }];
    await at(true);
    expect(host.textContent).toContain('2 phones');
  });
});
