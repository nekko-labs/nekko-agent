import { describe, expect, it } from 'vitest';
import { WORKING_VERBS, workingLine, workingVerb } from './workingVerbs.js';

describe('working verbs', () => {
  it('picks a listed verb deterministically from the seed', () => {
    for (const seed of [0, 1, 7, 1_764_000_000_000, -3]) {
      expect(WORKING_VERBS).toContain(workingVerb(seed));
      expect(workingVerb(seed)).toBe(workingVerb(seed));
    }
  });
  it('moves to a different verb as the seed ticks', () => {
    const seen = new Set(Array.from({ length: 20 }, (_, i) => workingVerb(1_764_000_000_000 + i)));
    expect(seen.size).toBeGreaterThan(5);
  });
  it('has no repeats, so a long turn keeps finding new ones', () => {
    expect(new Set(WORKING_VERBS).size).toBe(WORKING_VERBS.length);
    expect(WORKING_VERBS.length).toBeGreaterThanOrEqual(60);
  });
  it('names the worker', () => {
    expect(workingLine({ worker: 'Claude Code', verb: 'percolating' })).toBe('Claude Code is percolating');
  });
});
