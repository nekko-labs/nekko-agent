import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CatalogPlugin, InstalledPlugin } from '@nekko-agent/shared';
import { githubLinks, PluginPageView, type AddsState } from './PluginPage.js';

const commit = 'abcdef1234567890abcdef1234567890abcdef12';
const plugin = (over: Partial<CatalogPlugin> = {}): CatalogPlugin => ({
  id: 'nekko.ide', source: { repo: 'nekko-labs/nekko-agent', path: 'plugins/ide' }, description: 'Dark and light themes.', categories: ['themes'],
  license: 'MIT', homepage: 'https://example.com/ide', preview: 'preview.png', screenshots: ['shots/one.png', 'preview.png'],
  releases: [{ version: '1.0.0', commit, level: 'style', name: 'IDE', minimumNekko: '0.42.0', permissions: [], files: [{ path: 'nekko.json', sha256: 'a', size: 1 }, { path: 'README.md', sha256: 'b', size: 1 }] }],
  available: { version: '1.0.0', level: 'style', commit }, ...over,
});
const mine = (over: Partial<InstalledPlugin> = {}): InstalledPlugin => ({ id: 'nekko.ide', name: 'IDE', level: 'style', version: '1.0.0', enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0, ...over });
const ready: AddsState = { status: 'ready', value: { adds: ['2 themes: IDE Dark, IDE Light'], asks: [], runs: [] } };
const view = (p: CatalogPlugin | undefined, installed: InstalledPlugin | undefined, adds: AddsState = ready) =>
  renderToStaticMarkup(<PluginPageView plugin={p} installed={installed} adds={adds} busy={false} onBack={() => {}} onAdd={() => {}} onRemove={() => {}} />);

describe('a plugin page', () => {
  it('says a plugin is from the community, by whom, and has you review even a Style one', () => {
    const html = view(plugin({ id: 'com.example.dawn', community: true, author: 'ada', source: { repo: 'ada/dawn' } }), undefined);
    expect(html).toContain('ada · 1.0.0 · Community catalog');
    expect(html).toMatch(/data-catalog-add[^>]*>Review &amp; install</);
    expect(html).not.toContain('Nekko&#x27;s catalog');
  });

  it('says how often it was installed, once that is known', () => {
    expect(view(plugin({ installs: 1234 }), undefined)).toContain('catalog · 1.2K installs');
    expect(view(plugin({ installs: 1 }), undefined)).toContain('· 1 install<');
    for (const installs of [0, undefined]) expect(view(plugin({ installs }), undefined)).not.toMatch(/\d install/);
  });

  it('says what it is, offers the one primary action and goes back', () => {
    const html = view(plugin(), undefined);
    expect(html).toContain('data-plugin-back');
    expect(html).toContain('‹ Plugins');
    expect(html).toContain('>IDE</h3>');
    expect(html).toContain('Nekko Labs · 1.0.0 · Nekko&#x27;s catalog');
    expect(html).toContain('Safe, styling only');
    expect(html).toMatch(/btn btn-primary[^>]*data-catalog-add[^>]*>Install</);
    expect(html).not.toContain('data-plugin-page-remove');
    expect(html).toContain('Dark and light themes.');
    expect(view(plugin({ releases: [{ ...plugin().releases[0]!, level: 'mod' }], available: { version: '1.0.0', level: 'mod', commit } }), undefined)).toMatch(/data-catalog-add[^>]*>Review &amp; install</);
  });

  it('installed: Remove, and Update as the primary only when the catalog has a newer release', () => {
    const same = view(plugin(), mine());
    expect(same).toContain('data-plugin-page-remove');
    expect(same).not.toContain('data-catalog-add');
    const newerRelease = view(plugin({ available: { version: '1.2.0', level: 'style', commit } }), mine());
    expect(newerRelease).toMatch(/btn btn-primary[^>]*data-catalog-add[^>]*>Update</);
    expect(newerRelease).toContain('data-plugin-page-remove');
  });

  it('shows the preview large and the screenshots to switch between, each once', () => {
    const html = view(plugin(), undefined);
    expect(html).toContain('data-plugin-pictures');
    // preview.png, then shots/one.png: the duplicate is not listed twice.
    expect(html.match(/data-plugin-picture="/g)).toHaveLength(2);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-plugin-picture="0"/);
    expect(view(plugin({ screenshots: [] }), undefined)).not.toContain('data-plugin-picture=');
    expect(view(plugin({ preview: undefined, screenshots: [] }), undefined)).not.toContain('data-plugin-pictures');
  });

  it('lists what it adds in the engine words, and reading or failing in one faint line', () => {
    expect(view(plugin(), undefined)).toContain('Adds to Nekko');
    expect(view(plugin(), undefined)).toContain('2 themes: IDE Dark, IDE Light');
    expect(view(plugin(), undefined, { status: 'ready', value: { adds: ['A panel: Queue'], asks: ['See your list of chats'], runs: ['Runs fmt.sh'] } })).toMatch(/Asks to[\s\S]*See your list of chats[\s\S]*Runs[\s\S]*Runs fmt\.sh/);
    expect(view(plugin(), undefined, { status: 'loading' })).toContain('Reading what it adds');
    expect(view(plugin(), undefined, { status: 'failed', reason: 'offline' })).toContain('Couldn&#x27;t read what it adds: offline');
    expect(view(plugin(), undefined, { status: 'none' })).not.toContain('Adds to Nekko');
  });

  it('info: version, minimum Nekko, licence, category, id, source and links to its files and README', () => {
    const html = view(plugin(), undefined);
    for (const word of ['Version', 'Needs', 'Nekko Agent 0.42.0 or later', 'Licence', 'MIT', 'Category', 'Themes', 'Plugin ID', 'nekko.ide', 'Source', 'abcdef1']) expect(html).toContain(word);
    expect(html).toContain(`href="https://github.com/nekko-labs/nekko-agent/tree/${commit}/plugins/ide"`);
    expect(html).toContain(`href="https://github.com/nekko-labs/nekko-agent/blob/${commit}/plugins/ide/README.md"`);
    expect(html).toContain('href="https://example.com/ide"');
    expect(githubLinks(plugin(), commit, ['nekko.json']).readme).toBeUndefined();
    expect(html).not.toMatch(/installs|downloads/i);
  });

  it('a plugin the catalog does not list shows its own words, a folder source and no catalog links', () => {
    const html = view(undefined, mine({ id: 'com.example.mine', name: 'Mine', level: 'full', version: '0.1.0' }), { status: 'none' });
    expect(html).toContain('>Mine</h3>');
    expect(html).toContain('Added from a file or folder');
    expect(html).toContain('Full access');
    expect(html).toContain('data-plugin-page-remove');
    expect(html).not.toContain('github.com');
  });

  it('a plugin read from Git shows its address, branch and short commit as its source', () => {
    const html = view(undefined, mine({ id: 'com.example.mine', name: 'Mine', source: { kind: 'git', url: 'https://github.com/davide/mine', ref: 'main', commit } }), { status: 'none' });
    expect(html).toContain('github.com/davide/mine @ main · abcdef1');
    expect(html).toContain('From Git');
  });

  it('a stopped plugin says why and can not be installed, one that needs a newer app says so', () => {
    const stopped = view(plugin({ blocked: { id: 'nekko.ide', reason: 'Broken colours' } }), undefined);
    expect(stopped).toContain('Stopped by Nekko: Broken colours');
    expect(stopped).not.toContain('data-catalog-add');
    expect(view(plugin({ available: undefined }), undefined)).toContain('Needs a newer Nekko Agent (0.42.0 or later)');
  });

  it('has no card or border: the words sit on the page', () => {
    expect(view(plugin(), undefined)).not.toMatch(/border|card/);
  });
});
