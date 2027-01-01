/**
 * The heavy-use watch: once a chat has used tokens far faster than this
 * person's chats usually do, for a couple of minutes, one toast says so and
 * offers to open it. At most once per chat an hour.
 *
 * "Usual" is learned here, per busy minute of any top-level chat (sub-agents
 * folded in, as `chatUsage` counts them), as a slow moving average kept in
 * localStorage. Until it has seen enough minutes a fixed floor stands in, so a
 * new install still hears about a runaway chat and never about a normal one.
 */

import { fmtTok } from './components/agent-console/transcript.js';
import { useStore } from './store.js';
import { chatUsage, type ChatUsage } from './tokenRate.js';

/** How often the watch looks. */
export const CHECK_MS = 15_000;
/** How long a chat stays heavy before it is worth a toast. */
export const SUSTAIN_MS = 2 * 60_000;
/** One toast per chat in this long. */
export const QUIET_MS = 60 * 60_000;
/** Heavy is this many times the usual rate... */
export const HEAVY_FACTOR = 3;
/** ...and never under this, however quiet the usual chat. */
export const HEAVY_FLOOR = 1_000_000;
/** Before "usual" is known: a rate only a fan-out over large contexts reaches. */
export const UNKNOWN_HEAVY = 2_500_000;
/** Busy minutes seen before "usual" is trusted. */
export const LEARN_MINUTES = 20;
const ALPHA = 0.05;
const USUAL_KEY = 'nekko.tokenRate.usual';

export interface Usual { perMin: number; minutes: number }

export interface BurstState {
  usual: Usual;
  /** When each chat turned heavy, while it still is. */
  heavySince: Map<string, number>;
  /** When each chat last got a toast. */
  toasted: Map<string, number>;
  /** The last minute each chat taught "usual" (one lesson per chat a minute). */
  learned: Map<string, number>;
}

export function heavyThreshold(usual: Usual): number {
  return usual.minutes >= LEARN_MINUTES ? Math.max(HEAVY_FLOOR, usual.perMin * HEAVY_FACTOR) : UNKNOWN_HEAVY;
}

/** Fold one busy minute into the moving average. */
export function learn(usual: Usual, perMin: number): Usual {
  return usual.minutes === 0 ? { perMin, minutes: 1 } : { perMin: usual.perMin * (1 - ALPHA) + perMin * ALPHA, minutes: usual.minutes + 1 };
}

/**
 * One look: learn from every busy chat, and return the chats that have been
 * heavy long enough and are owed a toast (marked as toasted).
 */
export function checkBursts(state: BurstState, rows: readonly ChatUsage[], now: number): ChatUsage[] {
  const minute = Math.floor(now / 60_000);
  const limit = heavyThreshold(state.usual);
  const due: ChatUsage[] = [];
  const heavyNow = new Set<string>();
  for (const row of rows) {
    if (state.learned.get(row.id) !== minute) {
      state.learned.set(row.id, minute);
      state.usual = learn(state.usual, row.perMin);
    }
    if (row.perMin < limit) continue;
    heavyNow.add(row.id);
    const since = state.heavySince.get(row.id) ?? now;
    state.heavySince.set(row.id, since);
    const last = state.toasted.get(row.id);
    if (now - since >= SUSTAIN_MS && (last == null || now - last >= QUIET_MS)) {
      state.toasted.set(row.id, now);
      due.push(row);
    }
  }
  for (const id of [...state.heavySince.keys()]) if (!heavyNow.has(id)) state.heavySince.delete(id);
  for (const id of [...state.learned.keys()]) if (state.learned.get(id)! < minute - 1) state.learned.delete(id);
  return due;
}

/** The toast's words: what, how fast, how many agents, and against the usual chat once that is known. */
export function burstMessage(title: string, row: ChatUsage, usual: Usual): string {
  const agents = row.subagents + 1;
  const times = usual.minutes >= LEARN_MINUTES && usual.perMin > 0 ? Math.round(row.perMin / usual.perMin) : 0;
  return `${title} is using ${fmtTok(row.perMin)} tokens a minute${agents > 1 ? ` with ${agents} agents` : ''}.${times >= 2 ? ` About ${times}x your usual chat.` : ''}`;
}

function readUsual(): Usual {
  try {
    const u = JSON.parse(localStorage.getItem(USUAL_KEY) ?? 'null') as Usual | null;
    if (u && Number.isFinite(u.perMin) && Number.isFinite(u.minutes)) return u;
  } catch { /* unreadable: start over */ }
  return { perMin: 0, minutes: 0 };
}

const state: BurstState = { usual: { perMin: 0, minutes: 0 }, heavySince: new Map(), toasted: new Map(), learned: new Map() };

/** Chats heavy right now, for the monitor chip's warning ink. */
export function heavyChats(): ReadonlySet<string> {
  return new Set(state.heavySince.keys());
}

/** Start the watch (App.tsx, beside `startTokenRate`). */
export function startUsageBurst(): () => void {
  state.usual = readUsual();
  const timer = setInterval(() => {
    const now = Date.now();
    const store = useStore.getState();
    const sessions = store.sessions ?? [];
    const before = state.usual.minutes;
    for (const row of checkBursts(state, chatUsage(now, sessions), now)) {
      const title = sessions.find((s) => s.id === row.id)?.title?.trim() || 'A chat';
      store.pushToast('info', burstMessage(title, row, state.usual), { action: { label: 'Open', run: () => useStore.getState().openChatPane(row.id) } });
    }
    if (state.usual.minutes !== before) {
      try { localStorage.setItem(USUAL_KEY, JSON.stringify(state.usual)); } catch { /* private mode */ }
    }
  }, CHECK_MS);
  return () => clearInterval(timer);
}
