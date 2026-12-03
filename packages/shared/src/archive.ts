/**
 * Archived chats: out of the workspace list, still on disk until restored or
 * explicitly deleted. Compatibility helpers remain for callers that used to
 * show the retired expiry window, but archived history no longer expires.
 */

/** Archived chats are retained indefinitely. */
export const ARCHIVE_RETENTION_DAYS = Number.POSITIVE_INFINITY;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a chat (or its summary) is archived. */
export function isArchived(s: { archivedAt?: number | null }): boolean {
  return typeof s.archivedAt === 'number' && s.archivedAt > 0;
}

/** When an archived chat is due to be deleted (epoch ms). */
export function archiveDeletesAt(archivedAt: number): number {
  return archivedAt + ARCHIVE_RETENTION_DAYS * DAY_MS;
}

/**
 * Whole days left before an archived chat is deleted, rounded up so a chat
 * with hours left still says "1 day" rather than "0", and never negative.
 */
export function archiveDaysLeft(archivedAt: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((archiveDeletesAt(archivedAt) - now) / DAY_MS));
}

/**
 * How long an agent may sit untouched before it is archived for you. Days, or
 * `0` for never. The same reversible archive the Archive button does.
 */
export const AUTO_ARCHIVE_CHOICES = [
  { days: 7, label: '1 week' },
  { days: 14, label: '2 weeks' },
  { days: 30, label: '1 month' },
  { days: 90, label: '3 months' },
  { days: 0, label: 'Never' },
] as const;
export const AUTO_ARCHIVE_DEFAULT_DAYS = 30;

/** The configured idle window in days; anything unrecognised falls back to the default. */
export function autoArchiveDays(setting: unknown): number {
  return AUTO_ARCHIVE_CHOICES.some((c) => c.days === setting) ? (setting as number) : AUTO_ARCHIVE_DEFAULT_DAYS;
}

/** What auto-archiving needs to know about an agent. */
export interface AutoArchiveCandidate {
  id: string;
  updatedAt: number;
  archivedAt?: number | null;
  pinned?: boolean;
  parentSessionId?: string;
  taskId?: string;
  trainingRunId?: string;
  /** Set on a chat brought in from another provider (`Session.imported`). */
  imported?: unknown;
}

/**
 * Agents idle longer than `days` that nobody is relying on: not pinned, not a
 * sub-agent (it goes with its parent), not driven by a task or training run,
 * not running and not waiting for an answer. Imported chats are history and
 * old by nature, so they are never archived for the user.
 */
export function agentsToAutoArchive(
  sessions: AutoArchiveCandidate[],
  days: number,
  now: number,
  busy: (id: string) => boolean = () => false,
): string[] {
  if (!days) return [];
  const cutoff = now - days * DAY_MS;
  return sessions
    .filter((s) => !isArchived(s) && !s.pinned && !s.parentSessionId && !s.taskId && !s.trainingRunId && !s.imported)
    .filter((s) => typeof s.updatedAt === 'number' && s.updatedAt > 0 && s.updatedAt < cutoff && !busy(s.id))
    // Its sub-agents are archived with it, so one still at work keeps it out.
    .filter((s) => !workingSubagents(s.id, sessions, busy).length)
    .map((s) => s.id);
}

/**
 * The given chats and every sub-agent below them, at any depth, each once.
 * The engine archives sub-agents with their parent (#3958), so their windows
 * close with it.
 */
export function withSubagents(ids: Iterable<string>, sessions: Array<{ id: string; parentSessionId?: string }>): string[] {
  const kids = new Map<string, string[]>();
  for (const s of sessions) if (s.parentSessionId) kids.set(s.parentSessionId, [...(kids.get(s.parentSessionId) ?? []), s.id]);
  const out = [...new Set(ids)];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const id of kids.get(out[i]) ?? []) if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/**
 * The sub-agents below a chat, at any depth, that are still working (running
 * or waiting for an answer) and not archived. A chat cannot be archived while
 * it has any: archiving takes its sub-agents with it and would stop them.
 */
export function workingSubagents<T extends { id: string; parentSessionId?: string; archivedAt?: number | null }>(
  id: string,
  sessions: T[],
  busy: (id: string) => boolean,
): T[] {
  const kids = new Map<string, T[]>();
  for (const s of sessions) if (s.parentSessionId) kids.set(s.parentSessionId, [...(kids.get(s.parentSessionId) ?? []), s]);
  const seen = new Set([id]);
  const queue = [id];
  const working: T[] = [];
  for (let i = 0; i < queue.length; i++) {
    for (const kid of kids.get(queue[i]) ?? []) {
      if (seen.has(kid.id)) continue;
      seen.add(kid.id);
      queue.push(kid.id);
      if (!isArchived(kid) && busy(kid.id)) working.push(kid);
    }
  }
  return working;
}
