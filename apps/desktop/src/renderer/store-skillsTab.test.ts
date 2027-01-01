import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});
const { useStore } = await import('./store.js');

describe('the Skills page tab', () => {
  it('opens on the tab a jump asked for', () => {
    useStore.getState().openSkillsPage('prompts');
    expect(useStore.getState()).toMatchObject({ view: 'plugins', pluginSection: 'skills' });
    expect(useStore.getState().skillsTab).toBe('prompts');
  });

  it('opens on the Library for every other way in, after a jump to Saved prompts', () => {
    useStore.getState().openSkillsPage('prompts');
    useStore.getState().setView('command');
    useStore.getState().setView('skills');
    expect(useStore.getState().skillsTab).toBe('library');
    useStore.getState().openSkillsPage('market');
    useStore.getState().setView('skills');
    expect(useStore.getState().skillsTab).toBe('library');
  });

  it('opens Skills and Connectors as sections of Plugins, and Plugins itself on All', () => {
    useStore.getState().setView('connectors');
    expect(useStore.getState()).toMatchObject({ view: 'plugins', pluginSection: 'connectors' });
    useStore.getState().setPluginSection('themes');
    expect(useStore.getState()).toMatchObject({ view: 'plugins', pluginSection: 'themes' });
    useStore.getState().setView('plugins');
    expect(useStore.getState()).toMatchObject({ view: 'plugins', pluginSection: 'all' });
    useStore.getState().setView('skills');
    useStore.getState().setView('command');
    expect(useStore.getState()).toMatchObject({ view: 'command', pluginSection: 'all' });
  });

  it('openSkillsPage with no tab is the Library', () => {
    useStore.getState().openSkillsPage('prompts');
    useStore.getState().openSkillsPage();
    expect(useStore.getState().skillsTab).toBe('library');
  });
});
