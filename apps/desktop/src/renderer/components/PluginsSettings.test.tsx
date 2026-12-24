import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CatalogPlugin, InstalledPlugin, PluginCatalog, PluginInspection } from '@nekko-agent/shared';
import { addedWords, catalogNews, featuredPicks, matchesQuery, newer, newlyAdded, PluginsBrowse } from './PluginsBrowse.js';

vi.mock('./primitives/Modal.js', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

import { ClaudeCodeList, ConsentSheet, fileToPackage } from './PluginsSettings.js';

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

const plugin = (id: string, over: Partial<CatalogPlugin> = {}): CatalogPlugin => ({
  id, source: { repo: 'nekko-labs/nekko-agent', path: `plugins/${id}` }, description: 'A calm theme', categories: ['themes'],
  releases: [{ version: '1.1.0', commit: 'c'.repeat(40), level: 'style', name: id.replace('nekko.', 'N '), permissions: [] }],
  available: { version: '1.1.0', level: 'style', commit: 'c'.repeat(40) }, ...over,
});
type Start = NonNullable<Parameters<typeof PluginsBrowse>[0]['start']>;
const browse = (plugins: CatalogPlugin[], installed: InstalledPlugin[] = [], start: Start = {}, over: Partial<PluginCatalog> = {}) =>
  renderToStaticMarkup(<PluginsBrowse plugins={installed} start={start} busy={false} onAdd={() => {}} onRefresh={() => {}} onToggle={() => {}} onRemove={() => {}}
    catalog={{ catalog: { name: 'Nekko plugins', owner: 'nekko-labs', official: true, plugins }, fetchedAt: 0, ...over }} />);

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

  it('says_when_nothing_on_the_computer_confines_the_plugin', () => {
    const html = render(inspection('full', { unconfined: 'install bubblewrap to confine it, then restart Nekko' }));
    expect(html).toContain('Nothing on this computer keeps it out of your saved logins');
    expect(html).toContain('install bubblewrap to confine it');
    expect(render(inspection('full'))).not.toContain('data-plugin-unconfined');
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

  it('a_tile_offers_install_review_update_or_says_why_not', () => {
    const mod = plugin('nekko.mod', { releases: [{ ...plugin('x').releases[0]!, level: 'mod' }], available: { version: '1.1.0', level: 'mod', commit: 'c'.repeat(40) } });
    const html = browse([plugin('nekko.new'), mod, plugin('nekko.later', { available: undefined }), plugin('nekko.bad', { blocked: { id: 'nekko.bad', reason: 'Broken' } })]);
    const tile = (h: string, id: string) => h.slice(h.indexOf(`data-catalog-plugin="${id}"`)).split('data-catalog-plugin=')[1];
    const list = browse([plugin('nekko.new'), mod, plugin('nekko.later', { available: undefined }), plugin('nekko.bad', { blocked: { id: 'nekko.bad', reason: 'Broken' } })], [], { category: 'themes' });
    expect(tile(list, 'nekko.new')).toMatch(/data-catalog-add[^>]*>Install</);
    expect(tile(list, 'nekko.mod')).toMatch(/data-catalog-add[^>]*>Review &amp; install</);
    expect(tile(list, 'nekko.later')).toContain('Needs a newer Nekko Agent');
    expect(tile(list, 'nekko.bad')).toContain('Stopped by Nekko');
    // An installed plugin shows a quiet check, or Update when the catalog has a newer release.
    const all = browse([plugin('nekko.old', { installed: '1.0.0' }), plugin('nekko.same', { installed: '1.1.0' })], [], { category: 'themes' });
    expect(tile(all, 'nekko.old')).toMatch(/data-catalog-add[^>]*>Update</);
    expect(tile(all, 'nekko.same')).toContain('data-catalog-installed');
    // No install count while none is known, and no card: the words sit on the page.
    expect(html + list + all).not.toMatch(/\d+ installs|downloads/i);
    expect(html + list + all).not.toMatch(/border|card/);
  });

  it('all_shows_featured_one_per_category_then_newly_added_by_date', () => {
    const list = [
      plugin('nekko.a', { featured: true, categories: ['themes'], added: '2026-12-01' }),
      plugin('nekko.b', { featured: true, categories: ['themes'], added: '2026-12-10' }),
      plugin('nekko.c', { featured: true, categories: ['skills'], added: '2026-11-01' }),
      plugin('nekko.d', { categories: ['languages'] }),
      plugin('nekko.e', { featured: true, categories: ['gadgets'] }),
    ];
    expect(featuredPicks(list).map((c) => c.id)).toEqual(['nekko.a', 'nekko.c']);
    expect(newlyAdded(list).map((c) => c.id)).toEqual(['nekko.b', 'nekko.a', 'nekko.c']);
    const html = browse(list);
    expect(html.indexOf('Featured')).toBeGreaterThan(-1);
    expect(html.indexOf('Featured')).toBeLessThan(html.indexOf('Newly added'));
    expect(html).toContain('Picked by Nekko, one per category');
    expect(addedWords('2026-12-10T00:00:00Z', Date.parse('2026-12-10T10:00:00Z'))).toBe('Added today');
    expect(addedWords('2026-12-07T00:00:00Z', Date.parse('2026-12-10T10:00:00Z'))).toBe('Added 3 days ago');
    expect(addedWords('2026-12-01T00:00:00Z', Date.parse('2026-12-10T10:00:00Z'))).toBe('Added last week');
  });

  it('a_category_or_a_search_shows_one_list_instead', () => {
    const list = [
      plugin('nekko.dark', { description: 'A dark theme', featured: true, added: '2026-12-01' }),
      plugin('nekko.paper', { description: 'A light theme' }),
      plugin('nekko.italiano', { categories: ['languages'], description: 'Nekko in Italian' }),
    ];
    const themes = browse(list, [], { category: 'themes' });
    expect(themes).not.toContain('Featured');
    expect(themes).not.toContain('Newly added');
    expect(themes).toContain('2 themes');
    expect(themes).toContain('Choose a theme in Plugins › Themes');
    expect(themes).not.toContain('data-catalog-plugin="nekko.italiano"');
    expect(themes).toContain('aria-pressed="true"');
    const found = browse(list, [], { query: 'italian' });
    expect(found).toContain('1 plugin');
    expect(found).toContain('data-catalog-plugin="nekko.italiano"');
    expect(found).not.toContain('data-catalog-plugin="nekko.dark"');
    expect(browse(list, [], { query: 'zzz' })).toContain('Nothing matches &quot;zzz&quot;.');
    expect(matchesQuery(list[2]!, 'nekko labs')).toBe(true);
    expect(matchesQuery(list[2]!, 'dark')).toBe(false);
  });

  it('the_installed_tab_keeps_the_rows_with_a_preview_an_update_and_where_it_came_from', () => {
    const mine = (id: string, version: string): InstalledPlugin => ({ id, name: id, level: 'mod', version, enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 });
    const html = browse([plugin('nekko.kit', { installed: '1.0.0', available: { version: '1.2.0', level: 'style', commit: 'c'.repeat(40) } })], [mine('nekko.kit', '1.0.0'), mine('com.example.mine', '0.1.0')], { tab: 'installed' });
    const row = (id: string) => html.slice(html.indexOf(`data-plugin="${id}"`)).split('data-plugin=')[1];
    expect(row('nekko.kit')).toContain('From Nekko&#x27;s catalog');
    expect(row('nekko.kit')).toContain('1.2.0 available');
    expect(row('nekko.kit')).toMatch(/data-catalog-add[^>]*>Update</);
    expect(row('nekko.kit')).toContain('data-plugin-preview');
    expect(row('com.example.mine')).toContain('Added from a file');
    expect(row('com.example.mine')).not.toContain('Update');
    expect(html).toContain('role="switch"');
    // A category leaves out what the catalog doesn't know.
    expect(browse([plugin('nekko.kit')], [mine('com.example.mine', '0.1.0')], { tab: 'installed', category: 'themes' })).not.toContain('com.example.mine');
    expect(browse([], [], { tab: 'installed' })).toContain('No plugins installed yet');
  });

  it('empty_and_offline_say_it_in_one_faint_line', () => {
    expect(browse([])).toContain('No plugins from Nekko yet');
    expect(browse([], [], { category: 'layouts' })).toContain('nekko-agent plugin create --template layout');
    expect(browse([plugin('nekko.a', { installed: '1.1.0' })], [], { tab: 'notInstalled' })).toContain('Every plugin from Nekko is installed.');
    expect(browse([], [], {}, { error: 'offline' })).toContain('data-catalog-offline');
    const down = renderToStaticMarkup(<PluginsBrowse plugins={[]} catalog="unavailable" busy={false} onAdd={() => {}} onRefresh={() => {}} onToggle={() => {}} onRemove={() => {}} />);
    expect(down).toContain('can&#x27;t be reached now.');
  });

  it('a_check_says_what_it_found', () => {
    const one = plugin('nekko.a');
    const mine = (installed: string, version = '1.1.0') => plugin('nekko.b', { installed, available: { version, level: 'style', commit: 'c' } });
    expect(catalogNews([one], [one])).toBe('Nothing new.');
    expect(catalogNews([], [one])).toBe('Found 1 new plugin.');
    expect(catalogNews([mine('1.0.0', '1.0.0')], [mine('1.0.0'), one, plugin('nekko.c')])).toBe('Found 2 new plugins and 1 update.');
    // An update already on show, or one on the safety list, is not news.
    expect(catalogNews([mine('1.0.0')], [mine('1.0.0')])).toBe('Nothing new.');
    expect(catalogNews([mine('1.0.0', '1.0.0')], [{ ...mine('1.0.0'), blocked: { reason: 'x' } } as CatalogPlugin])).toBe('Nothing new.');
  });

  it('the_page_offers_a_check_while_the_catalog_is_reachable', () => {
    const html = browse([plugin('nekko.a')], [], {}, { fetchedAt: Date.now() - 5 * 60_000 });
    expect(html).toContain('Checked 5 min ago.');
    expect(html).toContain('Check for updates');
    // Offline has its own line and button.
    expect(browse([plugin('nekko.a')], [], {}, { error: 'offline' })).not.toContain('Check for updates');
  });

  it('versions_compare_as_numbers', () => {
    expect(newer('1.10.0', '1.9.0')).toBe(true);
    expect(newer('1.0.0', '1.0.0')).toBe(false);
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
