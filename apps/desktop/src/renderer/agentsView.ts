import { useSyncExternalStore } from 'react';
import { THEME_ARRANGEMENTS, type AgentsView } from '@nekko-agent/shared';
import { useArrangement } from './arrangement.js';

/*
 * How Nekko's own Agents page shows open chats (#4957): the board (default),
 * or tabs across the top. Like the plugin layout it is the engine's
 * customizations document, kept on this computer only (never synced or
 * exported), with a copy here for the first frame. A plugin layout, when one
 * is chosen and draws, replaces both.
 *
 * Two layers (#4960): the person's own choice, `board` or `tabs` once they
 * made one, and under it the arrangement the chosen plugin theme names. Their
 * own wins; with none, the arrangement decides, else the board.
 */

const KEY = 'nekko.agentsView';
const listeners = new Set<() => void>();
/** The person's own choice; null until they made one. */
let own: AgentsView | null = read();

function read(): AgentsView | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'tabs' || v === 'board' ? v : null;
  } catch { return null; }
}

function publish(next: AgentsView | null) {
  if (next === own) return;
  own = next;
  try {
    if (next) window.localStorage.setItem(KEY, next); else window.localStorage.removeItem(KEY);
  } catch { /* best effort */ }
  listeners.forEach((l) => l());
}

/** The engine's document arrived or changed (`customizations:changed`). */
export function takeAgentsView(next: unknown) {
  publish(next === 'tabs' || next === 'board' ? next : null);
}

/** Shows the Agents page as the board or as tabs: the person's own choice. Kept on this computer. */
export async function setAgentsView(view: AgentsView): Promise<void> {
  publish(view);
  const doc = await window.nekko?.updateCustomizations?.({ agentsView: view });
  if (doc) takeAgentsView(doc.agentsView);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** What is drawn: the person's own choice, else the chosen theme's arrangement, else the board. */
export function useAgentsView(): AgentsView {
  const mine = useSyncExternalStore(subscribe, () => own, () => null);
  const arrangement = useArrangement();
  return mine ?? (arrangement ? THEME_ARRANGEMENTS[arrangement].agentsView : 'board');
}
