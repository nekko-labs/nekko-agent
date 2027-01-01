import { tx } from './texts.js';

/**
 * The hours a computer takes Fleet work (#5796), on this computer's clock,
 * since this is where Fleet decides. A window that ends before it starts runs
 * overnight and belongs to the day it starts on; equal times mean all day.
 */
export interface Hours {
  /** Days a window starts on: 0 is Sunday. */
  days: number[];
  /** `HH:MM`, 24 hours. */
  from: string;
  to: string;
}

export const DEFAULT_HOURS: Hours = { days: [0, 1, 2, 3, 4, 5, 6], from: '18:00', to: '08:00' };

/** Minutes into the day, or null for anything that isn't a time. */
export function minutes(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** Whether it takes work now. No hours means always; hours that can't be read mean never. */
export function withinHours(h: Hours | undefined, now = new Date()): boolean {
  if (!h) return true;
  const from = minutes(h.from), to = minutes(h.to);
  if (from === null || to === null || !Array.isArray(h.days)) return false;
  const at = now.getHours() * 60 + now.getMinutes(), today = now.getDay();
  if (from < to) return h.days.includes(today) && at >= from && at < to;
  return (at >= from && h.days.includes(today)) || (at < to && h.days.includes((today + 6) % 7));
}

/** "18:00 to 08:00", in this language's way of writing times. */
export function hoursLine(h: Hours): string {
  const say = (t: string) => { const m = minutes(t) ?? 0; return new Date(2000, 0, 1, Math.floor(m / 60), m % 60).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  return tx('{from} to {to}', { from: say(h.from), to: say(h.to) });
}
