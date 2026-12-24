// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GitInspection, InstalledPlugin, PluginInspection } from '@nekko-agent/shared';

vi.mock('../mods/PluginSlot.js', () => ({ PluginSlot: () => null }));
vi.mock('../store.js', () => ({ useStore: Object.assign(() => undefined, { getState: () => ({ pushToast: () => {}, loadPluginThemes: async () => {}, loadPluginSurfaces: async () => {}, refreshSkills: async () => {} }) }) }));
vi.mock('./StyleExport.js', () => ({ applyExportedTheme: async () => false }));
vi.mock('./PluginToolAccess.js', () => ({ canRunTools: () => false, PluginToolFolders: () => null }));

import { PluginsSettings } from './PluginsSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const commit = 'abcdef1234567890abcdef1234567890abcdef12';
const inspection = (over: Partial<PluginInspection> = {}): PluginInspection => ({
  manifest: { format: 2, kind: 'plugin', id: 'com.example.bar', name: 'Bar', version: '1.0.0', level: 'mod', author: { name: 'Ex' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} } as unknown as PluginInspection['manifest'],
  consent: { adds: ['A panel: Bar'], asks: ['See your chats'], runs: [] },
  levelReasons: [], signature: { verified: false }, connectors: [], showsLevel: true, contentHash: 'c', fingerprint: 'fp', accessGrows: [], needsApproval: true, ...over,
});
const gitInspection = (): GitInspection => ({ ...inspection(), source: { kind: 'git', url: 'https://github.com/davide/bar', ref: 'main', commit } });
const installed = (over: Partial<InstalledPlugin> = {}): InstalledPlugin => ({ id: 'com.example.bar', name: 'Bar', level: 'mod', version: '1.0.0', enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'fp', installedAt: 0, ...over });

let host: HTMLDivElement;
let root: Root;
const bridge = (over: Record<string, unknown> = {}) => {
  const api = {
    listPlugins: vi.fn(async () => [] as InstalledPlugin[]),
    inspectPlugin: vi.fn(async () => inspection()),
    installPlugin: vi.fn(async () => ({ status: 'installed', plugin: installed() })),
    pickFolder: vi.fn(async () => '/Users/me/bar'),
    inspectGitPlugin: vi.fn(async () => gitInspection()),
    installGitPlugin: vi.fn(async () => ({ status: 'installed', plugin: installed({ source: { kind: 'git', url: 'https://github.com/davide/bar', ref: 'main', commit } }) })),
    ...over,
  };
  (window as unknown as { nekko: unknown }).nekko = api;
  return api;
};
const mount = async () => { await act(async () => { root.render(<PluginsSettings />); }); };
const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
const type = async (el: HTMLElement | null, value: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const key = async (k: string) => { await act(async () => { $('[data-add-plugin-menu]')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };
const openMenu = async () => { await click($('[data-add-plugin]')); };
const kinds = () => [...document.querySelectorAll('[role="menuitem"]')].map((e) => e.getAttribute('data-add-kind'));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

describe('Settings › Plugins › Add plugin (#4828)', () => {
  it('replaces Install from file with one Add plugin button that opens a menu of three ways', async () => {
    bridge();
    await mount();
    expect(document.body.textContent).not.toContain('Install from file');
    expect($('[data-add-plugin-menu]')).toBeNull();
    expect($('[data-add-plugin]')!.getAttribute('aria-haspopup')).toBe('menu');
    await openMenu();
    expect($('[data-add-plugin]')!.getAttribute('aria-expanded')).toBe('true');
    expect(kinds()).toEqual(['folder', 'git', 'file']);
    // The first item has the focus, the arrows move it, Escape closes the menu and returns to the button.
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    await key('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    await key('ArrowUp');
    await key('ArrowUp');
    expect(document.activeElement).toBe(items[2]);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect($('[data-add-plugin-menu]')).toBeNull();
    expect(document.activeElement).toBe($('[data-add-plugin]'));
  });

  it('hides a way in whose bridge function is missing', async () => {
    bridge({ pickFolder: undefined, inspectGitPlugin: undefined });
    await mount();
    await openMenu();
    expect(kinds()).toEqual(['file']);
  });

  it('from a folder: the picker, then the folder goes to the engine as a path and the consent sheet follows', async () => {
    const api = bridge();
    await mount();
    await openMenu();
    await click($('[data-add-kind="folder"]'));
    expect(api.pickFolder).toHaveBeenCalled();
    expect(api.inspectPlugin).toHaveBeenCalledWith({ path: '/Users/me/bar' });
    expect($('[data-plugin-consent]')).not.toBeNull();
    await click($('[data-plugin-install]'));
    expect(api.installPlugin).toHaveBeenCalledWith({ path: '/Users/me/bar' }, 'fp');
  });

  it('a cancelled folder picker does nothing', async () => {
    const api = bridge({ pickFolder: vi.fn(async () => null) });
    await mount();
    await openMenu();
    await click($('[data-add-kind="folder"]'));
    expect(api.inspectPlugin).not.toHaveBeenCalled();
    expect($('[data-plugin-consent]')).toBeNull();
  });

  it('from a Git URL: the sheet, the inspection, the consent sheet naming the source, then the install', async () => {
    const api = bridge();
    await mount();
    await openMenu();
    await click($('[data-add-kind="git"]'));
    expect($('[data-plugin-git]')!.textContent).toContain("Not from Nekko's catalog. Add it only if you know who made it.");
    expect(($('[data-plugin-git-continue]') as HTMLButtonElement).disabled).toBe(true);
    await type($('[data-plugin-git-url]'), ' https://github.com/davide/bar ');
    await type($('[data-plugin-git-ref]'), 'main');
    await click($('[data-plugin-git-continue]'));
    expect(api.inspectGitPlugin).toHaveBeenCalledWith('https://github.com/davide/bar', 'main');
    expect($('[data-plugin-git]')).toBeNull();
    expect($('[data-from-git]')!.textContent).toContain('github.com/davide/bar @ main · abcdef1');
    await click($('[data-plugin-install]'));
    expect(api.installGitPlugin).toHaveBeenCalledWith('https://github.com/davide/bar', 'main', 'fp');
  });

  it('an engine error stays in the Git sheet in plain words, and the fields keep what was typed', async () => {
    bridge({ inspectGitPlugin: vi.fn(async () => { throw new Error("Error invoking remote method 'plugins:inspectGit': Error: that repository has no nekko.json"); }) });
    await mount();
    await openMenu();
    await click($('[data-add-kind="git"]'));
    await type($('[data-plugin-git-url]'), 'github.com/davide/bar');
    await click($('[data-plugin-git-continue]'));
    expect($('[data-plugin-git-error]')!.textContent).toBe('that repository has no nekko.json');
    expect(($('[data-plugin-git-url]') as HTMLInputElement).value).toBe('github.com/davide/bar');
  });

  it('Cancel closes the Git sheet without asking the engine', async () => {
    const api = bridge();
    await mount();
    await openMenu();
    await click($('[data-add-kind="git"]'));
    await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
    expect($('[data-plugin-git]')).toBeNull();
    expect(api.inspectGitPlugin).not.toHaveBeenCalled();
  });

  it('an installed Git plugin shows its address, ref and short commit in the list', async () => {
    bridge({ listPlugins: vi.fn(async () => [installed({ source: { kind: 'git', url: 'https://github.com/davide/bar', ref: 'main', commit } })]) });
    await mount();
    await click([...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Installed')));
    expect($('[data-plugin-source]')!.textContent).toBe('github.com/davide/bar @ main · abcdef1');
  });
});
