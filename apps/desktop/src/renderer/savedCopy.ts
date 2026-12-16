import type { Session } from '@nekko-agent/shared';

/** "10:42" today, "Dec 14, 10:42" before. */
function when(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/**
 * The line over a chat read from its saved copy while its computer is away
 * (#5097): when it was saved, that it updates when the computer is back, and
 * how many older messages the copy left out.
 */
export function savedCopyNote(copy: NonNullable<Session['savedCopy']>, computer: string | undefined, now = Date.now()): string {
  const name = computer?.trim() || 'its computer';
  const earlier = copy.earlier ? ` ${copy.earlier} earlier ${copy.earlier === 1 ? 'message is' : 'messages are'} only on ${name}.` : '';
  return `Saved copy from ${when(copy.at, now)}. It updates when ${name} is back.${earlier}`;
}
