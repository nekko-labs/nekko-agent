import type { Session } from '@nekko-agent/shared';

/**
 * Every write of a chat's picked skills (`approachSkills`) and saved prompts (`savedPromptIds`) goes
 * through one queue per chat, so two writes never overlap and none starts from a list that an
 * earlier, still-running write is about to change: a pick in the Mode panel, the x on a prompt pill
 * and applying a saved mode that carries skills.
 *
 * While the queue is busy it remembers the last list a write left on the chat (`lists`); a write
 * that fails leaves it as it was, so the next one still starts from what did land. When the queue
 * goes idle the entry is dropped, so the next write starts from the caller's own, current snapshot.
 */
export type PickKey = 'approachSkills' | 'savedPromptIds';
type Write = (patch: Partial<Session>) => Promise<Session | null | undefined>;
interface Queue { tail: Promise<unknown>; pending: number; lists: Partial<Record<PickKey, string[]>> }

const queues = new Map<string, Queue>();

function enqueue<T>(sessionId: string, job: (q: Queue) => Promise<T>): Promise<T> {
  const q = queues.get(sessionId) ?? { tail: Promise.resolve(), pending: 0, lists: {} };
  queues.set(sessionId, q);
  q.pending++;
  const run = async () => {
    try { return await job(q); } finally { if (--q.pending === 0) queues.delete(sessionId); }
  };
  const result = q.tail.then(run, run);
  q.tail = result.catch(() => {});
  return result;
}

/** Add (`on`) or remove one id. `snapshot` is the list the caller saw; it is used only when no earlier write is in flight. */
export function pickInList(
  sessionId: string, key: PickKey, snapshot: readonly string[] | undefined, id: string, on: boolean, write: Write,
): Promise<Session | null | undefined> {
  return enqueue(sessionId, async (q) => {
    const rest = (q.lists[key] ?? snapshot ?? []).filter((n) => n !== id);
    const list = on ? [...rest, id] : rest;
    const next = await write({ [key]: list });
    q.lists[key] = (next && next[key]) || list;
    return next;
  });
}

/** Any other write that may carry either list (applying a saved mode): after the picks already queued, and the lists it sets are remembered. */
export function writeAfterPicks(sessionId: string, patch: Partial<Session>, write: Write): Promise<Session | null | undefined> {
  return enqueue(sessionId, async (q) => {
    const next = await write(patch);
    for (const key of ['approachSkills', 'savedPromptIds'] as const) {
      if (key in patch) q.lists[key] = (next && next[key]) || (patch[key] as string[] | undefined);
    }
    return next;
  });
}
