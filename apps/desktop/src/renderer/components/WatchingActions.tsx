import { useRef, useState } from 'react';
import { refreshAgentWatches, useAgentWatches, watchClock, watchName } from '../agentWatches.js';
import { ContextAction } from './ContextMenu.js';
import { tx, useTexts } from '../texts.js';

/** Use only watch cancellation, not Stop or Archive: the chat stays open. */
export async function cancelWatching(api: Pick<typeof window.nekko, 'listAgentWatches' | 'cancelAgentWatch'>, sessionId: string, watchId?: string) {
  const watches = await api.listAgentWatches(sessionId);
  if (!Array.isArray(watches)) throw new Error(tx('The computer did not return its watchers.'));
  const active = watches.filter(w => w.status === 'active' && (!watchId || w.id === watchId));
  const results = await Promise.allSettled(active.map(w => api.cancelAgentWatch(sessionId, w.id)));
  // A watch may finish between reading the list and cancelling it. Count only
  // failed cancellations that still have something armed on the computer.
  const failed = active.filter((_w, i) => results[i].status === 'rejected');
  if (!failed.length) return;
  const remaining = await api.listAgentWatches(sessionId);
  if (!Array.isArray(remaining) || remaining.some(w => w.status === 'active' && failed.some(f => f.id === w.id))) {
    throw new Error(tx('Some watchers could not be cancelled. Try again.'));
  }
}

function WatchPicker({ sessionId, busy, onCancel }: { sessionId: string; busy: boolean; onCancel: (watchId: string) => void }) {
  const watches = useAgentWatches(sessionId).filter(w => w.status === 'active');
  return watches.length ? <>{watches.map(w => {
    const pr = w.kind === 'pr' ? w.url?.match(/\/pull\/(\d+)(?:[/?#]|$)/)?.[1] : undefined;
    const detail = watchClock({ action: 'create', kind: w.kind, prompt: '' }, w, Date.now())?.text;
    const label = w.kind === 'clip' ? tx('clip') : w.kind === 'background' ? watchName(w) : watchName(w).toLowerCase();
    return <ContextAction key={w.id} disabled={busy} onClick={() => onCancel(w.id)}>
      <span className="block break-words">{tx('Cancel {label}', { label })}{pr ? ` · PR #${pr}` : ''}</span>
      <span className="block text-ink-faint">{detail ?? w.id.slice(0, 8)}</span>
    </ContextAction>;
  })}</> : <p className="px-3 py-2 text-xs text-ink-faint" role="status">{tx('No active watchers loaded.')}</p>;
}

export function WatchingActions({ sessionId, canMarkDone, onChanged }: {
  sessionId: string;
  canMarkDone: boolean;
  onChanged: () => Promise<unknown>;
}) {
  useTexts();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const cancel = async (watchId?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try {
      await cancelWatching(window.nekko, sessionId, watchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      refreshAgentWatches(sessionId);
      try { await onChanged(); }
      catch { setError(current => current ?? tx('Could not refresh the chat.')); }
      finally { inFlight.current = false; setBusy(false); }
    }
  };
  return <div data-watching-actions>
    <ContextAction disabled={busy} onClick={() => setChoosing(!choosing)}>{choosing ? tx('Hide watchers') : tx('Cancel watchers…')}</ContextAction>
    {choosing && <WatchPicker sessionId={sessionId} busy={busy} onCancel={id => void cancel(id)} />}
    {canMarkDone && <ContextAction disabled={busy} onClick={() => void cancel()}>{tx('Mark as done')}</ContextAction>}
    {error && <p className="px-3 py-2 text-xs text-danger-text" role="alert">{error}</p>}
  </div>;
}
