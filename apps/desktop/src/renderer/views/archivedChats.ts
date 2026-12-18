import type { SessionSummary } from '@nekko-agent/shared';

/**
 * An archived chat's date as its sidebar row shows it: "Dec 20" within the
 * current year, "Dec 15, 2025" for an earlier one.
 */
export function archivedDate(at: number, now: number = Date.now(), locale?: string): string {
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' }).format(d);
}

/**
 * Archived top-level chats for one sidebar group, most recently archived first.
 * `groupOf` maps a chat to its group key (its project, or the General bucket).
 */
export function archivedInGroup(
  sessions: SessionSummary[],
  key: string,
  groupOf: (s: SessionSummary) => string,
): SessionSummary[] {
  return archivedByGroup(sessions, groupOf).get(key) ?? [];
}

/**
 * Every group's archived top-level chats at once, by group key, most recently
 * archived first: one pass over the chats however many groups there are.
 */
export function archivedByGroup(
  sessions: SessionSummary[],
  groupOf: (s: SessionSummary) => string,
): Map<string, SessionSummary[]> {
  const ids = new Set(sessions.map((s) => s.id));
  const groups = new Map<string, SessionSummary[]>();
  for (const s of sessions) {
    if (!s.archivedAt || (s.parentSessionId && ids.has(s.parentSessionId))) continue;
    const key = groupOf(s);
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  for (const list of groups.values()) list.sort((a, b) => (b.archivedAt as number) - (a.archivedAt as number));
  return groups;
}
