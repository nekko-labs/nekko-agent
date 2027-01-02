import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { computerIdOf, type Session } from '@nekko-agent/shared';
import { hasLocalFrames, liveDraft, pauseHostDraft, seedHostDraft } from '../hostDraft.js';
import { addCreatedSession, useStore, viewEnabled } from '../store.js';
import { createChat } from '../newChatFolders.js';
import { putCachedSession } from '../sessionCache.js';
import { keepWindow } from '../windowKeys.js';
import { shownNow } from '../simpleMode.js';
import { CheckIcon } from '../icons.js';
import { ComputerChip, computerBlock, thisComputerName } from './ComputerChip.js';
import { usePopover } from './ModeViews.js';
import { FleetColorIcon } from '../navIcons.js';
import { FLEET_LOCKED, fleetGate, useFleet, useFleetProfile } from '../fleet.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { OWN_SERVER_URL } from '../artifactShare.js';
import type { CloudStatus } from '@nekko-agent/shared';
import { tx, useTexts } from '../texts.js';


/**
 * Whether a chat can still move to another computer: nothing has been sent yet.
 * A chat on another computer gets its folder when it is created there (the
 * daemon does not forward folder changes), so a move is a new chat in its place.
 */
export const canMoveChat = (session: Session | null): session is Session => !!session && session.messages.length === 0 && !session.parentSessionId;

/** Whether the first composer prompt is bound for Fleet. The plan gate only offers new choices. */
export function routesThroughFleet(session: Session | null, fleetEnabled: boolean, chosen: boolean): boolean {
  return chosen && fleetEnabled && canMoveChat(session);
}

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
    if (images.length && (source.chatType === 'video' || hasLocalFrames(fromId))) {
      throw Error('Remove the private first frame before switching computers.');
    }
    const draft = text || images.length || videos.length ? { text, images, videos } : null;
    const localOnly = source.incognito || source.syncOff;
    if (localOnly && draft) throw Error('Private drafts stay on this computer.');
    const previous = localOnly ? null : await api.getComposerDraft(fromId);
    if (!draft && previous?.draft) throw Error('This chat has a draft on its host. Reopen it before moving.');
    const next = computerId ? await api.createSessionOn(computerId, folderId)
      // A folder chosen here is that one or nothing: one that is gone fails the move, and the chat stays as it was.
      : folderId ? await api.createSession(folderId) : await createChat(store);
    // Show it now: the other computer's list may not hold it yet, and a list without it would close its pane.
    addCreatedSession(next);
    const check = () => {
      if (liveDraft(fromId) !== current) throw Error('The draft changed. Switch computers again when ready.');
    };
    check();
    if (draft) {
      const saved = await api.setComposerDraft(next.id, '', draft);
      check();
      seedHostDraft(next.id, saved.revision, draft);
    }
    // The same window goes on with the new chat: it paints from the cache instead of being built again.
    putCachedSession(next);
    keepWindow(fromId, next.id);
    store.swapChat(fromId, next.id);
    moved = true;
    paused.finish();
    if (useStore.getState().view === 'command') store.focusChatOnWall(next.id, { keepLayout: true, replaces: fromId });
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
      // Not a refresh: a list from the other computer may not hold the new chat yet, and would close its pane.
      useStore.setState((s) => ({ sessions: s.sessions.filter((x) => x.id !== fromId) }));
    }
  } catch (e) {
    store.pushToast('error', moved ? 'The draft moved, but the original chat was kept.' : e instanceof Error ? e.message : String(e));
  } finally {
    if (!moved) paused.resume();
  }
}

/** The configuration panel's computer and folder menu: this computer or a connected one, each with its folders. */
export function RunOnPicker({ session, disabled, chip }: { session: Session | null; disabled?: boolean; chip?: boolean }) {
  useTexts();
  const computers = useStore((s) => s.computers);
  const catalogs = useStore((s) => s.computerCatalogs);
  const folders = useStore((s) => s.settings?.workspaces) ?? [];
  const shown = useRunOnShown();
  useFleetProfile();
  const pop = usePopover(320, 480);
  const [busy, setBusy] = useState(false);
  // The computer being moved to (null: this one), shown on the chip while the move runs.
  const [moving, setMoving] = useState<string | null | undefined>(undefined);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const fleetChosen = useFleet((f) => (session ? !!f.chosen[session.id] : false));
  const fleetCount = useFleet((f) => Object.values(f.hosts).filter((h) => h.model && !h.paused).length);
  const chooseFleet = useFleet((f) => f.choose);
  // Fleet is an experiment (Settings > Experimental): Run on offers it only while its page is on.
  const fleetOn = useStore((s) => viewEnabled('fleet', s.settings));
  // The gate reads the plan when the menu opens, so an upgrade in another window counts at once.
  useEffect(() => {
    if (!pop.open) return;
    let live = true;
    window.nekko.cloudStatus?.().then((s) => { if (live) setCloud(s); }).catch(() => {});
    return () => { live = false; };
  }, [pop.open]);
  if (!shown || !canMoveChat(session)) return null;
  const here = computerIdOf(session.id);
  const current = computers.find((c) => c.id === (moving === undefined ? here : moving)) ?? null;
  const onFleet = routesThroughFleet(session, fleetOn, fleetChosen);
  const gate = onFleet ? 'ready' : fleetGate(cloud, computers);
  const pick = async (computerId: string | null, folderId?: string) => {
    pop.setOpen(false);
    chooseFleet(session.id, false);
    if (busy) return;
    if (computerId === here && !folderId) return;
    setBusy(true);
    setMoving(computerId);
    try { await moveBlankChat(session.id, computerId, folderId); } finally { setBusy(false); setMoving(undefined); }
  };
  const pickFleet = () => {
    if (!fleetCount) { pop.setOpen(false); useStore.getState().setView('fleet'); return; }
    chooseFleet(session.id, true);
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
      <button ref={pop.anchor} type="button" className={chip ? 'ctl-menu lifted-chip min-w-0 max-w-40' : 'quiet-field flex min-w-0 items-center justify-between gap-2 text-xs'} disabled={disabled || busy} aria-haspopup="menu" aria-expanded={pop.open}
        aria-label={`${tx('Run on')}: ${onFleet ? tx('Fleet') : current?.name ?? thisComputerName()}`} title={onFleet ? tx('Fleet sends to a computer that can handle it') : tx('The computer this chat runs on')}
        data-run-on={onFleet ? 'fleet' : here ?? 'here'} onClick={() => pop.setOpen((o) => !o)}>
        {onFleet
          ? <span className="flex min-w-0 items-center gap-1"><FleetColorIcon className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{tx('Fleet')}</span></span>
          : <ComputerChip computer={current} />}
        <span className="ctl-caret">▾</span>
      </button>
      {pop.open && createPortal(
        <div ref={pop.pop} style={pop.style} className="card fixed z-[100] overflow-y-auto p-1 shadow-(--shadow-float)" role="menu" aria-label={tx('Run on')} data-run-on-menu data-mode-panel>
          {fleetOn && <FleetChoice gate={gate} on={onFleet} count={fleetCount} busy={busy} row={row}
            onPick={pickFleet} onClose={() => pop.setOpen(false)} />}
          {fleetOn && <p className="quiet-group-label-dense px-2 pt-3 pb-1">{tx('Computers')}</p>}
          <button type="button" role="menuitemradio" aria-checked={!here && !onFleet} className={row} disabled={busy} data-run-on-choice="here" onClick={() => void pick(null)}>
            <span className="min-w-0 flex-1"><ComputerChip computer={null} /></span>
            {!here && !onFleet && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
          </button>
          {here && folderRows(null, folders, true)}
          {computers.map((c) => {
            const block = computerBlock(c);
            const theirs = catalogs[c.id]?.workspaces ?? [];
            return (
              <div key={c.id} role="none">
                <button type="button" role="menuitemradio" aria-checked={here === c.id && !onFleet} className={row} disabled={busy || !!block} title={block ?? undefined} data-run-on-choice={c.id}
                  onClick={() => void pick(c.id)}>
                  <span className="min-w-0 flex-1"><ComputerChip computer={c} />{block && <span className="block text-2xs text-ink-faint">{block}</span>}</span>
                  {here === c.id && !onFleet && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
                {/* A chat there takes its folder at creation, so its folders live here, not in the folder picker. */}
                {theirs.length > 0 && folderRows(c.id, theirs, !block)}
              </div>
            );
          })}
          {fleetOn && <div className="px-2 pt-2 pb-1">
            <button type="button" className="text-xs font-medium text-accent hover:underline" data-run-on-manage-fleet onClick={() => { pop.setOpen(false); useStore.getState().setView('fleet'); }}>{tx('Manage Fleet')}</button>
          </div>}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * Fleet at the top of Run on (#5130): placed on a computer that can handle it when
 * the prompt is sent. Locked without Pro or a server of your own, with both
 * ways in; the named computers below stay usable either way.
 */
function FleetChoice({ gate, on, count, busy, row, onPick, onClose }: {
  gate: 'ready' | 'locked'; on: boolean; count: number; busy: boolean; row: string;
  onPick: () => void; onClose: () => void;
}) {
  if (gate === 'locked') {
    return <div data-run-on-fleet="locked">
      <div className={`${row} cursor-default hover:bg-transparent`} role="menuitem" aria-disabled>
        <FleetColorIcon className="h-3.5 w-3.5 shrink-0 opacity-60" />
        <span className="min-w-0 flex-1"><span className="block text-ink-faint">{tx('Fleet')}</span><span className="block text-2xs text-ink-faint">{FLEET_LOCKED}</span></span>
      </div>
      <div className="flex gap-4 pb-1 pl-7 text-xs">
        <button type="button" className="font-medium text-accent hover:underline" data-fleet-see-plans onClick={() => { onClose(); openSettingsGroup('plan'); }}>{tx('See plans')}</button>
        <button type="button" className="font-medium text-accent hover:underline" data-fleet-own-server onClick={() => { onClose(); void window.nekko.openPath(OWN_SERVER_URL).catch(() => {}); }}>{tx('Use my own server')}</button>
      </div>
    </div>;
  }
  return <div data-run-on-fleet={on ? 'on' : 'ready'}>
    <button type="button" role="menuitemradio" aria-checked={on} className={`${row} ${on ? 'bg-(--accent-soft)' : ''}`} disabled={busy} data-run-on-choice="fleet" onClick={onPick}>
      <FleetColorIcon className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className={`block ${on ? 'text-accent' : ''}`}>{tx('Fleet')}</span>
        <span className="block text-2xs text-ink-faint">{count ? tx('Sends to a computer that can handle it, or queues') : tx('Choose its computers on the Fleet page')}</span>
      </span>
      {on ? <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" /> : count > 0 && <span className="shrink-0 text-2xs text-ink-faint">{count} {count === 1 ? 'computer' : 'computers'}</span>}
    </button>
  </div>;
}
