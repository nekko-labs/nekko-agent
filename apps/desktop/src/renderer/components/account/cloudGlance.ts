import type { CloudStatus } from '@nekko-agent/shared';
import { tx } from '../../texts.js';

export interface Glance { text: string; tone: 'ok' | 'attention' | 'quiet' }

/** Sync in a few words, for the sidebar and the Sync panel's line. `attention` is something only the person can do. */
export function syncGlance(s: CloudStatus | null): Glance {
  if (!s?.signedIn) return { text: tx('Off'), tone: 'quiet' };
  const waiting = s.sync.devices.filter((d) => !d.trusted && !d.revoked && !d.thisDevice && d.askedToJoin).length;
  if (waiting) return { text: waiting === 1 ? tx('1 waiting to join') : tx('{n} waiting to join', { n: waiting }), tone: 'attention' };
  switch (s.sync.phase) {
    case 'needs-join': return { text: tx('Add this computer'), tone: 'attention' };
    case 'awaiting-approval': return { text: tx('Waiting for approval'), tone: 'attention' };
    case 'error': return { text: tx('Needs attention'), tone: 'attention' };
    case 'syncing': return { text: tx('Syncing'), tone: 'ok' };
    case 'idle': return { text: tx('Up to date'), tone: 'ok' };
    case 'paused': return { text: tx('Paused'), tone: 'quiet' };
    default: return { text: tx('Off'), tone: 'quiet' };
  }
}

export const planWord = (plan?: string): string => (plan === 'team' ? tx('Enterprise') : plan === 'pro' ? tx('Pro') : tx('Free'));

/** The line under your name in the sidebar. */
export function accountLine(s: CloudStatus | null): string {
  if (!s?.signedIn) return tx('Sync, Fleet and more');
  const sync = syncGlance(s);
  return sync.tone === 'attention' ? sync.text : `${planWord(s.account?.plan)} · ${sync.tone === 'ok' ? sync.text : s.sync.phase === 'paused' ? tx('Sync paused') : tx('Sync off')}`;
}

/** Whole days, weeks, months or years, the largest that reads well. */
export function howLong(from: number, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - from) / 86_400_000));
  if (days < 1) return tx('Today');
  if (days < 14) return days === 1 ? tx('1 day') : tx('{n} days', { n: days });
  if (days < 60) return tx('{n} weeks', { n: Math.floor(days / 7) });
  const months = Math.floor(days / 30.44);
  if (months < 24) return months === 1 ? tx('1 month') : tx('{n} months', { n: months });
  const years = Math.floor(days / 365.25);
  return years === 1 ? tx('1 year') : tx('{n} years', { n: years });
}
