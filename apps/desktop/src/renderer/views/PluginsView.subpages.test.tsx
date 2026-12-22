// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStore } from '../store';
import { PluginsView } from './PluginsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

// Skills live under Plugins (#5461): three sub-pages, the Mode panel's jump opens the one it names.
async function mount(skillsTab: 'library' | 'market' | 'prompts') {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as never;
  window.nekko = new Proxy(
    {
      skillTargets: async () => [],
      listSkillSources: async () => [],
      listInstalledSkills: async () => [],
      listExternalSkills: async () => [],
      skillRanking: async () => ({ ranking: null, fetchedAt: null, stale: true, reason: 'unreachable' }),
      listPlugins: async () => [],
      pluginsCatalog: async () => null,
    },
    {
      get(t: Record<string, unknown>, k: string) {
        if (k in t) return t[k];
        if (k.startsWith('on')) return () => () => {};
        return async () => null;
      },
    },
  ) as never;
  useStore.setState({
    view: 'plugins',
    skillsTab,
    installedSkills: [],
    sessions: [],
    settings: { providers: [], workspaces: [], experimental: {}, agent: {}, ui: {}, updates: {}, skillRanking: false } as never,
  } as never);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<PluginsView />);
  });
  await act(async () => {});
  return host;
}

// The page's own tab row (the skills' category tabs and the plugin list's tabs are other tablists).
const pageTabs = (host: HTMLElement) => [...host.querySelectorAll('[role="tablist"][aria-label="Plugins pages"] [role="tab"]')] as HTMLElement[];
const selected = (host: HTMLElement) => pageTabs(host).filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent);

describe('the Plugins page sub-pages', () => {
  it('lists Installed, Marketplace and Saved prompts, and opens the one the Mode panel asked for', async () => {
    const host = await mount('market');
    expect(pageTabs(host).map((t) => t.textContent)).toEqual(['Installed', 'Marketplace', 'Saved prompts']);
    expect(selected(host)).toEqual(['Marketplace']);
  });

  it('switches sub-pages by hand', async () => {
    const host = await mount('library');
    expect(selected(host)).toEqual(['Installed']);
    const prompts = pageTabs(host).find((t) => t.textContent === 'Saved prompts')!;
    await act(async () => { prompts.click(); });
    expect(selected(host)).toEqual(['Saved prompts']);
  });
});
