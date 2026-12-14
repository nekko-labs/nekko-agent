import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { computerIdOf, type Session } from '@nekko-agent/shared';
import { liveDraft, pauseHostDraft, seedHostDraft } from '../hostDraft.js';
import { useStore } from '../store.js';
import { shownNow } from '../simpleMode.js';
import { CheckIcon } from '../icons.js';
import { ComputerChip, computerBlock, thisComputerName } from './ComputerChip.js';
import { usePopover } from './ModeViews.js';

/**
 * Whether a chat can still move to another computer: nothing has been sent yet.
 * A chat on another computer gets its folder when it is created there (the
 * daemon does not forward folder changes), so a move is a new chat in its place.
 */
export const canMoveChat = (session: Session | null): session is Session => !!session && session.messages.length === 0 && !session.parentSessionId;

/** Whether "Run on" offers other computers at all: one is connected and Simple mode shows computers. */
export function useRunOnShown(): boolean {
  const any = useStore((s) => s.computers.length > 0);
  return any && shownNow('computers', { computers: true });
}

/**
 * Put a new chat on `computerId` (null: this computer), with `folderId` from that
 * computer's folders, in place of the blank chat `fromId`, which is then deleted.
 */
export async function moveBlankChat(fromId: string, computerId: string | null, folderId?: string): Promise<void> {
  const store = useStore.getState();
  const api = window.nekko;
  const paused = await pauseHostDraft(fromId);
  let moved = false;
  try {
    const source = await api.getSession(fromId);
    if (!canMoveChat(source) || source.activeRun || source.queue?.length) throw Error('This chat is no longer empty.');
    const current = liveDraft(fromId);
    if (!current) throw Error('Reopen the chat to switch computers.');
    if (current.paths.length || source.attachedPaths?.length) throw Error('Remove local files before switching computers.');
    const { text, images, videos } = current;
    const draft = text || images.length || videos.length ? { text, images, videos } : null;
    const localOnly = source.incognito || source.syncOff;
    if (localOnly && draft) throw Error('Private drafts stay on this computer.');
    const previous = localOnly ? null : await api.getComposerDraft(fromId);
    if (!draft && previous?.draft) throw Error('This chat has a draft on its host. Reopen it before moving.');
    const next = computerId ? await api.createSessionOn(computerId, folderId) : await api.createSession(folderId ?? store.activeProjectId ?? undefined);
    await store.refreshSessions();
    const check = () => {
      if (liveDraft(fromId) !== current) throw Error('The draft changed. Switch computers again when ready.');
    };
    check();
    if (draft) {
      const saved = await api.setComposerDraft(next.id, '', draft);
      check();
      seedHostDraft(next.id, saved.revision, draft);
    }
    store.swapChat(fromId, next.id);
    moved = true;
    paused.finish();
    if (useStore.getState().view === 'command') store.focusChatOnWall(next.id, { keepLayout: true });
    // Never clear a different device's draft or remove a chat that was sent during the move.
    if (previous?.draft) {
      const old = previous.draft;
      if (old.text !== text || old.images.length !== images.length || old.videos.length !== videos.length ||
          old.images.some((v, i) => v !== images[i]) || old.videos.some((v, i) => v !== videos[i])) return;
      await api.setComposerDraft(fromId, previous.revision, null);
    }
    const after = await api.getSession(fromId);
    if (canMoveChat(after) && !after.activeRun && !after.queue?.length && !after.attachedPaths?.length) {
      await api.deleteSession(fromId, { onlyIfNoComposerDraft: true });
      await store.refreshSessions();
    }
  } catch (e) {
    store.pushToast('error', moved ? 'The draft moved, but the original chat was kept.' : e instanceof Error ? e.message : String(e));
  } finally {
    if (!moved) paused.resume();
  }
}

/** The composer's "Run on" chip, before the folder: this computer or a connected one, each with its folders. */
export function RunOnPicker({ session, disabled }: { session: Session | null; disabled?: boolean }) {
  const computers = useStore((s) => s.computers);
  const catalogs = useStore((s) => s.computerCatalogs);
  const folders = useStore((s) => s.settings?.workspaces) ?? [];
  const shown = useRunOnShown();
  const pop = usePopover(280, 420);
  const [busy, setBusy] = useState(false);
  if (!shown || !canMoveChat(session)) return null;
  const here = computerIdOf(session.id);
  const current = computers.find((c) => c.id === here) ?? null;
  const pick = async (computerId: string | null, folderId?: string) => {
    pop.setOpen(false);
    if (busy) return;
    setBusy(true);
    try { await moveBlankChat(session.id, computerId, folderId); } finally { setBusy(false); }
  };
  const row = 'flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-surface-2 disabled:opacity-45 disabled:hover:bg-transparent';
  const folderRows = (computerId: string | null, list: ReadonlyArray<{ id: string; name: string; path: string }>, live: boolean) => (
    <div className="pl-5">
      {list.map((f) => (
        <button key={f.id} type="button" role="menuitem" className={row} disabled={!live || busy} title={f.path} data-run-on-folder={f.id} onClick={() => void pick(computerId, f.id)}>
          <span className="min-w-0 truncate text-ink-soft">{f.name}</span>
        </button>
      ))}
    </div>
  );
  return (
    <>
      <button ref={pop.anchor} type="button" className="ctl-menu lifted-chip min-w-0 max-w-[180px] shrink-0" disabled={disabled || busy} aria-haspopup="menu" aria-expanded={pop.open}
        aria-label={`Run on: ${current?.name ?? thisComputerName()}`} title="The computer this chat runs on" data-run-on={here ?? 'here'} onClick={() => pop.setOpen((o) => !o)}>
        <ComputerChip computer={current} />
        <span className="ctl-caret">▾</span>
      </button>
      {pop.open && createPortal(
        <div ref={pop.pop} style={pop.style} className="card fixed z-[100] overflow-y-auto p-1 shadow-(--shadow-float)" role="menu" aria-label="Run on" data-run-on-menu>
          <button type="button" role="menuitemradio" aria-checked={!here} className={row} disabled={busy} data-run-on-choice="here" onClick={() => void (here && pick(null))}>
            <span className="min-w-0 flex-1"><ComputerChip computer={null} /></span>
            {!here && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
          </button>
          {here && folderRows(null, folders, true)}
          {computers.map((c) => {
            const block = computerBlock(c);
            const theirs = catalogs[c.id]?.workspaces ?? [];
            return (
              <div key={c.id} role="none">
                <button type="button" role="menuitemradio" aria-checked={here === c.id} className={row} disabled={busy || !!block} title={block ?? undefined} data-run-on-choice={c.id}
                  onClick={() => void (here !== c.id && pick(c.id))}>
                  <span className="min-w-0 flex-1"><ComputerChip computer={c} />{block && <span className="block text-2xs text-ink-faint">{block}</span>}</span>
                  {here === c.id && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
                {/* A chat there takes its folder at creation, so its folders live here, not in the folder picker. */}
                {theirs.length > 0 && folderRows(c.id, theirs, !block)}
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
