// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { takeLanguagePacks } from '../languagePacks';
import { useStore } from '../store';
import { takePendingSettingsPage } from '../settingsPage';
import { PluginPageView } from '../components/PluginPage';
import { PluginsView } from './PluginsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const uninstallSkill = vi.fn(async () => []);
const plugin = (id: string, ...categories: string[]) => ({
  id, categories, description: `About ${id}`, source: { repo: 'nekko-labs/nekko-agent' }, featured: true, added: '2026-12-14',
  releases: [{ version: '1.0.0', level: 'style', name: id, commit: 'a', permissions: [], files: [] }], available: { version: '1.0.0', level: 'style', commit: 'a' },
});

beforeEach(async () => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  // jsdom has no SVG animation clock; the workflow drawing pauses its own.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView = () => {};
  for (const p of ['plugins', 'skills', 'connectors']) localStorage.setItem(`nekko.${p}IntroSeen`, '1');
  window.nekko = new Proxy({
    listPlugins: async () => [],
    pluginCatalog: async () => ({ fetchedAt: 1, catalog: { plugins: [plugin('nekko.ambra', 'themes'), plugin('nekko.notes', 'panels'), plugin('nekko.ide', 'themes', 'layouts')] }, problems: [] }),
    getSettings: async () => useStore.getState().settings,
    getMessagingStatus: async () => ({}),
    uninstallSkill,
  }, {
    get(t: Record<string, unknown>, k: string) {
      if (k in t) return t[k];
      if (k.startsWith('on')) return () => () => {};
      if (k.startsWith('list') || k === 'skillTargets' || k === 'claudeCodePlugins' || k === 'connectorAccountProviders') return async () => [];
      return async () => null;
    },
  }) as never;
  const added = { id: 'gh-x', name: 'release-notes', description: 'Write the notes', category: 'Automation', workflow: { nodes: [], edges: [] }, template: '' };
  const imported = { ...added, id: 'imp', name: 'debugging', origin: { tool: 'claude', scope: 'user', dir: '/home/u/.claude/skills/debugging' } };
  useStore.setState({
    sessions: [], settings: { providers: [], workspaces: [], mcpServers: [] }, refreshSkills: async () => {},
    installedSkillDefs: [added, imported], installedSkills: [{ skillId: 'gh-x', target: 'nekko-agent', level: 'full', installedAt: 1, skill: added }],
  } as never);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

const show = async (go: () => void) => { act(go); await act(async () => { root.render(<PluginsView />); }); await act(async () => {}); };
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); };
const byText = (text: string, tag = 'button') => [...host.querySelectorAll(tag)].find((e) => e.textContent === text);
const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent);

describe('the Plugins page (#5461)', () => {
  it('opens on All, with every section beside it, Featured and Newly added', async () => {
    await show(() => useStore.getState().setView('plugins'));
    expect([...host.querySelectorAll('[data-plugin-section]')].map((b) => b.textContent)).toEqual(['All', 'Skills', 'Connectors', 'Themes', 'Languages', 'Panels & commands', 'Layouts']);
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('All');
    expect(host.textContent).toContain('Featured');
    expect(host.textContent).toContain('Newly added');
    // The sections pick the group: no second row of categories.
    expect(host.querySelector('[data-plugin-categories]')).toBeNull();
  });

  it('shows one group of the catalog in its section', async () => {
    await show(() => useStore.getState().setView('plugins'));
    await click(host.querySelector('[data-plugin-section="themes"]'));
    expect([...host.querySelectorAll('[data-catalog-plugin]')].map((e) => e.getAttribute('data-catalog-plugin'))).toEqual(['nekko.ambra', 'nekko.ide']);
    expect(tabs()).toEqual([]);
    // A plugin that adds two kinds of thing is in both.
    await click(host.querySelector('[data-plugin-section="layouts"]'));
    expect([...host.querySelectorAll('[data-catalog-plugin]')].map((e) => e.getAttribute('data-catalog-plugin'))).toEqual(['nekko.ide']);
  });

  it('opens on what is installed when Settings sends you there, even with Plugins off the side bar (#5784)', async () => {
    await show(() => useStore.getState().setView('plugins'));
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('All');
    await act(async () => { useStore.setState({ view: 'command' }); useStore.getState().openPlugins('installed'); });
    expect(useStore.getState().view).toBe('plugins');
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Installed');
    await click(host.querySelector('[data-plugin-section="layouts"]'));
    await click(host.querySelector('[data-plugin-section="all"]'));
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('All');
  });

  it('lists the languages with the one in use, a plugin’s among them (#5467)', async () => {
    const saved = vi.fn(async (patch: object) => ({ ...useStore.getState().settings, ...patch }));
    Object.assign(window.nekko, { updateSettings: saved });
    act(() => takeLanguagePacks([{ plugin: 'nekko.italiano', name: 'Italiano', id: 'it', label: 'Italiano', texts: { Languages: 'Lingue' } }]));
    await show(() => useStore.getState().openPlugins('languages'));
    const rows = () => [...host.querySelectorAll('[data-language-option]')].map((e) => e.getAttribute('data-language-option'));
    expect(rows()).toEqual(['system', 'en', 'es', 'fr', 'de', 'pt', 'ja', 'zh', 'it']);
    expect((host.querySelector('#language-system') as HTMLInputElement).checked).toBe(true);
    await click(host.querySelector('#language-it'));
    expect(saved).toHaveBeenCalledWith({ language: 'it' });
    act(() => takeLanguagePacks([]));
    expect(rows()).not.toContain('it');
  });

  it('holds a plugin’s own settings on its page while it is on, and no other plugin’s (#5784)', async () => {
    const panel = (id: string) => ({ id: `${id}:settings`, kind: 'panel', label: id, entry: 'settings.html', slots: ['settings.section'], from: { plugin: id, name: id } });
    const mine = { id: 'nekko.notes', name: 'Notes', level: 'mod', version: '1.0.0', enabled: true, permissions: [] };
    const page = async (enabled: boolean) => { await act(async () => { root.render(<PluginPageView plugin={undefined} installed={{ ...mine, enabled } as never} adds={{ status: 'none' }} busy={false} onBack={() => {}} onAdd={() => {}} onRemove={() => {}} />); }); };
    useStore.setState({ pluginSurfaces: [panel('nekko.notes'), panel('com.example.other')] } as never);
    const shown = () => [...host.querySelectorAll('[data-plugin-surface]')].map((e) => e.getAttribute('data-plugin-surface'));
    await page(true);
    expect(shown()).toEqual(['nekko.notes:settings']);
    await page(false);
    expect(shown()).toEqual([]);
    useStore.setState({ pluginSurfaces: [] } as never);
  });

  it('keeps the three skills pages inside Skills, on the one a jump asked for', async () => {
    await show(() => useStore.getState().openSkillsPage('prompts'));
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Skills');
    expect(tabs()).toEqual(['Installed', 'Marketplace', 'Saved prompts']);
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Saved prompts');
    expect(host.querySelector('#plugins-browse')).toBeNull();
  });

  it('opens Connectors with MCP servers, Messaging and Gateways', async () => {
    await show(() => useStore.getState().setView('connectors'));
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Connectors');
    for (const group of ['accounts', 'messaging', 'gateways']) expect(host.querySelector(`[data-connector-group="${group}"]`)).not.toBeNull();
    // The accounts themselves are in Settings (#5464).
    expect(host.querySelector('[data-connector="github"]')).toBeNull();
    await click(host.querySelector('[data-connector-accounts-open]'));
    expect(useStore.getState().view).toBe('settings');
    expect(takePendingSettingsPage()).toBe('connectors');
  });
});

describe('Plugins › Skills › Installed', () => {
  it('groups skills by where they came from, with the level of an added one', async () => {
    await show(() => useStore.getState().setView('skills'));
    expect([...host.querySelectorAll('[data-skill-group]')].map((g) => g.getAttribute('data-skill-group'))).toEqual(['added', 'built-in', 'apps']);
    expect(host.querySelector('[data-skill-group="added"]')?.textContent).toContain('Full access');
    expect(host.querySelector('[data-skill-group="apps"]')?.textContent).toContain('Claude Code');
  });

  it('opens a skill in place of the list, and Escape goes back', async () => {
    await show(() => useStore.getState().setView('skills'));
    // Cards, as in the Marketplace.
    expect([...host.querySelectorAll('[data-skill-row]')].every((e) => e.tagName === 'ARTICLE')).toBe(true);
    await click(host.querySelector('[data-skill-row="imp"] button'));
    expect(host.querySelector('[data-skill-page="imp"]')?.textContent).toContain('Use in chat');
    expect(host.querySelector('[data-skill-group]')).toBeNull();
    // Another app's skill is not Nekko's to remove.
    expect(byText('Remove')).toBeUndefined();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(host.querySelector('[data-skill-group="added"]')).not.toBeNull();
  });

  it('turns a skill installed as a plugin off, and keeps it in the list to turn on again', async () => {
    const calls: unknown[] = [];
    const real = window.nekko;
    window.nekko = new Proxy(real, { get: (t, k: string) => k === 'setPluginEnabled' ? async (...a: unknown[]) => { calls.push(a); } : (t as never)[k] }) as never;
    const skill = { id: 'gh-n', name: 'nyaa', description: 'Cats', category: 'Automation', template: 't', instructions: '', remote: { repo: 'nekko-labs/vaizer', ref: 'main', path: 'nyaa' } };
    const row = { skillId: 'gh-n', target: 'nekko-agent', level: 'mod', installedAt: 1, skill, plugin: 'skill.nekko-labs.vaizer.nyaa' };
    const def = { ...skill, workflow: { nodes: [], edges: [] }, origin: { tool: 'nekko-plugin', scope: 'user', dir: '/d', plugin: row.plugin, pluginName: 'nyaa' } };
    useStore.setState({ installedSkills: [{ ...row, enabled: true }], installedSkillDefs: [def], refreshSkills: async () => useStore.setState({ installedSkills: [{ ...row, enabled: false }], installedSkillDefs: [] } as never) } as never);
    await show(() => useStore.getState().setView('skills'));
    expect(host.querySelector('[data-skill-group="plugins"]')).toBeNull();
    const toggle = () => host.querySelector('[data-skill-group="added"] [role="switch"]');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await click(toggle());
    expect(calls).toEqual([['skill.nekko-labs.vaizer.nyaa', false]]);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    // The switch is only a switch: the card did not open.
    expect(host.querySelector('[data-skill-page]')).toBeNull();
    await click(host.querySelector('[data-skill-row="gh-n"]'));
    expect(host.querySelector('[data-skill-page="gh-n"]')?.textContent).toContain('From nekko-labs/vaizer');
    expect(host.querySelector<HTMLButtonElement>('button[title="Turn it on to use it"]')?.disabled).toBe(true);
    await click(byText('Remove'));
    expect(uninstallSkill).toHaveBeenCalledWith('gh-n', 'nekko-agent');
  });

  it('shows a skill installed twice, before and after skills were plugins, as one', async () => {
    const skill = { id: 'vaizer-nyaa', name: 'nyaa', description: 'Cats', category: 'Automation', template: 't', instructions: '', url: 'https://github.com/nekko-labs/vaizer/tree/main/nyaa' };
    const row = { skillId: 'vaizer-nyaa', target: 'agent-nekko', installedAt: 1, skill, plugin: 'skill.nekko-labs.vaizer.nyaa', enabled: true };
    const rows = [row, { ...row, skillId: 'gh-nyaa', target: 'nekko-agent' }];
    const def = { ...skill, workflow: { nodes: [], edges: [] }, origin: { tool: 'nekko-plugin', scope: 'user', dir: '/d', plugin: row.plugin } };
    useStore.setState({ installedSkills: rows, installedSkillDefs: [def] } as never);
    await show(() => useStore.getState().setView('skills'));
    const listed = () => [...host.querySelectorAll('[data-skill-group="added"] [data-skill-row]')].map((e) => e.getAttribute('data-skill-row'));
    expect(listed()).toEqual(['vaizer-nyaa']);
    await act(async () => { useStore.setState({ installedSkills: rows.map((r) => ({ ...r, enabled: false })), installedSkillDefs: [] } as never); });
    expect(listed()).toEqual(['vaizer-nyaa']);
    await click(host.querySelector('[data-skill-row="vaizer-nyaa"]'));
    expect(host.querySelector('[data-skill-page]')?.textContent).toContain('From nekko-labs/vaizer');
  });

  it('checks the catalog when asked, and by itself only when the kept copy is not recent', async () => {
    const real = window.nekko;
    const asked: unknown[] = [];
    let fetchedAt = Date.now() - 60_000;
    const listed = (ids: string[]) => ({ fetchedAt, catalog: { plugins: ids.map((id) => ({ id, source: { repo: 'nekko-labs/nekko-agent' }, categories: ['themes'], releases: [{ version: '1.0.0', level: 'style', name: id }], available: { version: '1.0.0', level: 'style' } })) } });
    window.nekko = new Proxy(real, { get: (t, k: string) => k === 'pluginCatalog' ? async (refresh: boolean) => { asked.push(refresh); if (refresh) fetchedAt = Date.now(); return listed(refresh ? ['nekko.a', 'nekko.b'] : ['nekko.a']); } : (t as never)[k] }) as never;
    await show(() => useStore.getState().setView('plugins'));
    expect(asked).toEqual([false]);
    expect(host.querySelector('[data-catalog-check]')?.textContent).toContain('Checked 1 min ago.');
    await click(byText('Check for updates'));
    await act(async () => {});
    expect(asked).toEqual([false, true]);
    expect(host.querySelector('[data-catalog-check]')?.textContent).toContain('Checked just now. Found 1 new plugin.');
    expect(host.querySelector('[data-catalog-plugin="nekko.b"]')).not.toBeNull();

    // Twenty minutes old: the copy shows, and the list is read again without being asked.
    fetchedAt = Date.now() - 20 * 60_000;
    asked.length = 0;
    await act(async () => { root.render(<></>); });
    await show(() => useStore.getState().setView('plugins'));
    expect(asked).toEqual([false, true]);
  });

  it('counts Marketplace skills on one line of All, and never lists them as plugins', async () => {
    const real = window.nekko;
    const p = { version: '1.0.0', level: 'mod', enabled: true, permissions: [], contentHash: 'h', fingerprint: 'f', installedAt: 0, verified: false };
    window.nekko = new Proxy(real, { get: (t, k: string) => k === 'listPlugins' ? async () => [{ ...p, id: 'com.a.kit', name: 'Kit' }, { ...p, id: 'skill.o.r.nyaa', name: 'nyaa' }] : (t as never)[k] }) as never;
    await show(() => useStore.getState().setView('plugins'));
    await click([...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.startsWith('Installed')));
    expect([...host.querySelectorAll('[data-plugin]')].map((e) => e.getAttribute('data-plugin'))).toEqual(['com.a.kit']);
    await click(host.querySelector('[data-market-skills]'));
    expect(useStore.getState().pluginSection).toBe('skills');
  });

  it('lists a skill whose text is gone, and puts ours back before dropping the empty record', async () => {
    const calls: string[] = [];
    const real = window.nekko;
    const fetched = { ok: true, skill: { id: 'gh-new', name: 'changelog' } };
    window.nekko = new Proxy(real, { get: (t, k: string) => k === 'fetchRemoteSkill' ? async (s: { path: string }) => { calls.push(`fetch ${s.path}`); return fetched; }
      : k === 'installSkill' ? async (id: string) => { calls.push(`install ${id}`); return { ok: true }; }
      : k === 'uninstallSkill' ? async (id: string, target: string) => { calls.push(`drop ${id} ${target}`); return []; } : (t as never)[k] }) as never;
    useStore.setState({ installedSkills: [{ skillId: 'agent-nekko-changelog', target: 'agent-nekko', installedAt: 1 }, { skillId: 'superpowers-debug', target: 'nekko-agent', installedAt: 1 }], installedSkillDefs: [], pushToast: () => '' } as never);
    await show(() => useStore.getState().setView('skills'));
    expect(host.querySelector('[data-skill-group="lost"]')?.textContent).toContain('See the original');
    await click(byText('Install again'));
    expect(calls).toEqual(['fetch plugins/vaizer/skills/changelog', 'install gh-new', 'drop agent-nekko-changelog agent-nekko']);
  });

  it('removes a skill the person added', async () => {
    await show(() => useStore.getState().setView('skills'));
    await click(host.querySelector('[data-skill-row="gh-x"] button, [data-skill-row="gh-x"]'));
    await click(byText('Remove'));
    expect(uninstallSkill).toHaveBeenCalledWith('gh-x', 'nekko-agent');
    expect(host.querySelector('[data-skill-page]')).toBeNull();
  });
});
