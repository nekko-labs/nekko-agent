import { describe, expect, it } from 'vitest';
import { SKILLS, skillInvocation, skillNamesOf, skillsTurnText, uniqueSkills, type SkillDef } from './skills.js';

const make = (name: string, template = `Run ${name}.`, kind?: 'goal'): SkillDef => ({ ...SKILLS[0], id: name, name, template, kind: kind ?? 'prompt' });
const [a, b, c] = [make('alpha'), make('beta'), make('gamma')];

describe('several skills on one turn', () => {
  it('joins every template in order, then the user text', () => {
    expect(skillsTurnText([a.template + '\n', b.template], '  do it  ')).toBe('Run alpha.\n\nRun beta.\n\ndo it');
    expect(skillsTurnText([a.template], '')).toBe('Run alpha.');
  });

  it('records the first skill as name and all of them as names, so an older reader still works', () => {
    expect(skillInvocation([a], 'x')).toEqual({ name: 'alpha', input: 'x' });
    expect(skillInvocation([a, b, c], 'x')).toEqual({ name: 'alpha', input: 'x', names: ['alpha', 'beta', 'gamma'] });
    expect(skillInvocation([], 'x')).toBeUndefined();
  });

  it('reads a stored single skill and a stored list the same way', () => {
    expect(skillNamesOf({ name: 'alpha' })).toEqual(['alpha']);
    expect(skillNamesOf({ name: 'alpha', names: ['alpha', 'beta'] })).toEqual(['alpha', 'beta']);
    expect(skillNamesOf(undefined)).toEqual([]);
  });

  it('keeps the first occurrence of a skill name, in order', () => {
    expect(uniqueSkills([a, b, a, c, b]).map((s) => s.name)).toEqual(['alpha', 'beta', 'gamma']);
  });
});
