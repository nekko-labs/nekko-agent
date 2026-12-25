import React, { useEffect, useState } from 'react';
import type { CatalogPlugin, InstalledPlugin, PluginCatalog } from '@nekko-agent/shared';
import { CubeIcon } from '../icons.js';
import { gitSourceWords, LevelWord } from './PluginWords.js';
import { CATEGORY, categoryOf, levelOf, nameOf, installsWords, newer, PluginPreview, publisherOf } from './PluginsBrowse.js';
import { PluginSlot } from '../mods/PluginSlot.js';
import { tx } from '../texts.js';

/*
 * A page for one plugin (#4827, design nekko-designs/plugins-settings-design-v2.html, frame 6).
 * What it adds is the engine's own list, in the consent sheet's words (`plugins:catalogInspect`).
 * Its install count is Nekko Cloud's (#4931), shown only when it is known.
 */

/** What the plugin adds, asks for and runs, as the engine words it. */
export interface PluginAdds { adds: string[]; asks: string[]; runs: string[] }
export type AddsState = { status: 'loading' } | { status: 'ready'; value: PluginAdds } | { status: 'failed'; reason: string } | { status: 'none' };

const openExternally = (url: string) => { void window.nekko.openPath(url)?.catch?.(() => {}); };
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Where a catalog plugin's files are on GitHub, at the commit the catalog pins. */
export function githubLinks(c: CatalogPlugin, commit: string, files: string[]) {
  const folder = c.source.path ? `/${encodePath(c.source.path)}` : '';
  const base = `https://github.com/${c.source.repo}`;
  const readme = files.find((f) => f.toLowerCase() === 'readme.md');
  return {
    files: `${base}/tree/${commit}${folder}`,
    readme: readme ? `${base}/blob/${commit}${folder}/${encodeURIComponent(readme)}` : undefined,
  };
}

export interface PluginPageViewProps {
  plugin: CatalogPlugin | undefined;
  /** The installed copy, if any. A plugin that is not in the catalog has only this. */
  installed: InstalledPlugin | undefined;
  adds: AddsState;
  busy: boolean;
  onBack: () => void;
  onAdd: (c: CatalogPlugin) => void;
  onRemove: (p: InstalledPlugin) => void;
  /** The picture on show; tests start on another one. */
  start?: number;
}

export function PluginPageView({ plugin: c, installed, adds, busy, onBack, onAdd, onRemove, start = 0 }: PluginPageViewProps) {
  const [shown, setShown] = useState(start);
  const release = c ? (c.available ? c.releases.find((r) => r.version === c.available!.version) : undefined) ?? c.releases[0] : undefined;
  const level = c ? levelOf(c) : installed?.level;
  const name = c ? nameOf(c) : installed?.name ?? '';
  const cat = c ? categoryOf(c) : undefined;
  const pictures = c ? [...new Set([c.preview, ...(c.screenshots ?? [])].filter((p): p is string => !!p))] : [];
  const picture = pictures[Math.min(shown, Math.max(0, pictures.length - 1))];
  const version = installed?.version ?? release?.version;
  const update = !!(c && installed && c.available && !c.blocked && newer(c.available.version, installed.version));
  const action = !c || c.blocked || !c.available ? null : !installed ? (level === 'style' && !c.community ? tx('Install') : tx('Review & install')) : update ? tx('Update') : null;
  const links = c && release ? githubLinks(c, release.commit, (release.files ?? []).map((f) => f.path)) : undefined;
  const Icon = cat ? CATEGORY[cat].Icon : CubeIcon;
  const git = installed?.source;
  const source = c ? (c.community ? tx('Community catalog') : tx("Nekko's catalog")) : git ? tx('From Git') : tx('Added from a file or folder');

  return (
    <div data-plugin-page={c?.id ?? installed?.id}>
      <button type="button" className="text-sm text-ink-soft transition-colors duration-(--dur-fast) hover:text-ink" onClick={onBack} data-plugin-back>‹ {tx('Plugins')}</button>
      <div className="mt-5 grid gap-10 md:grid-cols-[minmax(0,1fr)_240px]">
        <div className="min-w-0">
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center text-ink-soft"><Icon className="size-10" /></span>
            <div className="min-w-0 flex-1">
              <h3 className="text-xl font-semibold" data-plugin-page-name>{name}</h3>
              <div className="mt-(--q-tight) text-xs text-ink-faint">{[c ? publisherOf(c) : undefined, version, source, c ? installsWords(c) : undefined].filter(Boolean).join(' · ')}</div>
              {level && <div className="mt-(--q-tight) text-xs text-ink-faint"><LevelWord level={level} badge /></div>}
              {c?.blocked && <div className="mt-(--q-tight) text-xs text-danger-text" data-plugin-blocked>{tx('Stopped by Nekko: {reason}', { reason: c.blocked.reason })}</div>}
              {c && !c.available && !c.blocked && <div className="mt-(--q-tight) text-xs text-ink-faint">{release?.minimumNekko ? tx('Needs a newer Nekko Agent ({version} or later)', { version: release.minimumNekko }) : tx('Needs a newer Nekko Agent')}</div>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {installed && <button type="button" className="btn btn-quiet-danger" disabled={busy} onClick={() => onRemove(installed)} data-plugin-page-remove>{tx('Remove')}</button>}
              {c && action && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onAdd(c)} data-catalog-add>{action}</button>}
            </div>
          </div>
          {c?.description && <p className="mt-5 max-w-[620px] text-sm text-ink-soft" data-plugin-page-description>{c.description}</p>}
          {c && picture && (
            <div className="mt-5" data-plugin-pictures>
              <PluginPreview plugin={c} path={picture} wide />
              {pictures.length > 1 && (
                <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label={tx('Pictures')}>
                  {pictures.map((p, i) => (
                    <button key={p} type="button" aria-pressed={i === shown} aria-label={tx('Picture {n}', { n: i + 1 })} className={`w-[140px] rounded-md transition-shadow duration-(--dur-fast) ${i === shown ? 'ring-2 ring-accent' : 'opacity-80 hover:opacity-100'}`} onClick={() => setShown(i)} data-plugin-picture={i}>
                      <PluginPreview plugin={c} path={p} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {/* The plugin's own settings, when it has some and is on. */}
          {installed?.enabled && <PluginSlot slot="settings.section" plugin={installed.id} height={320} className="mt-(--q-section)" />}
          <Adds adds={adds} />
        </div>
        <aside className="min-w-0 md:pt-[68px]" data-plugin-info>
          <div className="mb-2 text-sm font-semibold text-ink">{tx('Info')}</div>
          <Kv label={tx('Version')} value={version} />
          {installed && update && c?.available && <Kv label={tx('Update')} value={c.available.version} />}
          {release?.minimumNekko && <Kv label={tx('Needs')} value={tx('Nekko Agent {version} or later', { version: release.minimumNekko })} />}
          {c?.license && <Kv label={tx('Licence')} value={c.license} />}
          {cat && <Kv label={tx('Category')} value={tx(CATEGORY[cat].label)} />}
          <Kv label={tx('Plugin ID')} value={c?.id ?? installed?.id} mono />
          <Kv label={tx('Source')} value={c && release ? <>{c.community ? tx('Community catalog') : tx("Nekko's catalog")}, <span className="font-mono">{release.commit.slice(0, 7)}</span></> : git ? <span className="font-mono break-all" data-plugin-source>{gitSourceWords(git)}</span> : source} />
          {(links || c?.homepage) && (
            <div className="mt-5">
              {links && <Link url={links.files} label={tx('Files on GitHub')} />}
              {links?.readme && <Link url={links.readme} label={tx('Read the README')} />}
              {c?.homepage && <Link url={c.homepage} label={tx('Homepage')} />}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Kv({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  if (value == null || value === '') return null;
  return (
    <div className="flex justify-between gap-3 py-1.5 text-xs">
      <span className="text-ink-faint">{label}</span>
      <span className={`min-w-0 text-right ${mono ? 'font-mono break-all' : ''}`}>{value}</span>
    </div>
  );
}

function Link({ url, label }: { url: string; label: string }) {
  return (
    <a href={url} className="block py-1.5 text-xs text-accent hover:underline" onClick={(e) => { e.preventDefault(); openExternally(url); }}>{label} ↗</a>
  );
}

function Adds({ adds }: { adds: AddsState }) {
  if (adds.status === 'none') return null;
  if (adds.status === 'loading') return <p className="mt-(--q-section) text-xs text-ink-faint" data-plugin-adds-loading>{tx('Reading what it adds…')}</p>;
  if (adds.status === 'failed') return <p className="mt-(--q-section) text-xs text-ink-faint" data-plugin-adds-failed>{tx("Couldn't read what it adds: {error}", { error: adds.reason })}</p>;
  const { adds: lines, asks, runs } = adds.value;
  const group = (title: string, items: string[], key: string) => items.length > 0 && (
    <section className="mt-(--q-section) first:mt-(--q-section)" data-plugin-adds={key}>
      <div className="mb-2 flex items-baseline gap-2"><h4 className="text-sm font-semibold text-ink">{title}</h4><span className="text-xs text-ink-faint">{items.length}</span></div>
      {items.map((x) => <div key={x} className="py-2 text-sm">{x}</div>)}
    </section>
  );
  return <>{group(tx('Adds to Nekko'), lines, 'adds')}{group(tx('Asks to'), asks, 'asks')}{group(tx('Runs'), runs, 'runs')}</>;
}

/** The page for `id`: finds the plugin, asks the engine what it adds and shows it. */
export function PluginPage({ id, catalog, plugins, busy, onBack, onAdd, onRemove }: {
  id: string; catalog: PluginCatalog | 'unavailable' | null; plugins: InstalledPlugin[] | null; busy: boolean;
  onBack: () => void; onAdd: (c: CatalogPlugin) => void; onRemove: (p: InstalledPlugin) => void;
}) {
  const plugin = catalog && catalog !== 'unavailable' ? catalog.catalog.plugins.find((c) => c.id === id) : undefined;
  const installed = plugins?.find((p) => p.id === id);
  const [adds, setAdds] = useState<AddsState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    setAdds({ status: 'loading' });
    const done = (s: AddsState) => { if (live) setAdds(s); };
    if (plugin && window.nekko.inspectCatalogPlugin) {
      window.nekko.inspectCatalogPlugin(id).then((i) => done({ status: 'ready', value: i.consent }), (e) => done({ status: 'failed', reason: (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').split('\n')[0]! }));
    } else if (!plugin && installed && window.nekko.pluginContributions) {
      // Not in the catalog: what the engine says it adds now.
      window.nekko.pluginContributions().then((c) => {
        const mine = c.items.filter((x) => x.from.plugin === id).map((x) => `${x.kind}: ${x.label ?? x.part}`);
        done(mine.length ? { status: 'ready', value: { adds: mine, asks: [], runs: [] } } : { status: 'none' });
      }, () => done({ status: 'none' }));
    } else done({ status: 'none' });
    return () => { live = false; };
    // Re-read when the catalog's newest release for this plugin changes, not on every poll.
  }, [id, !!plugin, plugin?.available?.version, !!installed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!plugin && !installed) {
    return (
      <div>
        <button type="button" className="text-sm text-ink-soft hover:text-ink" onClick={onBack} data-plugin-back>‹ {tx('Plugins')}</button>
        <p className="mt-(--q-group) text-xs text-ink-faint" data-plugin-page-missing>{tx('This plugin is not listed any more.')}</p>
      </div>
    );
  }
  return <PluginPageView plugin={plugin} installed={installed} adds={adds} busy={busy} onBack={onBack} onAdd={onAdd} onRemove={onRemove} />;
}
