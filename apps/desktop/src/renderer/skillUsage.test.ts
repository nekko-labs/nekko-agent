import { describe, expect, it } from 'vitest';
import { countSkillUses, quickPicks } from './skillUsage.js';

const msg = (names?: string[]) => ({ id: 'm', role: 'user' as const, content: 'x', createdAt: 1, ...(names ? { skill: { input: '', names } } : {}) });

describe('skill usage', () => {
  it('counts each skill once per message that ran it, and once per chat that always runs it', () => {
    const counts = countSkillUses([
      { messages: [msg(['a', 'b']), msg(['a']), msg()], approachSkills: ['c', 'a'] },
      { messages: [msg(['b'])] },
    ]);
    expect([...counts]).toEqual([['a', 3], ['b', 2], ['c', 1]]);
  });

  it('offers the most used first, then alphabetical, skipping the picked, up to five', () => {
    const counts = new Map([['golf', 3], ['echo', 2]]);
    const names = ['alpha', 'bravo', 'echo', 'golf', 'charlie', 'delta', 'foxtrot'];
    expect(quickPicks(names, counts)).toEqual(['golf', 'echo', 'alpha', 'bravo', 'charlie']);
    expect(quickPicks(names, counts, new Set(['golf']))).toEqual(['echo', 'alpha', 'bravo', 'charlie', 'delta']);
    expect(quickPicks(names, new Map())).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
    expect(quickPicks(['z'], new Map())).toEqual(['z']);
  });
});
