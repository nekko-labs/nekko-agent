import React, { useEffect, useState } from 'react';
import type { ClaudeFolderTrust } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { tx, useTexts } from '../../texts.js';
import { Row } from '../primitives/Quiet.js';
import { SettingsSection } from '../SettingsSection.js';

/*
 * Claude Code asks whether a folder is trusted before it uses the folder's own
 * settings. Run by Nekko it can't ask, so the engine leaves them out and the
 * chat asks here instead (crates/nekkod/src/folder_trust.rs).
 */

const toastError = (e: unknown) => useStore.getState().pushToast('error', e instanceof Error ? e.message : String(e));

/** The file's path inside its folder; one above the folder keeps its full path. */
export function inside(folder: string, file: string): string {
  const next = file.charAt(folder.length);
  return file.startsWith(folder) && (next === '/' || next === '\\') ? file.slice(folder.length + 1) : file;
}

/** A chat's left-out settings: what they are, and one button to trust the folder. `fallback` is the engine's own sentence. */
export function FolderTrustNotice({ sessionId, fallback }: { sessionId: string; fallback: string }) {
  useTexts();
  const [trust, setTrust] = useState<ClaudeFolderTrust | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    setTrust(null); setOpen(false); setDone(false);
    window.nekko.claudeFolderTrust(sessionId).then((t) => { if (live) setTrust(t); }, () => {});
    return () => { live = false; };
  }, [sessionId]);
  if (!trust?.waiting) return <p role="note" className="text-xs text-ink-soft">{fallback}</p>;
  return <FolderTrustView waiting={trust.waiting} open={open} busy={busy} done={done} onOpen={() => setOpen((o) => !o)} onTrust={async (folder) => {
    setBusy(true);
    try { setTrust(await window.nekko.claudeTrustFolder(sessionId, folder, true)); setDone(true); } catch (e) { toastError(e); } finally { setBusy(false); }
  }} />;
}

export function FolderTrustView({ waiting, open, busy, done, onOpen, onTrust }: {
  waiting: NonNullable<ClaudeFolderTrust['waiting']>; open: boolean; busy: boolean; done: boolean; onOpen: () => void; onTrust: (folder: string) => void;
}) {
  // Answered here or in Claude Code since: nothing left to ask.
  if (!waiting.length) return done ? <p role="status" className="text-xs text-ink-soft" data-folder-trust="done">{tx('Folder trusted. Its Claude Code settings apply from your next message.')}</p> : null;
  return <div role="note" className="text-xs text-ink-soft" data-folder-trust="waiting">
    <p>
      {tx('This folder has its own Claude Code settings that can run commands. They are off until you trust the folder.')}{' '}
      <button type="button" className="font-medium text-accent hover:underline" aria-expanded={open} data-folder-trust-review onClick={onOpen}>{tx('Review')}</button>
    </p>
    {open && waiting.map((w) => <div key={w.folder} className="mt-2">
      <p className="break-all font-medium text-ink">{w.folder}</p>
      <ul className="mt-1 space-y-0.5">{w.files.map((f) => <li key={f} className="break-all">{inside(w.folder, f)}</li>)}</ul>
      <p className="mt-1">{tx('Trust it only if you know who wrote these files. They can run programs on this computer without asking.')}</p>
      <button type="button" className="btn btn-primary mt-2" disabled={busy} data-folder-trust-accept onClick={() => onTrust(w.folder)}>{tx('Trust this folder')}</button>
    </div>)}
  </div>;
}

/** Settings > Agents > Hooks: the folders trusted in a chat, to take back. Nothing while there are none. */
export function TrustedFoldersSection() {
  useTexts();
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    // An older engine has no such list.
    window.nekko.claudeFolderTrust?.().then((t) => { if (live) setFolders(t.trusted); }, () => {});
    return () => { live = false; };
  }, []);
  if (!folders.length) return null;
  const stop = (folder: string) => { window.nekko.claudeTrustFolder(null, folder, false).then((t) => setFolders(t.trusted), toastError); };
  return <SettingsSection id="trusted-folders" title={tx('Trusted folders')} help={tx('Claude Code uses the settings, hooks and MCP servers these folders bring. Folders you trusted in Claude Code itself are not listed.')}>
    {folders.map((f) => <Row key={f} title={f} trailing={<button type="button" className="btn btn-quiet-danger" aria-label={tx('Stop trusting {name}', { name: f })} onClick={() => stop(f)}>{tx('Stop trusting')}</button>} />)}
  </SettingsSection>;
}
