import type { SimpleChoices } from '@nekko-agent/shared';

/*
 * What the Style plugins that are on say about pieces (#4335): a layer under
 * the person's own choices. The store fills it from the plugins'
 * contributions; What shows reads through it. No imports, so the store and
 * simpleMode can both use it.
 */

let layer: SimpleChoices = {};
let key = '{}';
const listeners = new Set<() => void>();

export const pluginPieces = (): SimpleChoices => layer;

export function setPluginPieces(next: SimpleChoices) {
  const k = JSON.stringify(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  if (k === key) return;
  key = k;
  layer = next;
  for (const l of listeners) l();
}

export function subscribePluginPieces(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
