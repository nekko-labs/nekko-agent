import React, { useCallback, useEffect, useRef, useState } from 'react';
import { pluginThemePresets, type CatalogInspection, type CatalogPlugin, type GitInspection, type ClaudeCodePlugin, type InstalledPlugin, type PluginCatalog, type PluginCategory, type PluginConnectorSummary, type PluginInspection, type PluginLevel, type PluginPackageRef } from '@nekko-agent/shared';
import { Modal } from './primitives/Modal.js';
import { AddPluginMenu, type AddKind } from './AddPluginMenu.js';
import { Row } from './primitives/Quiet.js';
import { ConnectorWords, LevelWord, gitSourceWords } from './PluginWords.js';
import { ThemeGallery, ThemeModeControl } from './ThemeGallery.js';
import { LanguageGallery } from './LanguageGallery.js';
import { LayoutGallery } from './LayoutGallery.js';
import { languagePatch } from '../i18n.js';
import { saveSettings } from '../settingsIndex.js';
import { resolveThemeAppearance, themePalettePatch } from '../themeMode.js';
import { catalogNews, CATEGORY, newer, PluginsBrowse, Tile } from './PluginsBrowse.js';
import { PluginPage } from './PluginPage.js';
import { SettingsSection } from './SettingsSection.js';
import { useStore } from '../store.js';
import { canRunTools, PluginToolFolders } from './PluginToolAccess.js';
import { applyExportedTheme } from './StyleExport.js';
import { tx, useTexts } from '../texts.js';

/*
 * What the Plugins page shows (#4326, #5784, decision 0157, designs nekko-designs/plugins-settings-design.html and -v2.html: the browse page, #4826).
 * The engine owns plugins: this page keeps no plugin state of its own and only
 * shows what `plugins:*` answers, so it could manage another engine's plugins too.
 */

export { ConnectorWords, LevelWord };

const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast(kind, message);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** A picked file as the engine wants it: its bytes, base64. */
export async function fileToPackage(file: File): Promise<PluginPackageRef> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: btoa(binary) };
}

/** Where an install comes from: a package (a file, a folder), or Nekko's catalog by id (#4339). */
type Source = { pkg: PluginPackageRef } | { catalog: string } | { git: { url: string; ref?: string } };

type Sheet =
  | { kind: 'consent'; source: Source; inspection: PluginInspection }
  | { kind: 'git'; error?: string }
  | { kind: 'failed'; reasons: string[] }
  | { kind: 'remove'; plugin: InstalledPlugin };

/** Puts on a theme the plugin just brought: the one for the mode in use, else its first. False when it brings none. */
async function wearTheme(plugin: string): Promise<boolean> {
  await useStore.getState().loadPluginThemes();
  const mine = pluginThemePresets().filter((p) => p.plugin?.id === plugin);
  const settings = useStore.getState().settings;
  if (!mine.length || !settings) return false;
  const dark = !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const { mode } = resolveThemeAppearance(settings, dark);
  await saveSettings(themePalettePatch(settings, (mine.find((p) => p.mode === mode) ?? mine[0]).id, dark));
  return true;
}

/** Switches the app to the language the plugin just brought. Its name, or nothing when it brings none. */
async function speakLanguage(plugin: string): Promise<string | undefined> {
  const { items } = await window.nekko.pluginContributions();
  const mine = items.find((i) => i.kind === 'language' && i.from.plugin === plugin);
  if (!mine) return undefined;
  await useStore.getState().loadLanguagePacks();
  await saveSettings(languagePatch(mine.part));
  return mine.label ?? mine.part;
}

/** How old the kept catalog may be when the page opens before it is read again. */
const RECENT_MS = 15 * 60_000;

/** `section` (#5461): the Plugins page shows one group, or all of them, under its own heading; `actions` sit beside it. */
export function PluginsSettings({ section = 'all', actions }: { section?: 'all' | PluginCategory; actions?: React.ReactNode } = {}) {
  useTexts();
  const [plugins, setPlugins] = useState<InstalledPlugin[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [claude, setClaude] = useState<ClaudeCodePlugin[]>([]);
  const [catalog, setCatalog] = useState<PluginCatalog | 'unavailable' | null>(null);
  // The plugin whose page is open (#4827); none shows the browse page.
  const [openId, setOpenId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const settings = useStore((s) => s.settings);
  const installedFirst = useStore((s) => s.pluginsInstalled);
  // Themes, Layouts and Languages: the catalog's of that kind that are not here yet.
  const notHere = catalog && catalog !== 'unavailable' && section !== 'all'
    ? catalog.catalog.plugins.filter((c) => c.categories.includes(section) && c.installed == null && !plugins?.some((p) => p.id === c.id))
    : [];


  const [checking, setChecking] = useState(false);
  const [news, setNews] = useState('');

  /** Reads Nekko's catalog: the engine's kept copy, or with `refresh` the list as it is now. */
  const loadCatalog = useCallback(async (refresh: boolean): Promise<PluginCatalog | null> => {
    if (!window.nekko.pluginCatalog) { setCatalog('unavailable'); return null; }
    if (refresh) setChecking(true);
    try {
      const got = await window.nekko.pluginCatalog(refresh);
      setCatalog(got);
      return got;
    } catch { setCatalog('unavailable'); return null; } finally { if (refresh) setChecking(false); }
  }, []);
  /** Check for updates (#4993): says what it found. */
  const checkCatalog = async () => {
    const before = catalog && catalog !== 'unavailable' ? catalog.catalog.plugins : [];
    setNews('');
    const got = await loadCatalog(true);
    if (got && !got.error) setNews(catalogNews(before, got.catalog.plugins));
  };

  const load = useCallback(async () => {
    try { setPlugins(await window.nekko.listPlugins()); setLoadError(''); } catch (e) { setLoadError(errorText(e)); }
    // Claude Code plugins on this computer, to add (#4331). An engine without the channel lists none.
    try { setClaude((await window.nekko.claudeCodePlugins?.()) ?? []); } catch { setClaude([]); }
    // Nekko's catalog (#4339): a copy up to 6 hours old, fetched again when older. An engine without it lists none.
    // The copy shows at once; when it isn't recent, the list is read again behind it (#4993).
    void loadCatalog(false).then((kept) => {
      if (!kept || kept.error || Date.now() - kept.fetchedAt <= RECENT_MS) return;
      setNews('');
      void loadCatalog(true);
    });
    // What the plugins add follows at once: their themes join the picker, or leave it.
    void useStore.getState().loadPluginThemes?.();
    void useStore.getState().loadPluginSurfaces?.();
    void useStore.getState().refreshSkills?.();
  }, [loadCatalog]);
  useEffect(() => { void load(); }, [load]);
  // Installed or changed elsewhere (the CLI, another window): the list follows.
  useEffect(() => window.nekko.onPluginsChanged?.(() => {
    void window.nekko.listPlugins().then(setPlugins, () => {});
  }), []);

  const install = async (source: Source, approve?: string) => {
    setBusy(true);
    try {
      const out = 'pkg' in source
        ? await window.nekko.installPlugin(source.pkg, approve)
        : 'git' in source
          ? await window.nekko.installGitPlugin!(source.git.url, source.git.ref, approve)
          : await window.nekko.installCatalogPlugin!(source.catalog, approve);
      if (out.status === 'needsApproval') { setSheet({ kind: 'consent', source, inspection: out.inspection }); return; }
      setSheet(null);
      const p = out.plugin;
      // Your own export brings your look back: its theme becomes the one in use.
      const themed = out.status !== 'unchanged' && (await applyExportedTheme(p).catch(() => false) || (section === 'themes' && out.status === 'installed' && await wearTheme(p.id)));
      const spoken = section === 'languages' && out.status === 'installed' ? await speakLanguage(p.id).catch(() => undefined) : undefined;
      toast('success', spoken ? tx('Installed {name}. Nekko is in {language} now.', { name: p.name, language: spoken }) : out.status === 'updated' ? tx('Updated {name} to {version}.', { name: p.name, version: p.version }) : out.status === 'unchanged' ? tx('{name} {version} is already installed.', { name: p.name, version: p.version }) : themed ? tx('Installed {name} and switched to its theme.', { name: p.name }) : tx('Installed {name}.', { name: p.name }));
      await load();
    } catch (e) {
      setSheet({ kind: 'failed', reasons: errorText(e).split('\n') });
    } finally { setBusy(false); }
  };

  /** Inspect, then the consent sheet, or install at once when nothing new is asked. */
  const offer = async (pkg: PluginPackageRef) => {
    const inspection = await window.nekko.inspectPlugin(pkg);
    if (inspection.needsApproval) setSheet({ kind: 'consent', source: { pkg }, inspection });
    else await install({ pkg });
  };

  /**
   * A plugin from Nekko's catalog: its files are fetched and checked first. A Style plugin that adds
   * nothing but looks and asks for nothing installs at once (its button says Install); anything else
   * shows the consent sheet (its button says Review & install).
   */
  const addFromCatalog = async (c: CatalogPlugin) => {
    setBusy(true);
    try {
      const inspection = await window.nekko.inspectCatalogPlugin!(c.id);
      const quiet = !c.community && inspection.manifest.level === 'style' && inspection.connectors.length === 0 && inspection.consent.asks.length === 0 && inspection.consent.runs.length === 0 && !inspection.consent.prompts?.length && !inspection.imported;
      if (inspection.needsApproval && !quiet) setSheet({ kind: 'consent', source: { catalog: c.id }, inspection });
      else await install({ catalog: c.id }, quiet ? inspection.fingerprint : undefined);
    } catch (e) { setSheet({ kind: 'failed', reasons: errorText(e).split('\n') }); } finally { setBusy(false); }
  };

  const addClaude = async (c: ClaudeCodePlugin) => {
    setBusy(true);
    try { await offer({ path: c.path, marketplace: c.marketplace }); } catch (e) { setSheet({ kind: 'failed', reasons: errorText(e).split('\n') }); } finally { setBusy(false); }
  };

  /** A file or a folder on this computer: inspect, then the consent sheet, or install at once when nothing new is asked. */
  const addLocal = async (pkg: PluginPackageRef) => {
    setBusy(true);
    try { await offer(pkg); } catch (e) { setSheet({ kind: 'failed', reasons: errorText(e).split('\n') }); } finally { setBusy(false); }
  };

  const picked = async (file: File | undefined) => {
    if (!file) return;
    try { await addLocal(await fileToPackage(file)); } catch (e) { setSheet({ kind: 'failed', reasons: errorText(e).split('\n') }); } finally { if (fileInput.current) fileInput.current.value = ''; }
  };

  /** From a folder: the native folder picker, then the folder installs as `{ path }`. */
  const addFolder = async () => {
    let dir: string | null = null;
    try { dir = await window.nekko.pickFolder(); } catch (e) { toast('error', errorText(e)); return; }
    if (dir) await addLocal({ path: dir });
  };

  /** From a Git URL: the engine reads the repository, then the consent sheet. Its errors stay in the sheet, in its words. */
  const addGit = async (url: string, ref?: string) => {
    setBusy(true);
    try {
      const inspection = await window.nekko.inspectGitPlugin!(url, ref);
      const source: Source = { git: { url, ...(ref ? { ref } : {}) } };
      if (inspection.needsApproval) setSheet({ kind: 'consent', source, inspection });
      else await install(source);
    } catch (e) { setSheet({ kind: 'git', error: errorText(e) }); } finally { setBusy(false); }
  };

  // A way in is offered only when the bridge has what it needs (an older preload or another engine may not).
  const nekko = window.nekko;
  const kinds: AddKind[] = [
    ...(typeof nekko.pickFolder === 'function' ? ['folder' as const] : []),
    ...(typeof nekko.inspectGitPlugin === 'function' && typeof nekko.installGitPlugin === 'function' ? ['git' as const] : []),
    'file',
  ];
  const addFrom = (kind: AddKind) => {
    if (kind === 'file') fileInput.current?.click();
    else if (kind === 'folder') void addFolder();
    else setSheet({ kind: 'git' });
  };

  const setEnabled = async (p: InstalledPlugin, enabled: boolean) => {
    setPlugins((list) => list?.map((x) => (x.id === p.id ? { ...x, enabled } : x)) ?? list);
    try { await window.nekko.setPluginEnabled(p.id, enabled); } catch (e) { toast('error', enabled ? tx('Could not turn {name} on: {error}', { name: p.name, error: errorText(e) }) : tx('Could not turn {name} off: {error}', { name: p.name, error: errorText(e) })); }
    await load();
  };

  const remove = async (p: InstalledPlugin) => {
    setBusy(true);
    try { await window.nekko.removePlugin(p.id); setSheet(null); toast('success', tx('Removed {name}.', { name: p.name })); await load(); } catch (e) { toast('error', tx('Could not remove {name}: {error}', { name: p.name, error: errorText(e) })); } finally { setBusy(false); }
  };

  // One group's page is only that group; what goes with every plugin is on All.
  const everything = section === 'all';
  return (<>
    <section id="plugins-browse" aria-label={tx('Plugins')} className="min-w-0" data-plugin-catalog>
      <div className={`flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 ${openId ? 'hidden' : ''}`}>
        <h2 className="min-w-0 flex-1 text-xl font-semibold">{section === 'all' ? tx('All plugins') : tx(CATEGORY[section].label)}</h2>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          {actions}
          {section === 'themes' && settings && <ThemeModeControl settings={settings} update={(patch) => void saveSettings(patch)} />}
<AddPluginMenu kinds={kinds} busy={busy} onPick={addFrom} />
        </div>
      </div>
      <input ref={fileInput} type="file" accept=".nekko,.zip" className="hidden" aria-hidden tabIndex={-1} onChange={(e) => void picked(e.target.files?.[0])} data-plugin-file />
      {loadError && <p className="mt-(--q-group) text-xs text-danger-text">{tx('Plugins could not be listed: {error}', { error: loadError })}</p>}
      {openId
        ? <PluginPage id={openId} catalog={catalog} plugins={plugins} busy={busy} onBack={() => setOpenId(null)} onAdd={(c) => void addFromCatalog(c)} onRemove={(p) => setSheet({ kind: 'remove', plugin: p })} />
        : section === 'themes' && settings ? <ThemeGallery settings={settings} update={(patch) => void saveSettings(patch)} catalog={notHere} onManage={() => useStore.getState().openPlugins('installed')}
            more={(c) => <Tile key={c.id} plugin={c} installed={false} busy={busy} onAdd={(x) => void addFromCatalog(x)} onOpen={setOpenId} />} />
        : section === 'layouts' ? <LayoutGallery catalog={notHere} more={(c) => <Tile key={c.id} plugin={c} installed={false} busy={busy} onAdd={(x) => void addFromCatalog(x)} onOpen={setOpenId} />} />
        : section === 'languages' ? <LanguageGallery catalog={notHere} more={(c) => <Tile key={c.id} plugin={c} installed={false} busy={busy} onAdd={(x) => void addFromCatalog(x)} onOpen={setOpenId} />} />
        : (<PluginsBrowse
            plugins={plugins}
            catalog={catalog}
            busy={busy}
            onAdd={(c) => void addFromCatalog(c)}
            onRefresh={() => void checkCatalog()}
            checking={checking}
            news={news}
            onToggle={(p, enabled) => void setEnabled(p, enabled)}
            onRemove={(p) => setSheet({ kind: 'remove', plugin: p })}
            onOpen={setOpenId}
            section={section}
            start={installedFirst ? { tab: 'installed' } : undefined}
          />)}
      {sheet?.kind === 'consent' && <ConsentSheet inspection={sheet.inspection} busy={busy} onCancel={() => setSheet(null)} onInstall={() => void install(sheet.source, sheet.inspection.fingerprint)} />}
      {sheet?.kind === 'git' && <GitSheet busy={busy} error={sheet.error} onCancel={() => setSheet(null)} onContinue={(url, ref) => void addGit(url, ref)} />}
      {sheet?.kind === 'failed' && <FailedSheet reasons={sheet.reasons} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'remove' && <RemoveSheet plugin={sheet.plugin} busy={busy} onCancel={() => setSheet(null)} onRemove={() => void remove(sheet.plugin)} />}
    </section>
    {everything && plugins?.filter((p) => p.enabled && canRunTools(p)).map((p) => <PluginToolFolders key={p.id} plugin={p} />)}
    {everything && claude.length > 0 && <ClaudeCodeList plugins={claude} busy={busy} onAdd={(c) => void addClaude(c)} />}
  </>);
}

/** Claude Code plugins on this computer: each can come in as a Nekko plugin, with its own level. */
export function ClaudeCodeList({ plugins, busy, onAdd }: { plugins: ClaudeCodePlugin[]; busy: boolean; onAdd: (p: ClaudeCodePlugin) => void }) {
  return (
    <SettingsSection
      id="plugins-claude-code"
      title={tx('From Claude Code')}
      help={tx('Plugins installed in Claude Code on this computer. Adding one shows what it can do first.')}
      data-claude-code-plugins
    >
      <div className="-mx-3 mt-(--q-group)">
        {plugins.map((c) => {
          const action = !c.installedVersion ? tx('Add') : newer(c.version, c.installedVersion) ? tx('Update') : null;
          return (
            <Row
              key={`${c.marketplace}/${c.name}`}
              stacked
              data-claude-plugin={c.id}
              title={c.name}
              detail={<span>{c.marketplace} · {c.version}{c.enabled ? ` · ${tx('On in Claude Code')}` : ''}</span>}
              trailing={
                <span className="flex items-center gap-4 pr-3">
                  {action
                    ? <button type="button" className="btn" disabled={busy} onClick={() => onAdd(c)} data-claude-add>{action}</button>
                    : <span className="text-xs text-ink-faint">{tx('Added')}</span>}
                </span>
              }
            />
          );
        })}
      </div>
    </SettingsSection>
  );
}

function List({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <>
      <div className="quiet-group-label mt-(--q-group) mb-(--q-heading)">{label}</div>
      <ul className="list-disc space-y-1 pl-5 text-sm">{items.map((x) => <li key={x}>{x}</li>)}</ul>
    </>
  );
}

/** What the plugin adds, asks for and runs, in the engine's words. Full access gets the strongest warning the app shows. */
export function ConsentSheet({ inspection, busy, onCancel, onInstall }: { inspection: PluginInspection; busy: boolean; onCancel: () => void; onInstall: () => void }) {
  const m = inspection.manifest;
  const full = m.level === 'full';
  // A local connector runs a program on the computer: the same warning and tick as Full access (decision 0157).
  const localConnector = (inspection.connectors ?? []).some((c) => c.local);
  const warn = full || localConnector;
  const [trusted, setTrusted] = useState(false);
  const update = inspection.installed != null;
  const title = update ? `Update ${m.name} to ${m.version}?` : `Install ${m.name}?`;
  const maker = m.author?.name;
  // Installed from Nekko's catalog (#4339): the files are the ones it pins; no signature yet, so no Verified badge.
  const fromNekko = 'release' in inspection && m.id.startsWith('nekko.');
  const fromGit = inspection.source?.kind === 'git';
  const community = 'release' in inspection ? (inspection as CatalogInspection).release.community : undefined;
  return (
    <Modal title={title} labelledBy="plugin-consent-title" onClose={() => { if (!busy) onCancel(); }} closeOnScrimClick={false} zIndex={100} overlayClassName="p-4" className="max-h-[calc(100dvh-2rem)] w-full max-w-[480px] overflow-y-auto rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-plugin-consent={m.level}>
        <h2 id="plugin-consent-title" className="text-base font-semibold">{title}</h2>
        <p className="mt-(--q-tight) flex flex-col gap-(--q-tight) text-xs text-ink-soft">
          {inspection.showsLevel !== false && <LevelWord level={m.level} badge />}
          <ConnectorWords connectors={inspection.connectors} badge />
        </p>
        {update && <List label="This update also" items={inspection.accessGrows} />}
        <List label="It adds" items={inspection.consent.adds} />
        <List label="It asks to" items={inspection.consent.asks} />
        <List label="It runs" items={inspection.consent.runs} />
        {inspection.consent.prompts?.map((p) => (
          <div key={p.id} data-consent-prompt={p.id}>
            <div className="quiet-group-label mt-(--q-group) mb-(--q-heading)">The prompt “{p.label}” says</div>
            <p className="max-h-60 overflow-y-auto rounded-lg bg-surface-2 p-3 text-sm whitespace-pre-wrap">{p.text}</p>
          </div>
        ))}
        {inspection.imported && <List label="Not brought over from Claude Code" items={inspection.imported.notes} />}
        <p className="mt-(--q-inline) text-xs text-ink-faint">
          {fromGit ? <span data-from-git>Not from Nekko's catalog. Add it only if you know who made it. <span className="font-mono">{gitSourceWords((inspection as GitInspection).source)}</span></span> : inspection.signature.verified ? <span className="text-info-text">Verified by Nekko</span> : community ? <span data-from-community>From the community catalog, made by {community.author} on GitHub. Nekko Labs didn't make it. The files are the ones {community.author} listed.</span> : fromNekko ? <span data-from-catalog>From Nekko's catalog: the exact files Nekko Labs listed.</span> : 'Not verified by Nekko. Install it only if you know where it came from.'}
        </p>
        {warn && (
          <>
            <div className="mt-(--q-group) rounded-xl bg-danger-soft p-3 text-sm" role="alert">
              <strong className="font-semibold text-danger-text">{full ? 'This plugin runs code on your computer.' : 'This plugin starts a program on your computer.'}</strong> It can read, change or delete your files and send them anywhere. Install it only if you trust who made it.
              {inspection.unconfined && (
                <span className="mt-1.5 block" data-plugin-unconfined>
                  <strong className="font-semibold text-danger-text">Nothing on this computer keeps it out of your saved logins</strong>: {inspection.unconfined}.
                </span>
              )}
              {m.permissions.includes('tools:run') && (
                <span className="mt-1.5 block" data-plugin-consent-tools>
                  It also asks to run tools and commands as itself, in folders you pick later.{!inspection.signature.verified && !fromNekko && <strong className="font-semibold text-danger-text"> Nekko hasn't checked who made it.</strong>}
                </span>
              )}
            </div>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={trusted} disabled={busy} onChange={(e) => setTrusted(e.target.checked)} data-plugin-trust />
              {maker ? `I trust ${maker} with full access to this computer` : 'I trust whoever made it with full access to this computer'}
            </label>
          </>
        )}
        <div className="mt-(--q-group) flex justify-end gap-2">
          <button type="button" autoFocus className="btn btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || (warn && !trusted)} onClick={onInstall} data-plugin-install>
            {update ? 'Update' : full ? 'Install with full access' : 'Install'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function FailedSheet({ reasons, onClose }: { reasons: string[]; onClose: () => void }) {
  return (
    <Modal title={tx("This plugin can't be installed")} labelledBy="plugin-failed-title" onClose={onClose} zIndex={100} overlayClassName="p-4" className="w-full max-w-[480px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-plugin-failed>
        <h2 id="plugin-failed-title" className="text-base font-semibold">{tx("This plugin can't be installed")}</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <div className="mt-(--q-group) flex justify-end"><button type="button" autoFocus className="btn btn-primary" onClick={onClose}>{tx('OK')}</button></div>
      </div>
    </Modal>
  );
}

/** Removing deletes the files, so it can't be undone: a confirmation instead of Undo. */
function RemoveSheet({ plugin, busy, onCancel, onRemove }: { plugin: InstalledPlugin; busy: boolean; onCancel: () => void; onRemove: () => void }) {
  return (
    <Modal title={tx('Remove {name}?', { name: plugin.name })} labelledBy="plugin-remove-title" onClose={() => { if (!busy) onCancel(); }} zIndex={100} overlayClassName="p-4" className="w-full max-w-[400px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <h2 id="plugin-remove-title" className="text-base font-semibold">{tx('Remove {name}?', { name: plugin.name })}</h2>
      <p className="mt-(--q-inline) text-sm text-ink-soft">
        {plugin.connectors?.length
          ? tx('Everything it adds goes with it, its connectors too, and its files are deleted.')
          : tx('Everything it adds goes with it, and its files are deleted.')}
      </p>
      <div className="mt-(--q-group) flex justify-end gap-2">
        <button type="button" autoFocus className="btn btn-ghost" disabled={busy} onClick={onCancel}>{tx('Cancel')}</button>
        <button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={onRemove} data-plugin-remove-confirm>{tx('Remove')}</button>
      </div>
    </Modal>
  );
}

/** The Git URL sheet (design v2 frame 5): the repository, optionally a branch or tag; the engine reads it on Continue. */
export function GitSheet({ busy, error, onCancel, onContinue }: { busy: boolean; error?: string; onCancel: () => void; onContinue: (url: string, ref?: string) => void }) {
  const [url, setUrl] = useState('');
  const [ref, setRef] = useState('');
  const ready = url.trim().length > 0 && !busy;
  const go = () => { if (ready) onContinue(url.trim(), ref.trim() || undefined); };
  return (
    <Modal title={tx('Add a plugin from Git')} labelledBy="plugin-git-title" onClose={() => { if (!busy) onCancel(); }} closeOnScrimClick={false} zIndex={100} overlayClassName="p-4" className="w-full max-w-[480px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <form data-plugin-git onSubmit={(e) => { e.preventDefault(); go(); }}>
        <h2 id="plugin-git-title" className="text-base font-semibold">{tx('Add a plugin from Git')}</h2>
        <label className="mt-(--q-group) block text-xs text-ink-soft" htmlFor="plugin-git-url">{tx('Repository address')}</label>
        <input id="plugin-git-url" className="quiet-field mt-1 text-sm" placeholder="https://github.com/owner/plugin" value={url} autoFocus autoComplete="off" spellCheck={false} disabled={busy} onChange={(e) => setUrl(e.target.value)} data-plugin-git-url />
        <label className="mt-(--q-inline) block text-xs text-ink-soft" htmlFor="plugin-git-ref">{tx('Branch or tag (optional)')}</label>
        <input id="plugin-git-ref" className="quiet-field mt-1 text-sm" placeholder="main" value={ref} autoComplete="off" spellCheck={false} disabled={busy} onChange={(e) => setRef(e.target.value)} data-plugin-git-ref />
        <p className="mt-(--q-inline) text-xs text-ink-faint">{tx("Not from Nekko's catalog. Add it only if you know who made it.")}</p>
        {error && <p className="mt-(--q-inline) text-xs text-danger-text" role="alert" data-plugin-git-error>{error}</p>}
        <div className="mt-(--q-group) flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>{tx('Cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={!ready} data-plugin-git-continue>{busy ? tx('Reading…') : tx('Continue')}</button>
        </div>
      </form>
    </Modal>
  );
}
