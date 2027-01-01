import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';

vi.mock('../chrome.js', () => ({ hasAppChrome: false, windowChrome: null }));
vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: (node: unknown) => node }));

import { useStore } from '../store.js';
import { SettingsView, SETTINGS_GROUPS } from './SettingsView.js';
import { UpdateProvider } from '../components/UpdateBanner.js';

describe('Settings Customize section', () => {
  it('replaces the separate presentation groups with team support before General and phone pairing', () => {
    expect(SETTINGS_GROUPS.map(group => group.id)).toEqual(['account', 'usage', 'general', 'notifications', 'customize', 'agents', 'git', 'connectors', 'safety', 'phone', 'system', 'developer']);
    // The id stays customize so links into it keep working; the rail says Look and layout.
    expect(SETTINGS_GROUPS.find(group => group.id === 'customize')?.label).toBe('Look and layout');
  });

  it('groups personalization once, keeps anchors and separates operational settings', () => {
    const defaults = JSON.parse(readFileSync(new URL('../../../../../crates/nekko-settings/src/defaults.json', import.meta.url), 'utf8')).defaults;
    useStore.setState({ settings: defaults, settingsLoaded: true });
    const html = renderToStaticMarkup(<UpdateProvider><SettingsView /></UpdateProvider>);
    const groups = html.split(/(?=<div id="settings-[^"]+" data-settings-group=)/);
    const git = groups.find(group => group.startsWith('<div id="settings-git"'))!;
    expect(git).toContain('id="git-mode"');
    expect(git).toMatch(/aria-expanded="false" aria-controls="settings-worktrees-body"/);
    expect(git).not.toContain('Loading worktrees');
    const customize = groups.find(group => group.startsWith('<div id="settings-customize"'))!;
    const general = groups.find(group => group.startsWith('<div id="settings-general"'))!;
    for (const label of ['Show Library in sidebar', 'Agents wall', 'Text size']) {
      expect(customize).toContain(label);
      expect(general).not.toContain(label);
    }
    // Who you are lives in Account, the first group, not Customize.
    const profile = groups.find(group => group.startsWith('<div id="settings-account"'))!;
    for (const label of ['What Nekko calls you', 'Email for updates', 'What you mostly do', 'More about you']) {
      expect(profile).toContain(label);
      expect(customize).not.toContain(label);
    }
    // What used to be pages of their own are pages inside Account, in this order, under their old anchors.
    const panels = [...profile.matchAll(/<section id="settings-[a-z]+" data-settings-panel="([a-z]+)"/g)].map((m) => m[1]);
    expect(panels).toEqual(['cloud', 'fleet', 'hosting', 'profile', 'storage', 'support']);
    for (const id of ['settings-style', 'settings-animations', 'what-shows', 'settings-sidebar']) {
      expect(customize).toContain(`id="${id}"`);
      expect(html.split(`id="${id}"`)).toHaveLength(2);
    }
    // The system prompt shapes agents, so it sits with them rather than with Look and layout.
    const agents = groups.find(group => group.startsWith('<div id="settings-agents"'))!;
    expect(agents).toContain('System prompt');
    expect(customize).not.toContain('System prompt');
    expect(agents).toContain('id="customization"');
    expect(general).not.toContain('Desktop notifications');
    expect(groups.find(group => group.startsWith('<div id="settings-notifications"'))).toContain('Desktop notifications');
    for (const id of ['account', 'phone', 'safety', 'connectors', 'system']) {
      expect(groups.some(group => group.startsWith(`<div id="settings-${id}"`))).toBe(true);
      expect(customize).not.toContain(`data-settings-group="${id}"`);
    }
    expect(html.indexOf('Search settings')).toBeLessThan(html.indexOf('data-settings-group="general"'));
  });

  it('keeps every place links name, once, inside a panel you can open (decision 0196)', () => {
    const html = renderToStaticMarkup(<UpdateProvider><SettingsView /></UpdateProvider>);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    const places = ['server', 'connections', 'computers', 'worktrees', 'style', 'animations', 'accessibility', 'sidebar', 'appearance',
      'mcp-servers', 'what-shows', 'security-card', 'usage-reports', 'import-chats', 'fusion-routing', 'customization', 'notifications', 'desktop-behavior', 'automations', 'hooks', 'git-management', 'orchestration'];
    expect(places.filter((id) => !ids.includes(`settings-${id}`) && !ids.includes(id))).toEqual([]);
    // Every page of panels starts with one open, so none opens on a wall of closed rows.
    // Look and layout lists its pages instead (decision 0210), and Notifications has no panels.
    // Usage and limits is one flat page of controls with no closed panels, and it renders only while open.
    for (const page of html.split(/(?=<div id="settings-[^"]+" data-settings-group=)/).slice(2).filter(page => !/^<div id="settings-(usage|notifications|customize)"/.test(page))) {
      expect([...page.matchAll(/data-settings-panel="[^"]+"><h3><button type="button" aria-expanded="(true|false)"/g)].map((m) => m[1]).indexOf('true')).toBe(0);
    }
  });

  it('shows one page at a time: Account first, every other group mounted but hidden', () => {
    const html = renderToStaticMarkup(<UpdateProvider><SettingsView /></UpdateProvider>);
    const open = [...html.matchAll(/<div id="settings-([a-z]+)" data-settings-group=[^>]*>/g)];
    expect(open).toHaveLength(SETTINGS_GROUPS.length);
    for (const [tag, id] of open) expect(tag.includes('hidden=""')).toBe(id !== 'account');
    // The rail labels the second and third blocks, and marks the page on screen.
    expect(html).toContain('<div class="settings-nav-label">Nekko Agent</div>');
    expect(html).toContain('<div class="settings-nav-label">Privacy and devices</div>');
    const current = html.split('aria-current="page"');
    expect(current).toHaveLength(2);
    expect(current[1].slice(0, current[1].indexOf('</button>'))).toContain('Account');
  });
});
