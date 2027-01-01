import React, { useEffect, useState } from 'react';
import type { Profile, SharedFolder } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { profilesEnabled, profilesOf } from '../../profiles.js';
import { Modal } from '../primitives/Modal.js';
import { ProfileMark } from './ProfileMark.js';

/** "Work", "Work and Kallarity", "Work, Kallarity and Home". */
export function namesList(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Asked once, after the move into profile folders (spec/platform/profiles.md,
 * "Migration", Philip 2026-12-10): a folder chats of more than one profile
 * used stays in the first of them until the user says otherwise. Each row
 * keeps it there or shares it with the others (`profiles:resolveSharedFolder`).
 * Later closes the window for now; the folders stay where they are and the
 * question comes back at the next start.
 */
export function SharedFoldersPrompt() {
  const settings = useStore((s) => s.settings);
  const enabled = profilesEnabled(settings);
  const profiles = profilesOf(settings);
  const [pending, setPending] = useState<SharedFolder[] | null>(null);
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // An older daemon has no such channel: nothing to ask.
    window.nekko.profilesSharedFolders?.().then((list) => { if (live) setPending(list ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [enabled]);

  if (!enabled || later || !pending?.length) return null;
  const byId = (id: string): Profile | undefined => profiles.find((p) => p.id === id);

  const answer = async (folder: SharedFolder, share: boolean) => {
    setBusy(folder.workspaceId);
    try {
      await window.nekko.profilesResolveSharedFolder(folder.workspaceId, share);
      setPending((list) => (list ?? []).filter((f) => f.workspaceId !== folder.workspaceId));
      await useStore.getState().refreshSettings(false);
    } catch (e) {
      useStore.getState().pushToast('error', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Folders more than one profile used" labelledBy="shared-folders-title" onClose={() => setLater(true)} closeOnScrimClick={false} className="card mx-4 w-full max-w-lg p-5">
      <div data-shared-folders-prompt>
        <h2 id="shared-folders-title" className="font-semibold">Folders more than one profile used</h2>
        <p className="mt-2 text-sm text-ink-soft">Each folder now stays in one profile. Share it and models in every profile listed can read and change it.</p>
        <ul className="mt-5 flex flex-col gap-5">
          {pending.map((f) => {
            const owners = f.profiles.map(byId).filter((p): p is Profile => !!p);
            const keeper = owners[0];
            const others = owners.slice(1);
            if (!keeper) return null;
            return (
              <li key={f.workspaceId} className="flex flex-col gap-2" data-shared-folder={f.workspaceId}>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium" dir="auto" title={f.path}>{f.name}</div>
                  <div className="truncate text-2xs text-ink-faint" title={f.path}>{f.path}</div>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-ink-soft">
                  {owners.map((p) => <ProfileMark key={p.id} profile={p} size={16} title={p.name} />)}
                  <span>Chats in {namesList(owners.map((p) => p.name))} used it. It is in {keeper.name} now.</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline px-3 py-1 text-xs" disabled={busy !== null} onClick={() => void answer(f, false)}>Keep in {keeper.name}</button>
                  {others.length > 0 && <button type="button" className="btn btn-ghost px-3 py-1 text-xs" disabled={busy !== null} onClick={() => void answer(f, true)}>Share with {namesList(others.map((p) => p.name))}</button>}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-5 flex justify-end">
          <button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setLater(true)}>Later</button>
        </div>
      </div>
    </Modal>
  );
}
