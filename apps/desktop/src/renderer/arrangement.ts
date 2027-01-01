import { useSyncExternalStore } from 'react';
import { THEME_ARRANGEMENTS, type ThemeArrangement } from '@nekko-agent/shared';
import { setArrangementPieces } from './pluginPieces.js';

/*
 * The built-in arrangement, if any, of Nekko's own parts (#4960): for `editor`,
 * chats as tabs, the message box as a bottom panel and the status bar. It comes
 * from the chosen layout (#5471), else from the chosen plugin theme (kept for the
 * IDE theme of 1.0.0 until it moves to a layout). Derived while the layout or
 * theme is chosen and never written into the person's own choices, so turning
 * the plugin off or picking another puts theirs back. Their explicit choice for
 * each part (Look and layout, What shows) wins over it. One at a time.
 */

let fromTheme: ThemeArrangement | undefined;
let fromLayout: ThemeArrangement | undefined;
let current: ThemeArrangement | undefined;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

const named = (name: unknown): ThemeArrangement | undefined =>
  typeof name === 'string' && Object.hasOwn(THEME_ARRANGEMENTS, name) ? (name as ThemeArrangement) : undefined;

function recompute() {
  const next = fromLayout ?? fromTheme;
  if (next === current) return;
  current = next;
  setArrangementPieces(next ? THEME_ARRANGEMENTS[next].pieces : {});
  listeners.forEach((l) => l());
}

/** The chosen plugin theme's arrangement, or undefined for none (an unknown name counts as none). */
export function setArrangement(name: unknown) {
  fromTheme = named(name);
  recompute();
}

/** The chosen layout's arrangement, or undefined when it names none or isn't on. */
export function setLayoutArrangement(name: unknown) {
  fromLayout = named(name);
  recompute();
}

export const currentArrangement = (): ThemeArrangement | undefined => current;

export function useArrangement(): ThemeArrangement | undefined {
  return useSyncExternalStore(subscribe, () => current, () => undefined);
}
