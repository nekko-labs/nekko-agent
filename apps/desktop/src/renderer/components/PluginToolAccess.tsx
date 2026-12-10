import React, { useCallback, useEffect, useState } from 'react';
import type { InstalledPlugin, PluginToolAccess, PluginToolAsk } from '@nekko-agent/shared';
import { Modal } from './primitives/Modal.js';
import { Toggle } from './primitives/Toggle.js';
import { SettingsSection } from './SettingsSection.js';
import { useStore } from '../store.js';

/*
 * tools:run (#4334, decision 0033). A plugin with it asks the engine to run
 * agent tools as itself. The person picks the folders it may use and whether
 * every run asks first (where each plugin starts); the engine refuses
 * credentials, Nekko's own data and anything outside those folders. These
 * controls live here and in the CLI only: a plugin's frame can't reach them.
 */

const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast(kind, message);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const canRunTools = (p: InstalledPlugin) => p.permissions.includes('tools:run');

/** The folders one plugin may use and whether each run asks first. */
export function PluginToolFolders({ plugin }: { plugin: InstalledPlugin }) {
  const [access, setAccess] = useState<PluginToolAccess | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    window.nekko.pluginToolAccess(plugin.id).then((a) => { if (live) setAccess(a); }, () => { if (live) setAccess({ folders: [], policy: 'ask' }); });
    return () => { live = false; };
  }, [plugin.id]);

  const save = async (next: PluginToolAccess) => {
    setBusy(true);
    try { setAccess(await window.nekko.setPluginToolAccess(plugin.id, next)); } catch (e) { toast('error', errorText(e)); } finally { setBusy(false); }
  };
  const add = async () => {
    if (!access) return;
    const folder = await window.nekko.pickFolder();
    if (folder) await save({ ...access, folders: [...access.folders, folder] });
  };

  return (
    <SettingsSection
      id={`plugin-tools-${plugin.id}`}
      title={`What ${plugin.name} may run`}
      help="It runs file and shell tools as itself, only in the folders you pick. Folders with passwords or keys, and Nekko's own data, can't be picked."
      data-plugin-tools={plugin.id}
    >
      {access && (
        <>
          <div className="quiet-group-label mt-(--q-group) mb-(--q-heading)">Folders it may use</div>
          {access.folders.length === 0
            ? <p className="text-xs text-ink-faint" data-plugin-folders-empty>None yet. It can't run anything until you add one.</p>
            : (
              <ul className="space-y-1 text-sm" data-plugin-folders>
                {access.folders.map((f) => (
                  <li key={f} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate font-mono text-xs" title={f}>{f}</span>
                    <button type="button" className="text-xs text-danger-text" disabled={busy} onClick={() => void save({ ...access, folders: access.folders.filter((x) => x !== f) })}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          <div className="mt-(--q-inline) flex items-center justify-between gap-3">
            <button type="button" className="btn" disabled={busy} onClick={() => void add()} data-plugin-add-folder>Add folder…</button>
            <span className="flex items-center gap-2 text-sm">
              Ask before every run
              <Toggle value={access.policy === 'ask'} label={`Ask before every run of ${plugin.name}`} onChange={(v) => void save({ ...access, policy: v ? 'ask' : 'guardrails' })} />
            </span>
          </div>
          {access.policy === 'guardrails' && <p className="mt-(--q-tight) text-xs text-ink-faint">Only file changes the guardrails flag ask first. Commands always ask, and credentials are always refused.</p>}
        </>
      )}
    </SettingsSection>
  );
}

/** What a run would do, in a line: the command, or the tool and its path. */
export function askSummary(ask: PluginToolAsk): string {
  const i = ask.input ?? {};
  const s = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : '');
  if (ask.tool === 'bash') return s('command');
  const path = s('path') || s('file_path') || s('pattern') || s('dir');
  return path ? `${ask.tool} ${path}` : ask.tool;
}

const TOOL_WORDS: Record<string, string> = {
  read_file: 'read a file', write_file: 'write a file', edit_file: 'change a file', list_dir: 'list a folder',
  glob: 'look for files', grep: 'search in files', bash: 'run a command',
};

/** A plugin's tool run waiting for a yes or no, wherever the person is in the app. */
export function PluginToolAskSheet() {
  const [asks, setAsks] = useState<PluginToolAsk[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setAsks((await window.nekko.pluginToolAsks?.()) ?? []); } catch { setAsks([]); }
  }, []);
  useEffect(() => {
    void load();
    return window.nekko.onPluginToolAsks?.(() => void load());
  }, [load]);

  const ask = asks[0];
  if (!ask) return null;
  const answer = async (approved: boolean) => {
    setBusy(true);
    try { await window.nekko.answerPluginToolAsk(ask.id, approved); } catch { /* already answered elsewhere */ } finally { setBusy(false); await load(); }
  };
  const title = `${ask.name} wants to ${TOOL_WORDS[ask.tool] ?? `run ${ask.tool}`}`;
  return (
    <Modal title={title} labelledBy="plugin-ask-title" onClose={() => { if (!busy) void answer(false); }} closeOnScrimClick={false} zIndex={110} overlayClassName="p-4" className="w-full max-w-[480px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-plugin-ask={ask.plugin}>
        <h2 id="plugin-ask-title" className="text-base font-semibold">{title}</h2>
        <p className="mt-(--q-tight) text-xs text-ink-soft">A plugin is asking, not a chat. It runs only in the folders you gave it.</p>
        <pre className="mt-(--q-group) max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-surface-2 p-3 font-mono text-xs" data-plugin-ask-detail>{askSummary(ask)}</pre>
        {ask.reason && ask.reason !== 'Run a tool' && <p className="mt-(--q-inline) text-xs text-ink-soft">{ask.reason}</p>}
        {asks.length > 1 && <p className="mt-(--q-inline) text-xs text-ink-faint">{asks.length - 1} more waiting</p>}
        <div className="mt-(--q-group) flex justify-end gap-2">
          <button type="button" autoFocus className="btn btn-ghost" disabled={busy} onClick={() => void answer(false)} data-plugin-ask-deny>Don't allow</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void answer(true)} data-plugin-ask-allow>Allow once</button>
        </div>
      </div>
    </Modal>
  );
}
