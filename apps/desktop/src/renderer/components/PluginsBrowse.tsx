import React, { useEffect, useMemo, useState } from 'react';
import { PLUGIN_CATEGORIES, isMarketSkillPlugin, type CatalogPlugin, type InstalledPlugin, type PluginCatalog, type PluginCategory, type PluginLevel } from '@nekko-agent/shared';
import { CheckIcon, CubeIcon, DocTextIcon, GlobeIcon, LayoutIcon, PanelIcon, PlugIcon, SearchIcon, SunIcon } from '../icons.js';
import { QuietTabs, Row } from './primitives/Quiet.js';
import { Toggle } from './primitives/Toggle.js';
import { useStore } from '../store.js';
import { agoLabel } from './git/gitScope.js';
import { ConnectorWords, LevelWord, gitSourceWords } from './PluginWords.js';

/*
 * Settings › Plugins, the browse page (#4826, design nekko-designs/plugins-settings-design-v2.html,
 * frames 1, 2, 3, 7 and 8). One page for Nekko's catalog and what is installed. The words are the
 * engine's (`plugins:catalog`, `plugins:list`); this file only arranges them. No cards: a plugin's
 * picture is an object, its words sit on the page. No install counts: nothing counts installs.
 */

export const CATEGORY: Record<PluginCategory, { label: string; one: string; many: string; Icon: (p: { className?: string }) => React.ReactElement }> = {
  themes: { label: 'Themes', one: 'theme', many: 'themes', Icon: SunIcon },
  languages: { label: 'Languages', one: 'language', many: 'languages', Icon: GlobeIcon },
  panels: { label: 'Panels & commands', one: 'panel or command', many: 'panels and commands', Icon: PanelIcon },
  skills: { label: 'Skills', one: 'skill', many: 'skills', Icon: DocTextIcon },
  connectors: { label: 'Connectors', one: 'connector', many: 'connectors', Icon: PlugIcon },
  layouts: { label: 'Layouts', one: 'layout', many: 'layouts', Icon: LayoutIcon },
};
const isCategory = (c: string): c is PluginCategory => (PLUGIN_CATEGORIES as readonly string[]).includes(c);

/** A version as numbers, to tell an update from what is installed. */
export const newer = (a: string, b: string) => {
  const n = (v: string) => v.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** The plugin's name as people know it: the release's, else its id. */
export const nameOf = (c: CatalogPlugin) => c.releases[0]?.name ?? c.id;
/** Who made it: Nekko's own account reads as "Nekko Labs", anyone else by their account name. */
export const publisherOf = (c: CatalogPlugin) => {
  const owner = c.source.repo.split('/')[0] ?? '';
  return owner.toLowerCase() === 'nekko-labs' ? 'Nekko Labs' : owner;
};
/** The level the release this app installs has, else the newest one's. */
export const levelOf = (c: CatalogPlugin): PluginLevel | undefined => (c.available ?? c.releases[0])?.level;
/** The first of its categories that gets a tab; the others are kept but not shown. */
export const categoryOf = (c: CatalogPlugin): PluginCategory | undefined => c.categories.find(isCategory);

/** What the person typed, found in the name, the description or the publisher. */
export const matchesQuery = (c: CatalogPlugin, query: string) => {
  const q = query.trim().toLowerCase();
  return !q || [nameOf(c), c.description ?? '', publisherOf(c)].some((s) => s.toLowerCase().includes(q));
};

/** The Featured row: Nekko's picks (`featured`, official catalog only), one per category, in the tabs' order. */
export const featuredPicks = (plugins: CatalogPlugin[]): CatalogPlugin[] =>
  PLUGIN_CATEGORIES.flatMap((cat) => plugins.filter((c) => c.featured && categoryOf(c) === cat).slice(0, 1));

/** Newly added: the newest `added` dates first. Plugins that say no date are not new. */
export const newlyAdded = (plugins: CatalogPlugin[], limit = 8): CatalogPlugin[] =>
  plugins
    .filter((c) => c.added && !Number.isNaN(Date.parse(c.added)))
    .sort((a, b) => Date.parse(b.added!) - Date.parse(a.added!))
    .slice(0, limit);

/** "Added today", "Added 2 days ago", "Added last week", then the date. */
export const addedWords = (added: string, now = Date.now()) => {
  const days = Math.floor((now - Date.parse(added)) / 86_400_000);
  if (days <= 0) return 'Added today';
  if (days === 1) return 'Added yesterday';
  if (days < 7) return `Added ${days} days ago`;
  if (days < 14) return 'Added last week';
  if (days < 60) return `Added ${Math.floor(days / 7)} weeks ago`;
  return `Added ${new Date(added).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`;
};

/** What a check just found, against the list from before it: new plugins, and updates to installed ones. */
export const catalogNews = (before: CatalogPlugin[], after: CatalogPlugin[]): string => {
  const had = new Map(before.map((c) => [c.id, c.available?.version]));
  const added = after.filter((c) => !had.has(c.id)).length;
  const updates = after.filter((c) => c.installed != null && c.available && !c.blocked && newer(c.available.version, c.installed) && had.get(c.id) !== c.available.version).length;
  const words = [added && `${added} new ${added === 1 ? 'plugin' : 'plugins'}`, updates && `${updates} ${updates === 1 ? 'update' : 'updates'}`].filter(Boolean);
  return words.length > 0 ? `Found ${words.join(' and ')}.` : 'Nothing new.';
};

// A picture's data URL, asked of the engine once per plugin and file. A failure is not kept, so the next look asks again.
const pictures = new Map<string, Promise<string | null>>();
export function catalogPicture(id: string, path: string): Promise<string | null> {
  const key = `${id}\n${path}`;
  let known = pictures.get(key);
  if (!known) {
    known = (window.nekko.pluginCatalogImage?.(id, path) ?? Promise.resolve(null)).then((i) => i?.dataUrl ?? null, () => null).then((url) => {
      if (!url) pictures.delete(key);
      return url;
    });
    pictures.set(key, known);
  }
  return known;
}

/** The plugin's own picture (its `preview`, or another listed `path`), or a quiet mark while it loads and when it has none. */
export function PluginPreview({ plugin, thumb = false, path: picked, wide = false }: { plugin: CatalogPlugin | undefined; thumb?: boolean; path?: string; wide?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const path = picked ?? plugin?.preview;
  const id = plugin?.id;
  useEffect(() => {
    setSrc(null);
    if (!id || !path) return;
    let live = true;
    void catalogPicture(id, path).then((url) => { if (live) setSrc(url); });
    return () => { live = false; };
  }, [id, path]);
  const Icon = (plugin && categoryOf(plugin) ? CATEGORY[categoryOf(plugin)!].Icon : CubeIcon);
  return (
    <div className={`relative overflow-hidden bg-surface-2 ${wide ? 'aspect-video' : 'aspect-[16/10]'} ${thumb ? 'w-14 rounded-md' : 'w-full rounded-xl'}`} data-plugin-preview={src ? 'picture' : 'mark'}>
      {src
        ? <img src={src} alt="" className="fade-in h-full w-full object-cover" draggable={false} />
        : <span className="grid h-full w-full place-items-center text-ink-faint"><Icon className={thumb ? 'size-4' : 'size-8'} /></span>}
    </div>
  );
}

type Tab = 'all' | 'installed' | 'notInstalled';

export interface PluginsBrowseProps {
  plugins: InstalledPlugin[] | null;
  catalog: PluginCatalog | 'unavailable' | null;
  busy: boolean;
  /** Install (Style) or open the consent sheet (Mod, Full access), or update. */
  onAdd: (c: CatalogPlugin) => void;
  onRefresh: () => void;
  /** A check of the catalog is running, and what the last one the person asked for found (#4993). */
  checking?: boolean;
  news?: string;
  onToggle: (p: InstalledPlugin, enabled: boolean) => void;
  onRemove: (p: InstalledPlugin) => void;
  /** Opens a plugin's page (#4827). */
  onOpen?: (id: string) => void;
  /** Where the page starts (tests; the page opens on All with nothing typed). */
  start?: { tab?: Tab; query?: string; category?: PluginCategory };
  /** On the Plugins page (#5461), whose own list picks the group: one group, or all of them. No category row. */
  section?: 'all' | PluginCategory;
}

export function PluginsBrowse({ plugins, catalog, busy, onAdd, onRefresh, checking = false, news = '', onToggle, onRemove, onOpen, start, section }: PluginsBrowseProps) {
  const [tab, setTab] = useState<Tab>(start?.tab ?? 'all');
  const [query, setQuery] = useState(start?.query ?? '');
  const [picked, setCategory] = useState<PluginCategory | null>(start?.category ?? null);
  const category = section && section !== 'all' ? section : picked;
  const listed = catalog && catalog !== 'unavailable' ? catalog.catalog.plugins : [];
  // A Marketplace skill is a plugin too, but shows with the skills (#5462): here they are one line.
  const installed = (plugins ?? []).filter((p) => !isMarketSkillPlugin(p.id));
  const skills = (plugins ?? []).length - installed.length;
  const inCatalog = (id: string) => listed.find((c) => c.id === id);
  const isInstalled = (c: CatalogPlugin) => c.installed != null || installed.some((p) => p.id === c.id);
  const asking = query.trim() !== '' || category != null;

  const visible = useMemo(() => listed.filter((c) => (!category || c.categories.includes(category)) && matchesQuery(c, query)), [listed, category, query]);
  const notInstalled = visible.filter((c) => !isInstalled(c));
  const installedRows = installed.filter((p) => {
    const c = inCatalog(p.id);
    // A plugin that is not in the catalog has no category: choosing one leaves it out.
    if (category && !c?.categories.includes(category)) return false;
    return c ? matchesQuery(c, query) : !query.trim() || `${p.name} ${p.id}`.toLowerCase().includes(query.trim().toLowerCase());
  });

  const counts = installed.length;
  const tabs = [
    { value: 'all' as const, label: 'All' },
    { value: 'installed' as const, label: 'Installed', hint: counts > 0 ? String(counts) : undefined },
    { value: 'notInstalled' as const, label: 'Not installed' },
  ];

  const offline = catalog && catalog !== 'unavailable' && catalog.error;
  const sentence = (n: number) => category
    ? `${n} ${n === 1 ? CATEGORY[category].one : CATEGORY[category].many}`
    : `${n} ${n === 1 ? 'plugin' : 'plugins'}`;

  let body: React.ReactNode;
  if (tab === 'installed') {
    body = plugins && installedRows.length > 0
      ? (
        <div className="-mx-3 mt-(--q-heading)" data-plugins-list>
          {installedRows.map((p) => {
            const c = inCatalog(p.id);
            const update = c?.available && !c.blocked && newer(c.available.version, p.version) ? c : undefined;
            return (
              <Row
                key={p.id}
                stacked
                data-plugin={p.id}
                onClick={onOpen ? () => onOpen(p.id) : undefined}
                leading={<span className="pr-3"><PluginPreview plugin={c} thumb /></span>}
                title={p.name || p.id}
                detail={
                  <span className="inline-flex flex-wrap items-center gap-x-2">
                    {p.showsLevel !== false && <LevelWord level={p.level} />}
                    <ConnectorWords connectors={p.connectors} />
                    <span>· {p.version}</span>
                    <span>· {p.source ? <>From <span className="font-mono" data-plugin-source>{gitSourceWords(p.source)}</span></> : c ? "From Nekko's catalog" : 'Added from a file or folder'}</span>
                    {p.verified && <span className="text-info-text">· Verified by Nekko</span>}
                    {update && <span className="text-info-text" data-plugin-update-available>· {update.available!.version} available</span>}
                    {p.blocked && <span className="text-danger-text" data-plugin-blocked>· Stopped by Nekko: {p.blocked.reason}</span>}
                  </span>
                }
                trailing={
                  <span className="flex items-center gap-4 pr-3">
                    {update && <button type="button" className="btn" disabled={busy} onClick={() => onAdd(update)} data-catalog-add>Update</button>}
                    <button type="button" className="text-xs text-danger-text opacity-0 transition-opacity duration-(--dur-fast) group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100" onClick={() => onRemove(p)}>Remove</button>
                    <Toggle value={p.enabled} label={`${p.name} on`} onChange={(v) => onToggle(p, v)} />
                  </span>
                }
              />
            );
          })}
        </div>
      )
      : plugins && (
        <p className="mt-(--q-group) text-xs text-ink-faint" data-plugins-empty>
          {asking ? 'No installed plugin matches.' : 'No plugins installed yet. Browse All, or add one with Add plugin.'}
        </p>
      );
  } else {
    const list = tab === 'notInstalled' ? notInstalled : visible;
    const featured = !asking && tab === 'all' ? featuredPicks(listed) : [];
    const fresh = !asking && tab === 'all' ? newlyAdded(listed) : [];
    const rows = !asking && tab === 'all' && (featured.length > 0 || fresh.length > 0);
    body = (
      <>
        {rows && featured.length > 0 && (
          <Section title="Featured" meta="Picked by Nekko, one per category">
            <Grid>{featured.map((c) => <Tile key={c.id} plugin={c} installed={isInstalled(c)} busy={busy} onAdd={onAdd} onOpen={onOpen} />)}</Grid>
          </Section>
        )}
        {rows && fresh.length > 0 && (
          <Section title="Newly added">
            <Grid>{fresh.map((c) => <Tile key={c.id} plugin={c} installed={isInstalled(c)} busy={busy} onAdd={onAdd} onOpen={onOpen} fresh />)}</Grid>
          </Section>
        )}
        {!rows && list.length > 0 && (
          <Section title={sentence(list.length)} meta={category === 'themes' ? 'Your own themes are in Look and layout' : undefined}>
            <Grid>{list.map((c) => <Tile key={c.id} plugin={c} installed={isInstalled(c)} busy={busy} onAdd={onAdd} onOpen={onOpen} />)}</Grid>
          </Section>
        )}
        {!rows && list.length === 0 && catalog && catalog !== 'unavailable' && (
          <p className="mt-(--q-group) text-xs text-ink-faint" data-catalog-empty>
            {query.trim()
              ? `Nothing matches "${query.trim()}".`
              : category && tab === 'notInstalled' && visible.length > 0
                ? `Every ${CATEGORY[category].one} is installed.`
                : category
                  ? <>No {CATEGORY[category].many} yet.{TEMPLATE[category] && <> Make one with <code className="font-mono">nekko-agent plugin create --template {TEMPLATE[category]}</code>.</>}</>
                  : tab === 'notInstalled' && listed.length > 0
                    ? 'Every plugin from Nekko is installed.'
                    : 'No plugins from Nekko yet. They will show here.'}
          </p>
        )}
      </>
    );
  }

  const skillsLine = tab === 'installed' && !asking && skills > 0 && (
    <button type="button" className="mt-(--q-group) block text-sm text-accent" onClick={() => useStore.getState().openSkillsPage()} data-market-skills>
      {skills} {skills === 1 ? 'skill' : 'skills'} from the Marketplace, in Skills
    </button>
  );

  return (
    <div data-plugins-browse>
      <div className="mt-(--q-group) flex min-w-0 flex-wrap items-center gap-4">
        {(!section || section === 'all') && <QuietTabs label="Show" items={tabs} value={tab} onChange={setTab} />}
        <label className="relative min-w-[200px] flex-1">
          <span className="sr-only">Search plugins</span>
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint" />
          <input type="search" className="quiet-field py-1.5 pl-9 text-sm" placeholder="Search plugins" value={query} onChange={(e) => setQuery(e.target.value)} data-plugins-search />
        </label>
      </div>
      {!section && <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm" role="group" aria-label="Category" data-plugin-categories>
        {PLUGIN_CATEGORIES.map((cat) => {
          const { label, Icon } = CATEGORY[cat];
          const on = category === cat;
          return (
            <button key={cat} type="button" aria-pressed={on} className={`inline-flex items-center gap-1.5 py-1 transition-colors duration-(--dur-fast) ${on ? 'text-accent' : 'text-ink-soft hover:text-ink'}`} onClick={() => setCategory(on ? null : cat)} data-plugin-category={cat}>
              <Icon className="size-4" />
              {label}
              {on && <CheckIcon className="size-3" />}
            </button>
          );
        })}
      </div>}
      {catalog === 'unavailable' && (
        <p className="mt-(--q-group) text-xs text-ink-faint" data-catalog-offline>
          Nekko's catalog can't be reached now. <button type="button" className="text-accent" disabled={busy || checking} onClick={onRefresh} data-catalog-refresh>{checking ? 'Checking…' : 'Check again'}</button>
        </p>
      )}
      {offline && (
        <p className="mt-(--q-group) text-xs text-ink-faint" data-catalog-offline>
          Showing the list from {new Date((catalog as PluginCatalog).fetchedAt).toLocaleString()}: Nekko's catalog can't be reached now. <button type="button" className="text-accent" disabled={busy || checking} onClick={onRefresh} data-catalog-refresh>{checking ? 'Checking…' : 'Check again'}</button>
        </p>
      )}
      {catalog && catalog !== 'unavailable' && !offline && <CatalogCheck at={catalog.fetchedAt} checking={checking} news={news} onCheck={onRefresh} />}
      {!(skillsLine && installed.length === 0) && body}
      {skillsLine}
    </div>
  );
}

/** When Nekko's list was last read, and a way to read it now: the kept copy can be hours old (#4993). */
function CatalogCheck({ at, checking, news, onCheck }: { at: number; checking: boolean; news: string; onCheck: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, [at]);
  return (
    <p className="mt-3 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-faint" data-catalog-check>
      <span role="status">{checking ? "Checking Nekko's catalog…" : `Checked ${agoLabel(at, now)}.${news ? ` ${news}` : ''}`}</span>
      {!checking && <button type="button" className="text-accent hover:underline" onClick={onCheck} data-catalog-refresh>Check for updates</button>}
    </p>
  );
}

/** The starting folder a category is made from: `nekko-agent plugin create --template`. */
const TEMPLATE: Partial<Record<PluginCategory, string>> = { themes: 'theme', panels: 'panel', skills: 'skills', connectors: 'mcp', layouts: 'layout' };

function Section({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <section className="mt-(--q-section)">
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {meta && <span className="text-xs text-ink-faint">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }} data-plugin-grid>{children}</div>;
}

/** One plugin in the grid: its picture, then its words on the page, then what to do. */
export function Tile({ plugin: c, installed, busy, onAdd, onOpen, fresh = false }: { plugin: CatalogPlugin; installed: boolean; busy: boolean; onAdd: (c: CatalogPlugin) => void; onOpen?: (id: string) => void; fresh?: boolean }) {
  const level = levelOf(c);
  const cat = categoryOf(c);
  const update = installed && c.available && c.installed != null && newer(c.available.version, c.installed);
  const label = !installed ? (level === 'style' ? 'Install' : 'Review & install') : update ? 'Update' : null;
  const action = c.blocked || !c.available ? null : label;
  return (
    <div className="min-w-0" data-catalog-plugin={c.id}>
      {onOpen
        ? <button type="button" className="block w-full text-left transition-opacity duration-(--dur-fast) hover:opacity-90" aria-label={`Open ${nameOf(c)}`} onClick={() => onOpen(c.id)} data-tile-open><PluginPreview plugin={c} /></button>
        : <PluginPreview plugin={c} />}
      <div className="mt-3 truncate text-sm font-medium" data-tile-name>{onOpen ? <button type="button" className="max-w-full truncate hover:underline" onClick={() => onOpen(c.id)}>{nameOf(c)}</button> : nameOf(c)}</div>
      <div className="mt-(--q-tight) flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-ink-faint">
        <span className="truncate">{publisherOf(c)}</span>
        <span>·</span>
        {fresh && c.added ? <span>{addedWords(c.added)}</span> : level && <LevelWord level={level} />}
      </div>
      {c.description && <p className="mt-(--q-tight) line-clamp-2 text-xs text-ink-soft">{c.description}</p>}
      <div className="mt-3 flex min-h-7 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-ink-faint">{fresh ? (level && <LevelWord level={level} />) : cat ? (cat === 'panels' ? 'Panels' : CATEGORY[cat].label) : ''}</span>
        {c.blocked
          ? <span className="text-xs text-danger-text">Stopped by Nekko</span>
          : !c.available
            ? <span className="text-xs text-ink-faint">Needs a newer Nekko Agent</span>
            : action
              ? <button type="button" className="btn shrink-0" disabled={busy} onClick={() => onAdd(c)} data-catalog-add>{action}</button>
              : <span className="inline-flex items-center gap-1 text-xs text-ink-faint" data-catalog-installed><CheckIcon className="size-3 text-success" />Installed</span>}
      </div>
    </div>
  );
}
