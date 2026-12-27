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

const remote = { repo: 'me/tools', ref: 'main', path: 'skills/tool' };
const shelf = (level: 'mod' | 'full', name: string, files: string[]) => ({
  id: `gh-me-tools-${name}`,
  name,
  description: `Helps with ${name}`,
  sourceUrl: `https://github.com/me/tools/tree/main/skills/${name}`,
  license: 'MIT',
  level,
  extraFiles: files.length > 1,
  files,
  ...remote,
});
const listing = [
  {
    source: { repo: 'me/tools', label: 'Tools', path: 'skills' },
    state: 'live',
    stale: false,
    skills: [shelf('full', 'runner', ['SKILL.md', 'run.py']), shelf('mod', 'notes', ['SKILL.md', 'reference.md'])],
  },
];

/** What the daemon returns when the skill is fetched for install: the folder as it is now. */
function fetched(name: string, level: 'mod' | 'full', contents: Record<string, string>) {
  return {
    ok: true,
    skill: {
      id: `gh-me-tools-${name}`, name, description: `Helps with ${name}`, author: 'me', source: 'github', tier: 'community',
      category: 'Automation', url: `https://github.com/me/tools/tree/main/skills/${name}`, template: `Use the ${name} skill.`,
      instructions: 'Do it.', markdown: '---\nname: x\n---\nDo it.', remote, license: 'MIT', level, contents,
    },
  };
}

/** The Marketplace opens on Nekko Labs' skills; everyone else's are under GitHub. */
const openSide = async (host: HTMLElement, side: string) => {
  await act(async () => { [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((b) => b.textContent === side)!.click(); });
};

async function mountMarketplace(install = vi.fn(async () => ({ ok: true, installed: [] }))) {
  const fetchRemoteSkill = vi.fn(async (req: { name: string }) =>
    req.name === 'runner' ? fetched('runner', 'full', { 'run.py': 'print("hi")\n' }) : fetched('notes', 'mod', { 'reference.md': '# Ref\n' }),
  );
  window.nekko = new Proxy(
    {
      skillTargets: async () => [{ id: 'nekko-agent', label: 'Nekko Agent', hint: 'Nekko Agent', available: true }],
      listSkillSources: async () => listing,
      listInstalledSkills: async () => [],
      listExternalSkills: async () => [],
      skillRanking: async () => ({ ranking: null, fetchedAt: null, stale: true, reason: 'unreachable' }),
      fetchRemoteSkill,
      installSkill: install,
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
  await openSide(host, 'GitHub');
  return { host, install };
}

/**
 * Open a skill and press its Install button. The shelf's card opens the shelf first, so keep
 * opening the smallest card that holds the skill's name until the skill's own Install button shows.
 */
async function pressInstall(host: HTMLElement, name: string) {
  for (let step = 0; step < 3; step++) {
    const install = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Install');
    if (install) {
      await act(async () => { install.click(); });
      await act(async () => {});
      return;
    }
    // On a shelf page a skill is a button named /skill; on the grid it is a card.
    const named = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === `/${name}`);
    const card = named ?? [...host.querySelectorAll('article')]
      .filter((a) => a.textContent?.includes(name))
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
    expect(card, `card for ${name}`).toBeTruthy();
    await act(async () => { card!.click(); });
    await act(async () => {});
  }
  throw new Error(`no Install button for ${name}`);
}

/** The approval dialog is a portal on document.body, so its buttons are searched there. */
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

describe('installing a skill that runs code', () => {
  it('asks first, lists its files, and installs nothing when cancelled', async () => {
    const { host, install } = await mountMarketplace();
    await pressInstall(host, 'runner');
    expect(document.body.textContent).toContain('Runs code on your computer');
    expect(document.body.textContent).toContain('run.py');
    expect(install).not.toHaveBeenCalled();
    await act(async () => { button('Cancel')!.click(); });
    await act(async () => {});
    expect(install).not.toHaveBeenCalled();
  });

  it('installs with the approval once the person approves', async () => {
    const { host, install } = await mountMarketplace();
    await pressInstall(host, 'runner');
    await act(async () => { button('Approve and install')!.click(); });
    await act(async () => {});
    expect(install).toHaveBeenCalledTimes(1);
    const [id, target, body] = install.mock.calls[0] as unknown as [string, string, { acceptFullAccess?: boolean; contents?: unknown }];
    expect(id).toBe('gh-me-tools-runner');
    expect(target).toBe('nekko-agent');
    expect(body.acceptFullAccess).toBe(true);
    expect(body.contents).toEqual({ 'run.py': 'print("hi")\n' });
  });

  it('a skill with only documents installs at once, without the approval', async () => {
    const { host, install } = await mountMarketplace();
    await pressInstall(host, 'notes');
    expect(document.body.textContent).not.toContain('Runs code on your computer');
    expect(install).toHaveBeenCalledTimes(1);
    const body = (install.mock.calls[0] as unknown as [string, string, Record<string, unknown>])[2];
    expect(body).not.toHaveProperty('acceptFullAccess');
  });
});
