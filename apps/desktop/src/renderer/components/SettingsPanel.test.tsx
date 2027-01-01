// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('../store.js', () => ({ useStore: Object.assign(() => ({}), { getState: () => ({}) }) }));

import { SettingsHub, SettingsHubHome, SettingsPageId, SettingsPanel } from './SettingsPanel.js';
import { openSettingsPanel, useSettingsPanels } from './settingsPanels.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = () => {}; // jsdom has none

it('has one panel of a page open at a time, and keeps what you typed in the one that closes', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const Icon = () => <svg />;
  const page = (id: string, panels: string[]) => (
    <SettingsPageId.Provider value={id}>
      {panels.map((p, i) => <SettingsPanel key={p} id={p} title={p} Icon={Icon} openByDefault={i === 0}><input /></SettingsPanel>)}
    </SettingsPageId.Provider>
  );
  await act(async () => { createRoot(host).render(<>{page('account', ['cloud', 'storage', 'data'])}{page('git', ['checkouts', 'worktrees'])}</>); });
  const button = (id: string) => host.querySelector<HTMLButtonElement>(`#settings-${id} > h3 > button`)!;
  const open = () => [...host.querySelectorAll('button[aria-expanded="true"]')].map((b) => b.textContent);
  expect(open()).toEqual(['cloud', 'checkouts']);

  host.querySelector<HTMLInputElement>('#settings-cloud input')!.value = 'half typed';
  await act(async () => button('storage').click());
  expect(open()).toEqual(['storage', 'checkouts']);
  // A link opens a panel the same way.
  await act(async () => openSettingsPanel('data'));
  expect(open()).toEqual(['data', 'checkouts']);
  // Pressing the open one closes it, and nothing opens in its place.
  await act(async () => button('data').click());
  expect(open()).toEqual(['checkouts']);
  await act(async () => button('cloud').click());
  expect(host.querySelector<HTMLInputElement>('#settings-cloud input')!.value).toBe('half typed');
  useSettingsPanels.setState({}, true);
});

it('on a hub page lists its panels, opens one in its place, and comes back to the row you pressed', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const Icon = () => <svg />;
  await act(async () => { createRoot(host).render(
    <div id="settings-customize"><SettingsPageId.Provider value="customize"><SettingsHub name="Look and layout">
      <SettingsHubHome><p data-home>home</p></SettingsHubHome>
      <SettingsPanel id="fonts" title="Fonts" line="Geist" Icon={Icon}><input /></SettingsPanel>
      <SettingsPanel id="motion" title="Motion" Icon={Icon} row={false}><i /></SettingsPanel>
    </SettingsHub></SettingsPageId.Provider></div>,
  ); });
  const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const gone = (s: string) => !!q(s).closest('[hidden]');
  expect(gone('[data-home]')).toBe(false);
  expect(gone('#settings-fonts input')).toBe(true);
  expect(gone('#settings-motion')).toBe(true); // a tile opens it, so it has no row
  q<HTMLInputElement>('#settings-fonts input').value = 'half typed';
  await act(async () => q('[data-settings-open="fonts"]').click());
  expect(gone('[data-home]')).toBe(true);
  expect(gone('#settings-fonts input')).toBe(false);
  await act(async () => q('[data-settings-back]').click());
  expect(gone('[data-home]')).toBe(false);
  expect(q<HTMLInputElement>('#settings-fonts input').value).toBe('half typed');
  // jsdom has no boxes, so the focus return is checked in the app; the row is back.
  expect(gone('[data-settings-open="fonts"]')).toBe(false);
  useSettingsPanels.setState({}, true);
});

it('on a hub page shows the overview when the open page goes away', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const view = (signedIn: boolean) => (
    <SettingsPageId.Provider value="account"><SettingsHub name="Account" unavailable={signedIn ? undefined : ['data']}>
      <SettingsHubHome><p data-home>home</p></SettingsHubHome>
      {signedIn && <SettingsPanel id="data" title="Privacy and data" Icon={() => <svg />}><i /></SettingsPanel>}
      <SettingsPanel id="support" title="Help" Icon={() => <svg />}><i /></SettingsPanel>
    </SettingsHub></SettingsPageId.Provider>
  );
  await act(async () => { root.render(view(true)); });
  await act(async () => openSettingsPanel('data'));
  expect(host.querySelector('[data-home]')!.closest('[hidden]')).not.toBeNull();
  await act(async () => { root.render(view(false)); });
  expect(host.querySelector('[data-home]')!.closest('[hidden]')).toBeNull();
  expect(host.querySelector('#settings-support')!.hasAttribute('hidden')).toBe(false);
  useSettingsPanels.setState({}, true);
});
