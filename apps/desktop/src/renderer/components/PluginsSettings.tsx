import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PLUGIN_LEVELS, type ClaudeCodePlugin, type InstalledPlugin, type PluginConnectorSummary, type PluginInspection, type PluginLevel, type PluginPackageRef } from '@nekko-agent/shared';
import { Modal } from './primitives/Modal.js';
import { Toggle } from './primitives/Toggle.js';
import { StatusDot } from './primitives/Badge.js';
import { Row } from './primitives/Quiet.js';
import { SettingsSection } from './SettingsSection.js';
import { useStore } from '../store.js';
import { canRunTools, PluginToolFolders } from './PluginToolAccess.js';
import { StyleExportSheet, applyExportedTheme } from './StyleExport.js';

/*
 * Settings › Plugins (#4326, decision 0157, design nekko-designs/plugins-settings-design.html).
 * The engine owns plugins: this page keeps no plugin state of its own and only
 * shows what `plugins:*` answers, so it could manage another engine's plugins too.
 */

const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast(kind, message);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Style neutral, Mod Petrol, Full access danger: a dot and a word. */
const LEVEL_TONE: Record<PluginLevel, 'neutral' | 'info' | 'danger'> = { style: 'neutral', mod: 'info', full: 'danger' };

export function LevelWord({ level, badge = false }: { level: PluginLevel; badge?: boolean }) {
  const l = PLUGIN_LEVELS[level];
  return (
    <span className="inline-flex items-center gap-1.5" data-level={level}>
      <StatusDot tone={LEVEL_TONE[level]} />
      <span className={level === 'full' ? 'text-danger-text' : undefined}>{l.name}</span>
      {badge && <span className="text-ink-faint">· {l.badge}</span>}
    </span>
  );
}

/**
 * The connector badges beside the level (decision 0157): connectors never raise
 * the level, so a plugin that brings one says so on its own. Local is in the
 * danger colour, like Full access; remote names the hosts it talks to.
 */
export function ConnectorWords({ connectors, badge = false }: { connectors?: PluginConnectorSummary[]; badge?: boolean }) {
  const list = connectors ?? [];
  const local = list.some((c) => c.local);
  const hosts = [...new Set(list.filter((c) => !c.local && c.host).map((c) => c.host!))];
  if (!local && !hosts.length) return null;
  return (
    <>
      {local && (
        <span className="inline-flex items-center gap-1.5" data-connector-badge="local">
          <StatusDot tone="danger" />
          <span className="text-danger-text">Local connector</span>
          {badge && <span className="text-ink-faint">· Runs a program on your computer</span>}
        </span>
      )}
      {hosts.length > 0 && (
        <span className="inline-flex items-center gap-1.5" data-connector-badge="remote">
          <StatusDot tone="info" />
          <span>Remote connector</span>
          {badge && <span className="text-ink-faint">· Talks to {hosts.join(', ')}</span>}
        </span>
      )}
    </>
  );
}

/** A picked file as the engine wants it: its bytes, base64. */
export async function fileToPackage(file: File): Promise<PluginPackageRef> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: btoa(binary) };
}

type Sheet =
  | { kind: 'consent'; pkg: PluginPackageRef; inspection: PluginInspection }
  | { kind: 'failed'; reasons: string[] }
  | { kind: 'remove'; plugin: InstalledPlugin };

export function PluginsSettings() {
  const [plugins, setPlugins] = useState<InstalledPlugin[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [claude, setClaude] = useState<ClaudeCodePlugin[]>([]);
  const [exporting, setExporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setPlugins(await window.nekko.listPlugins()); setLoadError(''); } catch (e) { setLoadError(errorText(e)); }
    // Claude Code plugins on this computer, to add (#4331). An engine without the channel lists none.
    try { setClaude((await window.nekko.claudeCodePlugins?.()) ?? []); } catch { setClaude([]); }
    // What the plugins add follows at once: their themes join the picker, or leave it.
    void useStore.getState().loadPluginThemes?.();
    void useStore.getState().loadPluginSurfaces?.();
    void useStore.getState().refreshSkills?.();
  }, []);
  useEffect(() => { void load(); }, [load]);

  const install = async (pkg: PluginPackageRef, approve?: string) => {
    setBusy(true);
    try {
      const out = await window.nekko.installPlugin(pkg, approve);
      if (out.status === 'needsApproval') { setSheet({ kind: 'consent', pkg, inspection: out.inspection }); return; }
      setSheet(null);
      const p = out.plugin;
      // Your own export brings your look back: its theme becomes the one in use.
      const themed = out.status !== 'unchanged' && await applyExportedTheme(p).catch(() => false);
      toast('success', out.status === 'updated' ? `Updated ${p.name} to ${p.version}.` : out.status === 'unchanged' ? `${p.name} ${p.version} is already installed.` : themed ? `Installed ${p.name} and switched to its theme.` : `Installed ${p.name}.`);
      await load();
    } catch (e) {
      setSheet({ kind: 'failed', reasons: errorText(e).split('\n') });
    } finally { setBusy(false); }
  };

  /** Inspect, then the consent sheet, or install at once when nothing new is asked. */
  const offer = async (pkg: PluginPackageRef) => {
    const inspection = await window.nekko.inspectPlugin(pkg);
    if (inspection.needsApproval) setSheet({ kind: 'consent', pkg, inspection });
    else await install(pkg);
  };

  const addClaude = async (c: ClaudeCodePlugin) => {
    setBusy(true);
    try { await offer({ path: c.path, marketplace: c.marketplace }); } catch (e) { setSheet({ kind: 'failed', reasons: errorText(e).split('\n') }); } finally { setBusy(false); }
  };

  const picked = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const pkg = await fileToPackage(file);
      const inspection = await window.nekko.inspectPlugin(pkg);
      // An update that asks for nothing new needs no sheet: consent is already given.
      if (inspection.needsApproval) setSheet({ kind: 'consent', pkg, inspection });
      else await install(pkg);
    } catch (e) {
      setSheet({ kind: 'failed', reasons: errorText(e).split('\n') });
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const setEnabled = async (p: InstalledPlugin, enabled: boolean) => {
    setPlugins((list) => list?.map((x) => (x.id === p.id ? { ...x, enabled } : x)) ?? list);
    try { await window.nekko.setPluginEnabled(p.id, enabled); } catch (e) { toast('error', `Could not turn ${p.name} ${enabled ? 'on' : 'off'}: ${errorText(e)}`); }
    await load();
  };

  const remove = async (p: InstalledPlugin) => {
    setBusy(true);
    try { await window.nekko.removePlugin(p.id); setSheet(null); toast('success', `Removed ${p.name}.`); await load(); } catch (e) { toast('error', `Could not remove ${p.name}: ${errorText(e)}`); } finally { setBusy(false); }
  };

  return (<>
    <SettingsSection
      id="plugins-installed"
      title="Installed"
      help="Add themes, panels, skills and more. Each one shows how much it can do."
      actions={
        <span className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" disabled={busy} onClick={() => setExporting(true)} data-style-export-open>Export your look…</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileInput.current?.click()}>Install from file…</button>
        </span>
      }
    >
      <input ref={fileInput} type="file" accept=".nekko,.zip" className="hidden" aria-hidden tabIndex={-1} onChange={(e) => void picked(e.target.files?.[0])} data-plugin-file />
      {loadError && <p className="mt-(--q-group) text-xs text-danger-text">Plugins could not be listed: {loadError}</p>}
      {plugins && plugins.length === 0 && <p className="mt-(--q-group) text-xs text-ink-faint" data-plugins-empty>No plugins yet. Install one from a .nekko file.</p>}
      {plugins && plugins.length > 0 && (
        <div className="-mx-3 mt-(--q-group)" data-plugins-list>
          {plugins.map((p) => (
            <Row
              key={p.id}
              stacked
              data-plugin={p.id}
              title={p.name || p.id}
              detail={<span className="inline-flex flex-wrap items-center gap-x-2">{p.showsLevel !== false && <LevelWord level={p.level} />}<ConnectorWords connectors={p.connectors} /><span>· {p.version}</span>{p.verified && <span className="text-info-text">· Verified by Nekko</span>}</span>}
              trailing={
                <span className="flex items-center gap-4 pr-3">
                  <button type="button" className="text-xs text-danger-text opacity-0 transition-opacity duration-(--dur-fast) group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100" onClick={() => setSheet({ kind: 'remove', plugin: p })}>Remove</button>
                  <Toggle value={p.enabled} label={`${p.name} on`} onChange={(v) => void setEnabled(p, v)} />
                </span>
              }
            />
          ))}
        </div>
      )}
      {sheet?.kind === 'consent' && <ConsentSheet inspection={sheet.inspection} busy={busy} onCancel={() => setSheet(null)} onInstall={() => void install(sheet.pkg, sheet.inspection.fingerprint)} />}
      {sheet?.kind === 'failed' && <FailedSheet reasons={sheet.reasons} onClose={() => setSheet(null)} />}
      {exporting && <StyleExportSheet onClose={() => setExporting(false)} />}
      {sheet?.kind === 'remove' && <RemoveSheet plugin={sheet.plugin} busy={busy} onCancel={() => setSheet(null)} onRemove={() => void remove(sheet.plugin)} />}
    </SettingsSection>
    {plugins?.filter((p) => p.enabled && canRunTools(p)).map((p) => <PluginToolFolders key={p.id} plugin={p} />)}
    {claude.length > 0 && <ClaudeCodeList plugins={claude} busy={busy} onAdd={(c) => void addClaude(c)} />}
  </>);
}

/** A version as numbers, to tell an update from what is installed. */
const newer = (a: string, b: string) => {
  const n = (v: string) => v.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** Claude Code plugins on this computer: each can come in as a Nekko plugin, with its own level. */
export function ClaudeCodeList({ plugins, busy, onAdd }: { plugins: ClaudeCodePlugin[]; busy: boolean; onAdd: (p: ClaudeCodePlugin) => void }) {
  return (
    <SettingsSection
      id="plugins-claude-code"
      title="From Claude Code"
      help="Plugins installed in Claude Code on this computer. Adding one shows what it can do first."
      data-claude-code-plugins
    >
      <div className="-mx-3 mt-(--q-group)">
        {plugins.map((c) => {
          const action = !c.installedVersion ? 'Add' : newer(c.version, c.installedVersion) ? 'Update' : null;
          return (
            <Row
              key={`${c.marketplace}/${c.name}`}
              stacked
              data-claude-plugin={c.id}
              title={c.name}
              detail={<span>{c.marketplace} · {c.version}{c.enabled ? ' · On in Claude Code' : ''}</span>}
              trailing={
                <span className="flex items-center gap-4 pr-3">
                  {action
                    ? <button type="button" className="btn" disabled={busy} onClick={() => onAdd(c)} data-claude-add>{action}</button>
                    : <span className="text-xs text-ink-faint">Added</span>}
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
        {inspection.imported && <List label="Not brought over from Claude Code" items={inspection.imported.notes} />}
        <p className="mt-(--q-inline) text-xs text-ink-faint">
          {inspection.signature.verified ? <span className="text-info-text">Verified by Nekko</span> : 'Not verified by Nekko. Install it only if you know where it came from.'}
        </p>
        {warn && (
          <>
            <div className="mt-(--q-group) rounded-xl bg-danger-soft p-3 text-sm" role="alert">
              <strong className="font-semibold text-danger-text">{full ? 'This plugin runs code on your computer.' : 'This plugin starts a program on your computer.'}</strong> It can read, change or delete your files and send them anywhere. Install it only if you trust who made it.
              {m.permissions.includes('tools:run') && (
                <span className="mt-1.5 block" data-plugin-consent-tools>
                  It also asks to run tools and commands as itself, in folders you pick later.{!inspection.signature.verified && <strong className="font-semibold text-danger-text"> Nekko hasn't checked who made it.</strong>}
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
    <Modal title="This file can't be installed" labelledBy="plugin-failed-title" onClose={onClose} zIndex={100} overlayClassName="p-4" className="w-full max-w-[480px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-plugin-failed>
        <h2 id="plugin-failed-title" className="text-base font-semibold">This file can't be installed</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <div className="mt-(--q-group) flex justify-end"><button type="button" autoFocus className="btn btn-primary" onClick={onClose}>OK</button></div>
      </div>
    </Modal>
  );
}

/** Removing deletes the files, so it can't be undone: a confirmation instead of Undo. */
function RemoveSheet({ plugin, busy, onCancel, onRemove }: { plugin: InstalledPlugin; busy: boolean; onCancel: () => void; onRemove: () => void }) {
  return (
    <Modal title={`Remove ${plugin.name}?`} labelledBy="plugin-remove-title" onClose={() => { if (!busy) onCancel(); }} zIndex={100} overlayClassName="p-4" className="w-full max-w-[400px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <h2 id="plugin-remove-title" className="text-base font-semibold">Remove {plugin.name}?</h2>
      <p className="mt-(--q-inline) text-sm text-ink-soft">
        {plugin.connectors?.length
          ? 'Everything it adds goes with it, its connectors too, and its files are deleted.'
          : 'Everything it adds goes with it, and its files are deleted.'}
      </p>
      <div className="mt-(--q-group) flex justify-end gap-2">
        <button type="button" autoFocus className="btn btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-ghost text-danger-text" disabled={busy} onClick={onRemove} data-plugin-remove-confirm>Remove</button>
      </div>
    </Modal>
  );
}
