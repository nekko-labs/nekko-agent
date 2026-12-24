import type { CloudStatus } from '@nekko-agent/shared';

export interface Glance { text: string; tone: 'ok' | 'attention' | 'quiet' }

/** Sync in a few words, for the sidebar and the Sync panel's line. `attention` is something only the person can do. */
export function syncGlance(s: CloudStatus | null): Glance {
  if (!s?.signedIn) return { text: 'Off', tone: 'quiet' };
  const waiting = s.sync.devices.filter((d) => !d.trusted && !d.revoked && !d.thisDevice && d.askedToJoin).length;
  if (waiting) return { text: waiting === 1 ? '1 waiting to join' : `${waiting} waiting to join`, tone: 'attention' };
  switch (s.sync.phase) {
    case 'needs-join': return { text: 'Add this computer', tone: 'attention' };
    case 'awaiting-approval': return { text: 'Waiting for approval', tone: 'attention' };
    case 'error': return { text: 'Needs attention', tone: 'attention' };
    case 'syncing': return { text: 'Syncing', tone: 'ok' };
    case 'idle': return { text: 'Up to date', tone: 'ok' };
    case 'paused': return { text: 'Paused', tone: 'quiet' };
    default: return { text: 'Off', tone: 'quiet' };
  }
}

export const planWord = (plan?: string): string => (plan === 'team' ? 'Enterprise' : plan === 'pro' ? 'Pro' : 'Free');

/** The line under your name in the sidebar. */
export function accountLine(s: CloudStatus | null): string {
  if (!s?.signedIn) return 'Sync, Fleet and more';
  const sync = syncGlance(s);
  return sync.tone === 'attention' ? sync.text : `${planWord(s.account?.plan)} · ${sync.tone === 'ok' ? sync.text : `Sync ${sync.text.toLowerCase()}`}`;
}

/** Whole days, weeks, months or years, the largest that reads well. */
export function howLong(from: number, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - from) / 86_400_000));
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (days < 1) return 'Today';
  if (days < 14) return say(days, 'day');
  if (days < 60) return say(Math.floor(days / 7), 'week');
  const months = Math.floor(days / 30.44);
  return months < 24 ? say(months, 'month') : say(Math.floor(days / 365.25), 'year');
}
