import type { FinderChatText, SessionSummary } from '@nekko-agent/shared';

/** How many skills the Skills picker offers before anything is searched. */
export const QUICK_PICKS = 5;

/**
 * How often each skill was used: once per user message that ran it (the
 * message's `skill.names`), and once per chat that always runs it
 * (`approachSkills`). Pure; the counts come from the chats' own history.
 */
export function countSkillUses(chats: Iterable<Pick<FinderChatText, 'messages' | 'approachSkills'>>): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const chat of chats) {
    for (const m of chat.messages ?? []) m.skill?.names?.forEach(add);
    chat.approachSkills?.forEach(add);
  }
  return counts;
}

/**
 * The skills to offer first: the most used, most used first, then, for any
 * place left (a new install, or fewer than `limit` ever used), alphabetical.
 * Names in `exclude` (already picked) never take a place.
 */
export function quickPicks(names: readonly string[], counts: ReadonlyMap<string, number>, exclude: ReadonlySet<string> = new Set(), limit = QUICK_PICKS): string[] {
  return names
    .filter((n) => !exclude.has(n))
    .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b))
    .slice(0, limit);
}

const BATCH = 25;
/** Each chat's counts, valid while the chat's `updatedAt` is the same. */
const perChat = new Map<string, { updatedAt: number; counts: Map<string, number> }>();

/** Forget what was read (tests, and a profile switch). */
export function clearSkillUsage(): void {
  perChat.clear();
}

/**
 * Skill use across the user's chats, read from the daemon's text-only view of
 * each (the one the chat finder indexes), a version of a chat once. Incognito
 * chats are not read. A chat that cannot be read counts as none this time.
 */
export async function loadSkillUsage(sessions: readonly SessionSummary[]): Promise<Map<string, number>> {
  const live = sessions.filter((s) => !s.incognito);
  const stale = live.filter((s) => perChat.get(s.id)?.updatedAt !== s.updatedAt);
  for (let i = 0; i < stale.length; i += BATCH) {
    const batch = stale.slice(i, i + BATCH);
    try {
      const views = await window.nekko.finderChatText(batch.map((s) => s.id));
      for (const s of batch) {
        const view = views[s.id];
        if (view) perChat.set(s.id, { updatedAt: s.updatedAt, counts: countSkillUses([view]) });
      }
    } catch { /* an older host without the channel: the picker falls back to alphabetical */ }
  }
  const total = new Map<string, number>();
  for (const s of live) for (const [name, n] of perChat.get(s.id)?.counts ?? []) total.set(name, (total.get(name) ?? 0) + n);
  return total;
}
