// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('../store.js', () => ({ useStore: Object.assign(() => ({}), { getState: () => ({}) }) }));

import { SettingsPageId, SettingsPanel } from './SettingsPanel.js';
import { openSettingsPanel, useSettingsPanels } from './settingsPanels.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
