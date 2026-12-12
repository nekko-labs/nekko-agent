import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CatalogPlugin, PluginCatalog, PluginInspection } from '@nekko-agent/shared';

vi.mock('./primitives/Modal.js', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

import { CatalogList, ClaudeCodeList, ConsentSheet, fileToPackage } from './PluginsSettings.js';

const inspection = (level: 'style' | 'mod' | 'full', over: Partial<PluginInspection> = {}): PluginInspection => ({
  manifest: {
    format: 2, kind: 'plugin', id: 'com.example.kit', name: 'Kit', version: '1.0.0', level,
    author: { name: 'Example Labs' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {},
  } as unknown as PluginInspection['manifest'],
  consent: { adds: ['A theme: Calm'], asks: level === 'style' ? [] : ['See your list of chats'], runs: level === 'full' ? ['Runs fmt.sh after the agent uses a tool'] : [] },
  levelReasons: [], signature: { verified: false, reason: 'no SIGNATURES file' },
  connectors: [], showsLevel: true, contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true, ...over,
});
const render = (i: PluginInspection) => renderToStaticMarkup(<ConsentSheet inspection={i} busy={false} onCancel={() => {}} onInstall={() => {}} />);
const esc = (s: string) => renderToStaticMarkup(<>{s}</>);

describe('Settings › Plugins', () => {
  it('a_style_plugin_shows_what_it_adds_and_no_warning', () => {
    const html = render(inspection('style'));
    expect(html).toContain('Install Kit?');
    expect(html).toContain('Safe, styling only');
    expect(html).toContain('A theme: Calm');
    expect(html).not.toContain('It asks to');
    expect(html).not.toContain('runs code on your computer.');
    expect(html).toMatch(/data-plugin-install="true"[^>]*>Install</);
  });

  it('full_access_gets_the_strongest_warning_and_install_waits_for_trust', () => {
    const html = render(inspection('full'));
    expect(html).toContain('This plugin runs code on your computer.');
    expect(html).toContain('role="alert"');
    expect(html).toContain('I trust Example Labs with full access to this computer');
    expect(html).toContain('Runs fmt.sh after the agent uses a tool');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-plugin-install="true"[^>]*>Install with full access</);
  });

  it('an_update_that_asks_for_more_says_what_grew_first', () => {
    const html = render(inspection('mod', { installed: { id: 'com.example.kit', name: 'Kit', version: '0.9.0' } as PluginInspection['installed'], accessGrows: ['Asks to read what your chats say'] }));
    expect(html).toContain('Update Kit to 1.0.0?');
    expect(html.indexOf('This update also')).toBeLessThan(html.indexOf('It adds'));
    expect(html).toContain('Asks to read what your chats say');
    expect(html).toContain(esc('Not verified by Nekko. Install it only if you know where it came from.'));
  });

  it('a_local_connector_shows_its_badge_no_level_and_waits_for_trust', () => {
    const html = render(inspection('style', {
      showsLevel: false,
      connectors: [{ id: 'notes', name: 'Notes', local: true }, { id: 'web', name: 'Web', local: false, host: 'mcp.example.com' }],
    }));
    expect(html).not.toContain('Safe, styling only');
    expect(html).toContain('data-connector-badge="local"');
    expect(html).toContain('Runs a program on your computer');
    expect(html).toContain('Talks to mcp.example.com');
    expect(html).toContain('This plugin starts a program on your computer.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-plugin-install="true"[^>]*>Install</);
  });

  it('a_remote_connector_beside_a_theme_keeps_the_level_and_needs_no_tick', () => {
    const html = render(inspection('style', { connectors: [{ id: 'web', name: 'Web', local: false, host: 'mcp.example.com' }] }));
    expect(html).toContain('Safe, styling only');
    expect(html).toContain('Remote connector');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('data-plugin-trust');
  });

  it('a_claude_code_plugin_says_what_did_not_come_over', () => {
    const html = render(inspection('full', { imported: { from: 'claude-code', notes: ['Left out its agents: Nekko has no Claude Code subagents yet'] } }));
    expect(html).toContain('Not brought over from Claude Code');
    expect(html).toContain('Left out its agents: Nekko has no Claude Code subagents yet');
    expect(render(inspection('full'))).not.toContain('Not brought over');
  });

  it('claude_code_plugins_offer_add_update_or_say_added', () => {
    const row = (name: string, version: string, installedVersion?: string) =>
      ({ name, marketplace: 'acme', version, path: `/p/${name}`, enabled: name === 'kit', id: `claude.acme.${name}`, installedVersion });
    const html = renderToStaticMarkup(<ClaudeCodeList busy={false} onAdd={() => {}} plugins={[row('kit', '1.0.0'), row('fmt', '1.10.0', '1.9.0'), row('done', '2.0.0', '2.0.0')]} />);
    expect(html).toContain('From Claude Code');
    expect(html).toContain('acme · 1.0.0 · On in Claude Code');
    expect(html).toMatch(/data-claude-plugin="claude.acme.kit".*?>Add</);
    expect(html).toMatch(/data-claude-plugin="claude.acme.fmt".*?>Update</);
    expect(html).toMatch(/data-claude-plugin="claude.acme.done".*?>Added</);
  });

  it('a_picked_file_goes_to_the_engine_as_base64', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    const pkg = await fileToPackage(new File([bytes], 'x.nekko'));
    expect(pkg).toEqual({ data: Buffer.from(bytes).toString('base64') });
  });

  it('an_unverified_plugin_that_runs_tools_says_so_in_the_warning', () => {
    const base = inspection('full');
    const html = render({ ...base, manifest: { ...base.manifest, permissions: ['tools:run'] } as PluginInspection['manifest'] });
    expect(html).toContain('data-plugin-consent-tools');
    expect(html).toContain(esc("Nekko hasn't checked who made it."));
    const signed = render({ ...base, manifest: { ...base.manifest, permissions: ['tools:run'] } as PluginInspection['manifest'], signature: { verified: true } as PluginInspection['signature'] });
    expect(signed).not.toContain(esc("Nekko hasn't checked who made it."));
  });

  it('nekkos_catalog_offers_install_update_or_says_why_not', () => {
    const plugin = (id: string, over: Partial<CatalogPlugin> = {}): CatalogPlugin => ({
      id, source: { repo: 'nekko-labs/nekko-agent', path: `plugins/${id}` }, description: 'A calm theme', categories: ['themes'],
      releases: [{ version: '1.1.0', commit: 'c'.repeat(40), level: 'style', name: id.replace('nekko.', 'N '), permissions: [] }],
      available: { version: '1.1.0', level: 'style', commit: 'c'.repeat(40) }, ...over,
    });
    const catalog = (plugins: CatalogPlugin[], over: Partial<PluginCatalog> = {}): PluginCatalog => ({
      catalog: { name: 'Nekko plugins', owner: 'nekko-labs', official: true, plugins }, fetchedAt: 0, ...over,
    });
    const render = (c: PluginCatalog) => renderToStaticMarkup(<CatalogList catalog={c} busy={false} onAdd={() => {}} onRefresh={() => {}} />);
    const html = render(catalog([
      plugin('nekko.new'),
      plugin('nekko.old', { installed: '1.0.0' }),
      plugin('nekko.same', { installed: '1.1.0' }),
      plugin('nekko.later', { available: undefined }),
      plugin('nekko.bad', { blocked: { id: 'nekko.bad', reason: 'Broken' } }),
    ]));
    const row = (id: string) => html.slice(html.indexOf(`data-catalog-plugin="${id}"`)).split('data-catalog-plugin=')[1];
    expect(html).toContain('From Nekko');
    expect(row('nekko.new')).toMatch(/data-catalog-add[^>]*>Install</);
    expect(row('nekko.old')).toMatch(/data-catalog-add[^>]*>Update</);
    expect(row('nekko.same')).toContain('Installed');
    expect(row('nekko.later')).toContain('Needs a newer Nekko Agent');
    expect(row('nekko.bad')).toContain('Stopped by Nekko');
    expect(render(catalog([]))).toContain('No plugins from Nekko yet');
    expect(render(catalog([], { error: 'offline' }))).toContain('data-catalog-offline');
  });

  it('a_plugin_from_nekkos_catalog_says_so_instead_of_unverified', () => {
    const fromCatalog = { ...inspection('style'), release: { version: '1.0.0', commit: 'c'.repeat(40) } };
    fromCatalog.manifest = { ...fromCatalog.manifest, id: 'nekko.calm' };
    const html = render(fromCatalog);
    expect(html).toContain('From Nekko&#x27;s catalog');
    expect(html).not.toContain('Not verified by Nekko');
    expect(html).not.toContain('Verified by Nekko<');
    expect(render(inspection('style'))).toContain('Not verified by Nekko');
  });
});
