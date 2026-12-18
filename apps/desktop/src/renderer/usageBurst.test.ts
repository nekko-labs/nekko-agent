import { describe, expect, it } from 'vitest';
import { HEAVY_FLOOR, LEARN_MINUTES, QUIET_MS, SUSTAIN_MS, UNKNOWN_HEAVY, burstMessage, checkBursts, heavyThreshold, learn, type BurstState, type Usual } from './usageBurst.js';

const fresh = (usual: Usual = { perMin: 0, minutes: 0 }): BurstState => ({ usual, heavySince: new Map(), toasted: new Map(), learned: new Map() });
const known: Usual = { perMin: 600_000, minutes: LEARN_MINUTES };
const t0 = 1_000_000_000_000;

describe('heavy-use watch', () => {
  it('is heavy at 3x the usual chat, never under the floor, and uses a high fixed bar until it has learned', () => {
    expect(heavyThreshold(known)).toBe(1_800_000);
    expect(heavyThreshold({ perMin: 100_000, minutes: LEARN_MINUTES })).toBe(HEAVY_FLOOR);
    expect(heavyThreshold({ perMin: 100_000, minutes: LEARN_MINUTES - 1 })).toBe(UNKNOWN_HEAVY);
  });
  it('learns a slow average, one lesson per chat a minute', () => {
    expect(learn({ perMin: 0, minutes: 0 }, 500)).toEqual({ perMin: 500, minutes: 1 });
    expect(learn({ perMin: 1000, minutes: 3 }, 2000)).toEqual({ perMin: 1050, minutes: 4 });
    const s = fresh();
    checkBursts(s, [{ id: 'a', perMin: 100, subagents: 0 }], t0);
    checkBursts(s, [{ id: 'a', perMin: 100, subagents: 0 }], t0 + 15_000);
    expect(s.usual.minutes).toBe(1);
    checkBursts(s, [{ id: 'a', perMin: 100, subagents: 0 }], t0 + 60_000);
    expect(s.usual.minutes).toBe(2);
  });
  it('toasts a chat that stays heavy for two minutes, then not again for an hour', () => {
    const s = fresh(known);
    const hot = [{ id: 'a', perMin: 3_400_000, subagents: 3 }];
    expect(checkBursts(s, hot, t0)).toEqual([]);
    expect(checkBursts(s, hot, t0 + SUSTAIN_MS - 1)).toEqual([]);
    expect(checkBursts(s, hot, t0 + SUSTAIN_MS)).toEqual(hot);
    expect(checkBursts(s, hot, t0 + SUSTAIN_MS + 15_000)).toEqual([]);
    expect(checkBursts(s, hot, t0 + SUSTAIN_MS + QUIET_MS)).toEqual(hot);
  });
  it('starts the two minutes over when the chat calms down', () => {
    const s = fresh(known);
    checkBursts(s, [{ id: 'a', perMin: 3_000_000, subagents: 0 }], t0);
    checkBursts(s, [], t0 + 60_000);
    expect(checkBursts(s, [{ id: 'a', perMin: 3_000_000, subagents: 0 }], t0 + SUSTAIN_MS)).toEqual([]);
    expect(s.heavySince.get('a')).toBe(t0 + SUSTAIN_MS);
  });
  it('never toasts a chat at its usual pace', () => {
    const s = fresh(known);
    for (let i = 0; i < 20; i++) expect(checkBursts(s, [{ id: 'a', perMin: 700_000, subagents: 0 }], t0 + i * 15_000)).toEqual([]);
  });
  it('says how fast, with how many agents, against the usual chat once known', () => {
    const row = { id: 'a', perMin: 3_400_000, subagents: 3 };
    expect(burstMessage('Artifact cards', row, known)).toBe('Artifact cards is using 3.4m tokens a minute with 4 agents. About 6x your usual chat.');
    expect(burstMessage('Solo', { id: 'b', perMin: 2_600_000, subagents: 0 }, { perMin: 0, minutes: 0 })).toBe('Solo is using 2.6m tokens a minute.');
  });
});
