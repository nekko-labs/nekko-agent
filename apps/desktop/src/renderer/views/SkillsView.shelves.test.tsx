// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStore } from '../store';
import { SkillsSection } from './SkillsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

// What the daemon returns on open: a default shelf from the daily index (state
// `index`, no network), and a shelf the user added, not loaded yet (state `none`).
const listing = [
  {
    source: { repo: 'nekko-labs/vaizer', label: 'Nekko Labs', path: 'plugins/vaizer/skills' },
    state: 'index',
    stale: false,
    fetchedAt: Date.now(),
    stars: 90,
    license: 'MIT',
    skills: [
      {
        id: 'gh-nekko-labs-vaizer-brainstorm',
        name: 'brainstorm',
        description: 'Plan before code',
        repo: 'nekko-labs/vaizer',
        ref: 'main',
        path: 'skills/brainstorm',
        sourceUrl: 'https://github.com/nekko-labs/vaizer/tree/main/plugins/vaizer/skills/brainstorm',
        license: 'MIT',
      },
    ],
  },
  { source: { repo: 'me/my-skills', path: 'plugins/vaizer/skills' }, state: 'none', skills: [] },
];

async function mountMarketplace() {
  const listSkillSources = vi.fn(async () => listing);
  window.nekko = new Proxy(
    {
      skillTargets: async () => [{ id: 'nekko-agent', label: 'Nekko Agent', hint: 'Nekko Agent', available: true }],
      listSkillSources,
      listInstalledSkills: async () => [],
      listExternalSkills: async () => [],
      skillRanking: async () => ({ ranking: null, fetchedAt: null, stale: true, reason: 'unreachable' }),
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
    skillsTab: 'market',
    installedSkills: [],
    sessions: [],
    settings: { providers: [], workspaces: [], experimental: {}, agent: {}, ui: {}, updates: {}, skillRanking: false } as never,
  } as never);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<SkillsSection />);
  });
  await act(async () => {});
  return { host, listSkillSources };
}

describe('the Marketplace shelves', () => {
  it('shows a default shelf from the index with no Load button, and asks once on open', async () => {
    const { host, listSkillSources } = await mountMarketplace();
    expect(listSkillSources).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('brainstorm');
    expect(host.textContent).toContain('Plan before code');
  });

  it('keeps Load for a shelf the user added, and offers it only there', async () => {
    const { host } = await mountMarketplace();
    const loads = [...host.querySelectorAll('button')].filter((b) => b.textContent?.includes('⤓ Load'));
    expect(loads.map((b) => b.textContent)).toEqual(['⤓ Load']);
    expect(host.textContent).toContain('me/my-skills');
  });
});
