import React, { useEffect } from 'react';
import { activeProfile } from '../profiles.js';
import { useStore, viewEnabled } from '../store.js';
import { allocationReady, allocationRevision, removePlaced, fleetHosts, useFleet, type Queued } from '../fleet.js';
import { FleetBusy, dispatch, estimate, here, writable, type Tier } from '../views/fleetRouting.js';
import { FleetColorIcon } from '../navIcons.js';
import { HoverTip } from './HoverTip.js';

const sending = new Set<string>();
const FINDING = 'Finding a computer that can handle this…';
/** How often the queue looks for a computer that can handle the next prompt. */
export const QUEUE_EVERY_MS = 15_000;

/** Place `prompt` on a computer that can handle it, as a new chat that takes `sessionId`'s place. Throws FleetBusy when none is available. */
async function place(sessionId: string, prompt: string, effort: Tier): Promise<string> {
  const profile = useFleet.getState().profile;
  if (!await allocationReady(true) || useFleet.getState().profile !== profile) throw new FleetBusy();
  const revision = allocationRevision();
  const fleet = useFleet.getState();
  const store = useStore.getState();
  const pool = [{ id: here, name: 'This computer' }, ...store.computers.filter(writable)];
  const r = await dispatch(window.nekko, fleetHosts(fleet.hosts, pool), prompt, effort, fleet.preference,
    () => useFleet.getState().profile === profile && allocationRevision() === revision, activeProfile(store.settings).id);
  if (useFleet.getState().profile !== profile) return r.host.name;
  fleet.choose(sessionId, false);
  fleet.placed({ sessionId: r.sessionId, hostId: r.host.id, hostName: r.host.name, effort: r.effort, reason: r.reason, title: prompt.slice(0, 80), at: Date.now() });
  await store.refreshSessions().catch(() => {});
  store.swapChat(sessionId, r.sessionId);
  // The blank chat is replaced, never left behind, unless something was typed into it meanwhile.
  void window.nekko.deleteSession(sessionId, { onlyIfNoComposerDraft: true }).then(() => store.refreshSessions()).catch(() => {});
  return r.host.name;
}

/**
 * Send a blank chat's first prompt through Fleet (#5130): the prompt goes to a
 * computer that can handle it as a new chat there, which takes this chat's
 * place. When none is available it waits in Fleet's queue (#5217) and goes as
 * soon as one is; the draft moves into the queue and Cancel puts it back.
 */
export async function sendThroughFleet({ sessionId, text, attachments, clear }: {
  sessionId: string; text: string; attachments: number; clear: () => void;
}): Promise<boolean> {
  const fleet = useFleet.getState();
  if (attachments) { fleet.refuse(sessionId, 'Fleet sends text only for now. Remove the attachments or pick a computer.'); return false; }
  const prompt = text.trim();
  if (!prompt || sending.has(sessionId)) return false;
  if (fleet.queue.some((q) => q.sessionId === sessionId)) { fleet.refuse(sessionId, 'This chat already has a prompt waiting. Cancel it to send another.'); return false; }
  sending.add(sessionId);
  fleet.refuse(sessionId, FINDING);
  // The router sizes the task from the prompt; there is no choice to make (#5220).
  const effort = estimate(prompt);
  try {
    await place(sessionId, prompt, effort);
    clear();
    if (useStore.getState().view === 'command') useStore.getState().focusChatOnWall(useFleet.getState().placements[0]?.sessionId ?? sessionId, { keepLayout: true });
    return true;
  } catch (e) {
    if (useFleet.getState().profile !== fleet.profile) return false;
    if (e instanceof FleetBusy) {
      fleet.enqueue({ sessionId, text: prompt, effort });
      fleet.refuse(sessionId, null);
      clear();
      return true;
    }
    fleet.refuse(sessionId, e instanceof Error ? e.message : String(e));
    return false;
  } finally {
    sending.delete(sessionId);
  }
}

let running = false;

/** Try each waiting prompt in order; one that no computer can handle yet stays in its place. */
export async function drainQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const { profile, queue } = useFleet.getState();
    for (const item of queue) {
      if (useFleet.getState().profile !== profile) break;
      if (!useFleet.getState().queue.some((q) => q.id === item.id)) continue; // cancelled meanwhile
      try {
        const host = await placeQueued(item);
        if (host) useStore.getState().pushToast('success', `Sent to ${host}: ${item.text.slice(0, 60)}`);
      } catch (e) {
        if (e instanceof FleetBusy) continue;
        // Delivery is uncertain: never resend. Say where to look and drop it from the queue.
        removePlaced(profile, item.id);
        useStore.getState().pushToast('error', e instanceof Error ? e.message : String(e));
      }
    }
  } finally { running = false; }
}

async function placeQueued(item: Queued): Promise<string | null> {
  sending.add(item.sessionId);
  try {
    // Take it off the queue only once it is placed, so a cancel during the check wins.
    const profile = useFleet.getState().profile;
    const host = await place(item.sessionId, item.text, item.effort);
    removePlaced(profile, item.id);
    return host;
  } finally { sending.delete(item.sessionId); }
}

/** Run Fleet's queue while the app is open (mounted once, in App). */
export function useFleetQueue(): void {
  const waiting = useFleet((f) => f.queue.length > 0);
  const on = useStore((s) => viewEnabled('fleet', s.settings));
  useEffect(() => {
    if (!waiting || !on) return;
    const t = setInterval(() => { void drainQueue(); }, QUEUE_EVERY_MS);
    return () => clearInterval(t);
  }, [waiting, on]);
}

/**
 * Cancel a waiting prompt; returns its text so the composer can take it back.
 * Not while it is being sent: that would put back a prompt that has gone.
 */
export function cancelQueued(id: string): string | null {
  const item = useFleet.getState().queue.find((q) => q.id === id);
  if (!item) return null;
  if (sending.has(item.sessionId)) { useStore.getState().pushToast('info', 'It is being sent now, so it can’t be cancelled.'); return null; }
  return useFleet.getState().dequeue(id)?.text ?? null;
}

/** The chat's Fleet state above its composer: finding, queued, or why it did not go. */
export function FleetRefused({ sessionId, onSend, onRestore }: { sessionId: string; onSend: () => void; onRestore: (text: string) => void }) {
  const why = useFleet((f) => f.refused[sessionId]);
  const chosen = useFleet((f) => !!f.chosen[sessionId]);
  const queued = useFleet((f) => f.queue.find((q) => q.sessionId === sessionId));
  const ahead = useFleet((f) => (queued ? f.queue.findIndex((q) => q.id === queued.id) : 0));
  if (queued) {
    const cancel = (pick: boolean) => {
      const text = cancelQueued(queued.id);
      if (pick) useFleet.getState().choose(sessionId, false);
      if (text) onRestore(text);
    };
    return (
      <div role="status" data-fleet-queued className="flex min-w-0 items-center gap-2 px-3 pb-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-ink-soft" title={queued.text}>
          <span style={{ color: 'var(--warning-text)' }}>No computer that can handle this is available.</span>{' '}
          Queued{ahead > 0 ? `, ${ahead} ahead` : ''}: it sends when one is.
        </span>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-cancel onClick={() => cancel(false)}>Cancel</button>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-pick onClick={() => cancel(true)}>Pick a computer</button>
      </div>
    );
  }
  if (!why || !chosen) return null;
  const finding = why === FINDING;
  return (
    <div role="status" data-fleet-refused className="flex min-w-0 items-center gap-2 px-3 pb-2 text-xs">
      <span className="min-w-0 flex-1" style={{ color: finding ? 'var(--ink-faint)' : 'var(--warning-text)' }}>{why}</span>
      {!finding && <>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-retry onClick={onSend}>Try again</button>
        <button type="button" className="btn shrink-0 py-0.5 text-2xs" data-fleet-pick onClick={() => useFleet.getState().choose(sessionId, false)}>Pick a computer</button>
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
