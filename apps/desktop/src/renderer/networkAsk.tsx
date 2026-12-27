import React from 'react';
import { create } from 'zustand';
import type { LocalRelayStatus, NetworkAskListener, NetworkAskStatus } from '@nekko-agent/shared';
import { tx, useTexts } from './texts.js';

/**
 * Features that wait because opening them makes Windows or macOS ask about network access
 * (spec/platform/network-access-prompts.md). `NetworkAskDialog` says what the
 * access is for first; the settings rows show `NetworkAskNote` until it is answered.
 */
interface NetworkAsk {
  /** macOS is the one that asks; otherwise Windows. */
  mac: boolean;
  waiting: NetworkAskListener[];
  /** Put off with Not now: the window doesn't open for these by itself. */
  later: NetworkAskListener[];
  /** Opened from a settings row, whatever was put off. */
  review: boolean;
}

export const useNetworkAsk = create<NetworkAsk>(() => ({ mac: false, waiting: [], later: [], review: false }));

export const setNetworkAsk = (s: NetworkAskStatus | null | undefined): void =>
  useNetworkAsk.setState((now) => ({ mac: s?.system === 'macos', waiting: s?.waiting ?? [], later: s?.later ?? [], review: now.review && !!s?.waiting?.length }));

/** Whether the window is due: something waits that was not put off, or a settings row asked for it. */
export const networkAskDue = (s: NetworkAsk): boolean => s.waiting.length > 0 && (s.review || s.waiting.some((id) => !s.later.includes(id)));

export async function answerNetworkAsk(ok: boolean): Promise<void> {
  const next = await window.nekko.networkAskAnswer(ok);
  // In one step: anything waiting in `answered` must not see the window closed before the answer.
  useNetworkAsk.setState({ waiting: next.waiting, later: next.later, review: false });
}

/** Once the window is answered: whether `id` may open now. */
const answered = (id: NetworkAskListener): Promise<boolean> =>
  new Promise((resolve) => {
    const look = (s: NetworkAsk): boolean => {
      if (s.waiting.includes(id) && networkAskDue(s)) return false;
      off();
      resolve(!s.waiting.includes(id));
      return true;
    };
    const off = useNetworkAsk.subscribe(look);
    look(useNetworkAsk.getState());
  });

/** Start the relay on this computer. When Windows is about to ask, waits for the person to read why and go on. */
export async function startLocalRelay(): Promise<LocalRelayStatus> {
  const started = await window.nekko.localRelayStart();
  if (started.running) return started;
  const ask = await window.nekko.networkAskStatus?.().catch(() => null);
  if (!ask?.waiting?.includes('local-relay')) return started;
  useNetworkAsk.setState({ ...ask, review: true });
  if (await answered('local-relay')) return window.nekko.localRelayStart();
  return { ...started, error: tx('Not started yet: Windows has to ask about network access first.') };
}

/** On a settings row whose feature waits for an OK. Nothing when it doesn't. */
export function NetworkAskNote({ id, className = 'mt-(--q-inline)' }: { id: NetworkAskListener; className?: string }) {
  useTexts();
  const waiting = useNetworkAsk((s) => s.waiting.includes(id));
  const mac = useNetworkAsk((s) => s.mac);
  if (!waiting) return null;
  return (
    <span data-network-ask-note={id} className={`${className} flex flex-wrap items-center gap-2 text-xs text-warning-text`}>
      {mac ? tx('Off for now: macOS has to ask about your local network first.') : tx('Off for now: Windows has to ask about network access first.')}
      <button type="button" className="btn btn-outline py-0.5 text-xs" onClick={() => useNetworkAsk.setState({ review: true })}>
        {tx('Review')}
      </button>
    </span>
  );
}
