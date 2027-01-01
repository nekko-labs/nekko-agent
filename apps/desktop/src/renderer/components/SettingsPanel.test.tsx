// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('../store.js', () => ({ useStore: Object.assign(() => ({}), { getState: () => ({}) }) }));

import { SettingsHub, SettingsHubHome, SettingsPageId, SettingsPanel, SettingsSubPage } from './SettingsPanel.js';
import { goToSettingsPanel, openSettingsPanel, useSettingsPanels } from './settingsPanels.js';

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

/** jsdom has no boxes: anything not under a hidden element counts as on screen. */
const withBoxes = () => vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) { return (this.closest('[hidden]') ? [] : [{}]) as never; });

it('comes back to the button that opened a page, when that was not its row', async () => {
  const boxes = withBoxes();
  const host = document.body.appendChild(document.createElement('div'));
  await act(async () => { createRoot(host).render(
    <div id="settings-account"><SettingsPageId.Provider value="account"><SettingsHub name="Account">
      <SettingsHubHome><button data-edit onClick={() => goToSettingsPanel('profile')}>Edit</button></SettingsHubHome>
      <SettingsPanel id="profile" title="Your profile" Icon={() => <svg />}><input /></SettingsPanel>
    </SettingsHub></SettingsPageId.Provider></div>,
  ); });
  const q = (s: string) => host.querySelector<HTMLElement>(s)!;
  const frames: FrameRequestCallback[] = [];
  const held = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((f) => frames.push(f));
  await act(async () => { q('[data-edit]').focus(); q('[data-edit]').click(); });
  await act(async () => q('[data-settings-back]').click());
  // Opening the page focuses it a frame later, and here Back came first.
  await act(async () => { frames.splice(0).forEach((f) => f(0)); });
  expect(document.activeElement).toBe(q('[data-edit]'));
  // Back before the page's own frame ran: that frame must not take the focus.
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
  expect(document.activeElement).toBe(q('[data-edit]'));
  // From the row, back to the row.
  await act(async () => { q('[data-settings-open="profile"]').focus(); q('[data-settings-open="profile"]').click(); });
  await act(async () => q('[data-settings-back]').click());
  expect(document.activeElement).toBe(q('[data-settings-open="profile"]'));
  useSettingsPanels.setState({}, true);
  boxes.mockRestore();
  held.mockRestore();
});

it('a page below a nested page takes its head, and gives it and the focus back', async () => {
  const boxes = withBoxes();
  const host = document.body.appendChild(document.createElement('div'));
  const Storage = () => {
    const [sub, setSub] = React.useState(false);
    return <>{sub && <SettingsSubPage title="Idle worktrees" from="Storage" onBack={() => setSub(false)}><p data-sub /></SettingsSubPage>}<div hidden={sub}><button data-review onClick={() => setSub(true)}>Review</button></div></>;
  };
  await act(async () => { createRoot(host).render(
    <div id="settings-account"><SettingsPageId.Provider value="account"><SettingsHub name="Account"><SettingsPanel id="storage" title="Storage" Icon={() => <svg />}><Storage /></SettingsPanel></SettingsHub></SettingsPageId.Provider></div>,
  ); });
  await act(async () => openSettingsPanel('storage'));
  const q = (s: string) => host.querySelector<HTMLElement>(s)!;
  const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
  const head = () => [q('[data-settings-back]').getAttribute('aria-label'), q('.settings-group-title').textContent];
  expect(head()).toEqual(['Back to Account', 'Storage']);
  await act(async () => { q('[data-review]').focus(); q('[data-review]').click(); });
  await frame();
  expect(head()).toEqual(['Back to Storage', 'Idle worktrees']);
  expect(host.querySelectorAll('[data-settings-back]')).toHaveLength(1);
  await act(async () => q('[data-settings-back]').click());
  await frame();
  expect(head()).toEqual(['Back to Account', 'Storage']);
  expect(document.activeElement).toBe(q('[data-review]'));
  useSettingsPanels.setState({}, true);
  boxes.mockRestore();
});
