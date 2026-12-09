import type { LivePreview } from './chatArtifacts.js';
import { isServableHtml } from '@nekko-agent/shared';
import { normalizePath } from './artifactPaths.js';

/**
 * Keeping a design that a chat opened rendering (#4740). Two things go away
 * under a link in the transcript:
 *
 * - a page the app serves itself (the preview server keeps a bounded set), and
 * - a dev server the agent started, which stops with the chat.
 *
 * Both are checked here, in pure functions the cards share.
 */

/** How often a card that shows a served page asks whether the server still has it. */
export const ALIVE_CHECK_MS = 30_000;
/** How often a card waits for a dev server it asked Nekko to start again. */
export const PROBE_EVERY_MS = 1500;
/** How long it waits before saying it did not come back. */
export const START_GIVE_UP_MS = 3 * 60_000;

/**
 * An .html file in the chat that a dev-server link points at, so the page can
 * be served by the app's own preview server when the dev server is gone. The
 * link's path names the file (`/nekko-designs/checkout.html`) or a folder
 * whose `index.html` it means (`/`, `/docs/`). When more than one known file
 * ends that way, the newest one the chat touched wins. Null when none does,
 * never a guess from the file's name alone.
 */
export function staticFallbackPath(live: Pick<LivePreview, 'url'>, known: readonly string[]): string | null {
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(live.url).pathname); } catch { return null; }
  const tail = normalizePath(pathname).toLowerCase();
  const wanted = /\.html?$/.test(tail) ? tail : `${tail === '/' ? '' : tail}/index.html`;
  if (!wanted.startsWith('/') || wanted === '/') return null;
  for (let i = known.length - 1; i >= 0; i--) {
    const path = known[i]!;
    if (isServableHtml(path) && normalizePath(path).toLowerCase().endsWith(wanted)) return path;
  }
  return null;
}

/**
 * The page a dev-server link means as a path under the chat's folder (`/nekko-designs/checkout.html` becomes
 * `nekko-designs/checkout.html`, `/docs/` becomes `docs/index.html`), for the locate chain when the server is
 * gone and no file the chat touched matches (#4465). Null for the bare root or a link that names no page.
 */
export function pageUnderFolder(live: Pick<LivePreview, 'url'>): string | null {
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(live.url).pathname); } catch { return null; }
  const tail = normalizePath(pathname).replace(/^\/+/, '');
  if (!tail || tail.split('/').includes('..')) return null;
  return /\.html?$/i.test(tail) ? tail : `${tail.replace(/\/+$/, '')}/index.html`;
}

/** Where a dev-server link's card is: probing it, up, down, or waiting for it to come back. */
export type DevLinkPhase = 'checking' | 'up' | 'down' | 'starting' | 'gave-up';

export type DevLinkEvent =
  | { type: 'probed'; up: boolean }
  | { type: 'asked' }
  | { type: 'tick'; elapsedMs: number };

/** The card's next phase after something happened. Probing never starts a process: only `asked` (a click) does. */
export function nextDevLinkPhase(phase: DevLinkPhase, event: DevLinkEvent): DevLinkPhase {
  switch (event.type) {
    case 'probed':
      if (event.up) return 'up';
      return phase === 'starting' ? 'starting' : phase === 'gave-up' ? 'gave-up' : 'down';
    case 'asked': return phase === 'down' || phase === 'gave-up' ? 'starting' : phase;
    case 'tick': return phase === 'starting' && event.elapsedMs >= START_GIVE_UP_MS ? 'gave-up' : phase;
  }
}

export interface StartProgress {
  /** Steps of the restart, each done, current or waiting. */
  steps: Array<{ label: string; state: 'done' | 'current' | 'waiting' }>;
  /** 0 to 100 across the steps: the share of them finished, never an invented estimate. */
  percent: number;
}

/**
 * The steps of bringing a stopped dev server back, from what has really
 * happened: the person asked Nekko, Nekko started something (a new chat turn
 * is running), and the address answers.
 */
export function startProgress(phase: DevLinkPhase, working: boolean): StartProgress {
  const labels = ['Asked Nekko to start it', 'Nekko is starting the server', 'Waiting for it to answer'];
  const done = phase === 'up' ? 3 : phase === 'starting' || phase === 'gave-up' ? working ? 1 : 2 : 0;
  // Asked is done as soon as the click sent the message; starting is current while the chat works, then waiting for the address.
  const steps = labels.map((label, i) => ({ label, state: (i < done ? 'done' : i === done ? 'current' : 'waiting') as 'done' | 'current' | 'waiting' }));
  return { steps, percent: Math.round((done / labels.length) * 100) };
}

/** The message that asks Nekko to bring a stopped dev server back; it goes through the chat's own approvals. */
export function restartRequest(url: string): string {
  return `The preview at ${url} is not running any more (dev servers stop with the chat). Start it again with the same command in the same folder, and tell me when it answers.`;
}
