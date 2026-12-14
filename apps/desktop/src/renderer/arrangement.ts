import { useSyncExternalStore } from 'react';
import { THEME_ARRANGEMENTS, type ThemeArrangement } from '@nekko-agent/shared';
import { setArrangementPieces } from './pluginPieces.js';

/*
 * The built-in arrangement the chosen plugin theme names (#4960), if any: for
 * `editor`, chats as tabs, the message box as a bottom panel and the status
 * bar. Derived while the theme is chosen and never written into the person's
 * own choices, so turning the plugin off or picking another theme puts their
 * own back. Their explicit choice for each part (Look and layout, What shows)
 * wins over it. One arrangement at a time: a theme names one.
 */

let current: ThemeArrangement | undefined;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The chosen theme's arrangement, or undefined for none (an unknown name counts as none). */
export function setArrangement(name: unknown) {
  const next = typeof name === 'string' && Object.hasOwn(THEME_ARRANGEMENTS, name) ? (name as ThemeArrangement) : undefined;
  if (next === current) return;
  current = next;
  setArrangementPieces(next ? THEME_ARRANGEMENTS[next].pieces : {});
  listeners.forEach((l) => l());
}

export const currentArrangement = (): ThemeArrangement | undefined => current;

export function useArrangement(): ThemeArrangement | undefined {
  return useSyncExternalStore(subscribe, () => current, () => undefined);
}
