import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@nekko-agent/shared';
import { pickInList, writeAfterPicks } from './pickQueue.js';

type Patch = Partial<Session>;
/** A chat on the host: each write returns after `gate` and lands, or is refused when `fail` says so. */
function host(chat: string, start: Patch = {}, opts: { fail?: (n: number) => boolean; gate?: Promise<void> } = {}) {
  let state: Patch = { ...start };
  const calls: Patch[] = [];
  const write = vi.fn(async (patch: Patch) => {
    const n = calls.push(patch);
    if (n === 1 && opts.gate) await opts.gate;
    else await Promise.resolve();
    if (opts.fail?.(n)) throw new Error(`write ${n} refused`);
    state = { ...state, ...patch };
    return { id: chat, ...state } as Session;
  });
  return { write, calls, state: () => state };
}

describe('the picked skills and saved prompts write queue', () => {
  it('keeps the picks that landed when one in the middle fails, and builds the next on them', async () => {
    const h = host('c1', {}, { fail: (n) => n === 2 });
    const a = pickInList('c1', 'approachSkills', [], 'a', true, h.write);
    const b = pickInList('c1', 'approachSkills', [], 'b', true, h.write).catch((e: Error) => e.message);
    // Queued before anything re-rendered: the caller's snapshot is still [].
    const c = pickInList('c1', 'approachSkills', [], 'c', true, h.write);
    await a;
    expect(await b).toBe('write 2 refused');
    await c;
    expect(h.calls).toEqual([{ approachSkills: ['a'] }, { approachSkills: ['a', 'b'] }, { approachSkills: ['a', 'c'] }]);
    expect(h.state().approachSkills).toEqual(['a', 'c']);
  });

  it('builds a pick on the caller\'s snapshot again once the queue has gone idle', async () => {
    const h = host('c2');
    await pickInList('c2', 'approachSkills', [], 'a', true, h.write);
    // The chat changed elsewhere meanwhile; nothing is remembered from the first write.
    await pickInList('c2', 'approachSkills', ['x'], 'b', true, h.write);
    expect(h.calls.at(-1)).toEqual({ approachSkills: ['x', 'b'] });
  });

  it('a failed first write leaves nothing remembered either', async () => {
    const h = host('c3', {}, { fail: (n) => n === 1 });
    await expect(pickInList('c3', 'approachSkills', ['x'], 'a', true, h.write)).rejects.toThrow();
    await pickInList('c3', 'approachSkills', ['x'], 'b', true, h.write);
    expect(h.calls.at(-1)).toEqual({ approachSkills: ['x', 'b'] });
  });

  it('a prompt pill x racing a pick in flight neither undoes it nor comes back', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = host('c4', { savedPromptIds: ['p1'] }, { gate });
    const pick = pickInList('c4', 'savedPromptIds', ['p1'], 'p2', true, h.write);
    // The x was drawn from the same stale props ['p1'] while the pick was still writing.
    const remove = pickInList('c4', 'savedPromptIds', ['p1'], 'p1', false, h.write);
    release();
    await Promise.all([pick, remove]);
    expect(h.calls).toEqual([{ savedPromptIds: ['p1', 'p2'] }, { savedPromptIds: ['p2'] }]);
    expect(h.state().savedPromptIds).toEqual(['p2']);
  });

  it('keeps two chats apart, and the two lists of one chat apart', async () => {
    const one = host('c5'), two = host('c6');
    await Promise.all([
      pickInList('c5', 'approachSkills', [], 'a', true, one.write),
      pickInList('c6', 'approachSkills', [], 'b', true, two.write),
      pickInList('c5', 'savedPromptIds', [], 'p', true, one.write),
    ]);
    expect(one.state()).toEqual({ approachSkills: ['a'], savedPromptIds: ['p'] });
    expect(two.state()).toEqual({ approachSkills: ['b'] });
  });

  it('applying a saved mode waits for the picks before it and is what the next pick builds on', async () => {
    const h = host('c7');
    const order: string[] = [];
    const first = pickInList('c7', 'approachSkills', [], 'a', true, h.write).then(() => order.push('pick'));
    const mode = writeAfterPicks('c7', { approachSkills: ['m1', 'm2'], effort: 'low' }, h.write).then(() => order.push('mode'));
    const after = pickInList('c7', 'approachSkills', [], 'z', true, h.write);
    await Promise.all([first, mode, after]);
    expect(order).toEqual(['pick', 'mode']);
    expect(h.calls).toEqual([{ approachSkills: ['a'] }, { approachSkills: ['m1', 'm2'], effort: 'low' }, { approachSkills: ['m1', 'm2', 'z'] }]);
  });
});
