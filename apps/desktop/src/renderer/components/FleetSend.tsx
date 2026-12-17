import React from 'react';
import { useStore } from '../store.js';
import { fleetHosts, useFleet } from '../fleet.js';
import { dispatch, estimate, here, writable, type Tier } from '../views/fleetRouting.js';
import { FleetColorIcon } from '../navIcons.js';
import { HoverTip } from './HoverTip.js';

const sending = new Set<string>();

/**
 * Send a blank chat's first prompt through Fleet (#5130): the prompt goes to a
 * free computer that fits as a new chat there, which takes this chat's place.
 * Nothing is sent when nothing fits; the draft stays and the reason shows.
 */
export async function sendThroughFleet({ sessionId, size, text, attachments, clear }: {
  sessionId: string; size: Tier | 'Auto'; text: string; attachments: number; clear: () => void;
}): Promise<boolean> {
  const fleet = useFleet.getState();
  if (attachments) { fleet.refuse(sessionId, 'Fleet sends text only for now. Remove the attachments or pick a computer.'); return false; }
  const prompt = text.trim();
  if (!prompt || sending.has(sessionId)) return false;
  const store = useStore.getState();
  const pool = [{ id: here, name: 'This computer' }, ...store.computers.filter(writable)];
  sending.add(sessionId);
  fleet.refuse(sessionId, 'Finding a free computer…');
  try {
    const effort = size === 'Auto' ? estimate(prompt) : size;
    const r = await dispatch(window.nekko, fleetHosts(fleet.hosts, pool), prompt, effort, fleet.preference);
    clear();
    fleet.choose(sessionId, null);
    fleet.placed({ sessionId: r.sessionId, hostId: r.host.id, hostName: r.host.name, effort: r.effort, reason: r.reason, title: prompt.slice(0, 80), at: Date.now() });
    await store.refreshSessions().catch(() => {});
    store.swapChat(sessionId, r.sessionId);
    if (useStore.getState().view === 'command') store.focusChatOnWall(r.sessionId, { keepLayout: true });
    // The blank chat is replaced, never left behind, unless something was typed into it meanwhile.
    void window.nekko.deleteSession(sessionId, { onlyIfNoComposerDraft: true }).then(() => store.refreshSessions()).catch(() => {});
    return true;
  } catch (e) {
    fleet.refuse(sessionId, e instanceof Error ? e.message : String(e));
    return false;
  } finally {
    sending.delete(sessionId);
  }
}

/** Why the last Fleet send from this chat did not go, with a way on. */
export function FleetRefused({ sessionId, onSend }: { sessionId: string; onSend: () => void }) {
  const why = useFleet((f) => f.refused[sessionId]);
  const chosen = useFleet((f) => !!f.chosen[sessionId]);
  if (!why || !chosen) return null;
  const finding = why.endsWith('…');
  return (
    <div role="status" data-fleet-refused className="flex min-w-0 items-center gap-2 px-3 pb-2 text-xs">
      <span className="min-w-0 flex-1" style={{ color: finding ? 'var(--ink-faint)' : 'var(--warning-text)' }}>{why}</span>
      {!finding && <>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-retry onClick={onSend}>Try again</button>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-pick onClick={() => useFleet.getState().choose(sessionId, null)}>Pick a computer</button>
      </>}
    </div>
  );
}

/** "Fleet chose Studio · Heavy" under a chat Fleet placed, with why behind a hover. */
export function FleetPlaced({ sessionId }: { sessionId: string }) {
  const p = useFleet((f) => f.placements.find((x) => x.sessionId === sessionId));
  if (!p) return null;
  return (
    <HoverTip label={p.reason} multiline>
      <span className="flex min-w-0 items-center gap-1 text-xs text-ink-faint" data-fleet-placed={p.hostId}>
        <FleetColorIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">Fleet chose <span className="text-ink-soft">{p.hostName}</span> · {p.effort}</span>
      </span>
    </HoverTip>
  );
}
