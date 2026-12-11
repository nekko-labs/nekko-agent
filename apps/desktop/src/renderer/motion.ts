import type { AppSettings } from '@nekko-agent/shared';

/**
 * Reduced motion, one answer for the whole renderer: the OS preference, or
 * Settings > Look and layout > Accessibility > Reduce motion set to Always.
 * The setting can only add reduction: someone who asked their OS for less
 * motion never gets it back from an app toggle.
 *
 * `reducedMotionQuery()` stands in for `matchMedia('(prefers-reduced-motion: reduce)')`:
 * the same `matches` and `change` listener, so a call site swaps one for the other.
 * CSS reads the same choice from `html[data-reduce-motion="always"]`.
 */
const QUERY = '(prefers-reduced-motion: reduce)';

export type ReduceMotion = NonNullable<AppSettings['reduceMotion']>;

let always = false;
const listeners = new Set<() => void>();

/** Apply Settings' choice: marks the root for CSS and tells live listeners. */
export function applyReduceMotion(choice: AppSettings['reduceMotion']): void {
  const next = choice === 'always';
  const root = typeof document !== 'undefined' ? document.documentElement : undefined;
  if (root?.dataset) {
    if (next) root.dataset.reduceMotion = 'always';
    else delete root.dataset.reduceMotion;
  }
  if (next === always) return;
  always = next;
  for (const fn of [...listeners]) fn();
}

export interface MotionQuery {
  readonly matches: boolean;
  addEventListener(type: 'change', fn: () => void): void;
  removeEventListener(type: 'change', fn: () => void): void;
}

export function reducedMotionQuery(): MotionQuery {
  const os = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null;
  return {
    get matches() { return always || !!os?.matches; },
    addEventListener(type, fn) {
      if (type !== 'change') return;
      os?.addEventListener?.('change', fn);
      listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type !== 'change') return;
      os?.removeEventListener?.('change', fn);
      listeners.delete(fn);
    },
  };
}

/** True when motion should be reduced right now. */
export const reducedMotion = (): boolean => reducedMotionQuery().matches;
