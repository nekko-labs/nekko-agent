import { useEffect, useState } from 'react';

/** Who is doing the work in a chat: Nekko itself, or the agent it drives. */
export type Worker = { worker: string; verb: string };

export const NEKKO_WORKER = 'Nekko';

/**
 * What a turn says while the model has the floor and nothing is visible yet:
 * "Nekko is percolating", "Claude Code is ruminating". A bare "Waiting for the
 * model" read as stuck; a named worker and a changing verb read as working.
 * A few are cat-flavoured, since Nekko is a cat.
 */
export const WORKING_VERBS = [
  'pondering', 'percolating', 'ruminating', 'mulling it over', 'noodling', 'cogitating',
  'brewing', 'simmering', 'marinating', 'tinkering', 'puzzling it out', 'chewing on it',
  'connecting the dots', 'weighing options', 'sketching a plan', 'deliberating',
  'kneading', 'purring over it', 'pouncing on it', 'batting it around', 'chasing the thread',
  'stalking the answer', 'grooming the details', 'whisker-twitching',
] as const;

/** A verb chosen by seed, so every row of one turn agrees at a given moment. */
export function workingVerb(seed: number): string {
  // Knuth's multiplicative hash spreads neighbouring seeds across the list.
  const n = Math.abs(Math.imul(Math.floor(seed), 2654435761)) >>> 0;
  return WORKING_VERBS[n % WORKING_VERBS.length];
}

/** "Claude Code is ruminating". */
export function workingLine({ worker, verb }: Worker): string {
  return `${worker} is ${verb}`;
}

const ROTATE_MS = 8000;

/** The turn's verb, moving to a new one every few seconds while it runs. */
export function useWorkingVerb(startedAt: number | undefined, live: boolean): string {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setTick((t) => t + 1), ROTATE_MS);
    return () => clearInterval(timer);
  }, [live, startedAt]);
  return workingVerb((startedAt ?? 0) + tick);
}
