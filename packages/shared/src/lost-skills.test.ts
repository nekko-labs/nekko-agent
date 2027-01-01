import { describe, expect, it } from 'vitest';
import { lostSkills } from './lost-skills.js';
import type { InstalledSkillRecord, MarketplaceSkill } from './skills-market.js';

const rec = (skillId: string, extra: object = {}) => ({ skillId, target: 'nekko-agent', installedAt: 1, ...extra }) as InstalledSkillRecord;

describe('installs whose text is gone', () => {
  it('finds ours under every name the app had, where they are now', () => {
    const lost = lostSkills([rec('agent-nekko-review-council', { target: 'agent-nekko' }), rec('nekko-agent-changelog'), rec('community-i18n-sweep')]);
    expect(lost.map((l) => l.name)).toEqual(['review-council', 'changelog', 'i18n-sweep']);
    expect(lost[0].from).toMatchObject({ repo: 'nekko-labs/vaizer', path: 'plugins/vaizer/skills/review-council' });
  });

  it("points at the original for a summary of someone else's skill, and names an unknown one by its id", () => {
    const [theirs, unknown] = lostSkills([rec('superpowers-debug'), rec('constructor')]);
    expect(theirs).toMatchObject({ name: 'systematic-debug', original: expect.stringContaining('obra/superpowers') });
    expect(theirs.from).toBeUndefined();
    expect(lostSkills([rec('someone-changelog')])[0].from).toBeUndefined();
    expect(unknown).toEqual({ record: rec('constructor'), name: 'constructor' });
  });

  it('leaves out skills that still have their text, and files in other apps', () => {
    const skill = { id: 'x', name: 'x' } as MarketplaceSkill;
    expect(lostSkills([rec('nekko-agent-changelog', { skill }), rec('nekko-agent-changelog', { target: 'claude', path: '/x' })])).toEqual([]);
  });
});
