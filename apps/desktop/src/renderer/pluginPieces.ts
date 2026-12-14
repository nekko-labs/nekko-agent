import type { SimpleChoices } from '@nekko-agent/shared';

/*
 * What the Style plugins that are on say about pieces (#4335): a layer under
 * the person's own choices. The store fills it from the plugins'
 * contributions; What shows reads through it. The arrangement a chosen theme
 * names (#4960) adds its pieces under the plugin's own. No imports but types,
 * so the store and simpleMode can both use it.
 */

let plugins: SimpleChoices = {};
let arranged: SimpleChoices = {};
let layer: SimpleChoices = {};
let key = '{}';
const listeners = new Set<() => void>();

export const pluginPieces = (): SimpleChoices => layer;

function merge() {
  const next = { ...arranged, ...plugins };
  const k = JSON.stringify(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  if (k === key) return;
  key = k;
  layer = next;
  for (const l of listeners) l();
}

export function setPluginPieces(next: SimpleChoices) {
  plugins = next;
  merge();
}

/** The pieces the chosen theme's arrangement turns on; `{}` when it names none. */
export function setArrangementPieces(next: SimpleChoices) {
  arranged = next;
  merge();
}

export function subscribePluginPieces(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
