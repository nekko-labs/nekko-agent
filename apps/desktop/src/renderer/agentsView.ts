import { useSyncExternalStore } from 'react';
import type { AgentsView } from '@nekko-agent/shared';

/*
 * How Nekko's own Agents page shows open chats (#4957): the board (default),
 * or tabs across the top. Like the plugin layout it is the engine's
 * customizations document, kept on this computer only (never synced or
 * exported), with a copy here for the first frame. A plugin layout, when one
 * is chosen and draws, replaces both.
 */

const KEY = 'nekko.agentsView';
const listeners = new Set<() => void>();
let current: AgentsView = read();

function read(): AgentsView {
  try { return window.localStorage.getItem(KEY) === 'tabs' ? 'tabs' : 'board'; } catch { return 'board'; }
}

function publish(next: AgentsView) {
  if (next === current) return;
  current = next;
  try {
    if (next === 'tabs') window.localStorage.setItem(KEY, next); else window.localStorage.removeItem(KEY);
  } catch { /* best effort */ }
  listeners.forEach((l) => l());
}

/** The engine's document arrived or changed (`customizations:changed`). */
export function takeAgentsView(next: unknown) {
  publish(next === 'tabs' ? 'tabs' : 'board');
}

/** Shows the Agents page as the board or as tabs. Kept on this computer. */
export async function setAgentsView(view: AgentsView): Promise<void> {
  publish(view);
  const doc = await window.nekko?.updateCustomizations?.({ agentsView: view });
  if (doc) takeAgentsView(doc.agentsView);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useAgentsView(): AgentsView {
  return useSyncExternalStore(subscribe, () => current, () => 'board');
}
