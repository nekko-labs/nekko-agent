import { getMarketSkill, normalizeInstallTarget, type InstalledSkillRecord } from './skills-market.js';
import type { RemoteSkill } from './skill-sources.js';

/*
 * Skills installed from the catalog the app used to bundle (removed in #5170
 * and #5258). An install made then kept only the skill's id, so on a computer
 * that missed the release which saved copies (#5172), the record is there and
 * the skill's text is not.
 */

/** Our own, all in nekko-labs/vaizer now. */
const OURS = ['review-council', 'spec-sync', 'changelog', 'standup', 'dep-audit', 'a11y-audit', 'i18n-sweep', 'conventional-commits'];
/** Their ids' prefixes, which changed with the app's name. */
const OUR_ID = /^(?:nekko-agent|agent-nekko|nekko|nekkos|kotrain|community)-(.+)$/;

/** Our short summaries of other people's skills, which the app no longer offers: the originals. */
const ORIGINALS: Record<string, { name: string; url: string }> = {
  'anthropic-pdf': { name: 'pdf', url: 'https://github.com/anthropics/skills/tree/main/skills/pdf' },
  'anthropic-docx': { name: 'docx', url: 'https://github.com/anthropics/skills/tree/main/skills/docx' },
  'anthropic-xlsx': { name: 'xlsx', url: 'https://github.com/anthropics/skills/tree/main/skills/xlsx' },
  'superpowers-brainstorm': { name: 'brainstorm', url: 'https://github.com/obra/superpowers/tree/main/skills/brainstorming' },
  'superpowers-debug': { name: 'systematic-debug', url: 'https://github.com/obra/superpowers/tree/main/skills/systematic-debugging' },
};

export interface LostSkill {
  record: InstalledSkillRecord;
  name: string;
  /** Where to install it from again, when it is ours. */
  from?: RemoteSkill;
  /** The original it summarised, when it was someone else's. */
  original?: string;
}

/** The installs in Nekko Agent whose text is gone, with what can be done about each. */
export function lostSkills(records: InstalledSkillRecord[]): LostSkill[] {
  return records
    .filter((r) => normalizeInstallTarget(r.target) === 'nekko-agent' && !r.skill && !getMarketSkill(r.skillId))
    .map((record) => {
      const ours = OURS.find((n) => n === OUR_ID.exec(record.skillId)?.[1]);
      if (ours) {
        const path = `plugins/vaizer/skills/${ours}`;
        const repo = 'nekko-labs/vaizer';
        const from = { id: '', name: ours, description: '', repo, ref: 'main', path, sourceUrl: `https://github.com/${repo}/tree/main/${path}` } as RemoteSkill;
        return { record, name: ours, from };
      }
      const theirs = Object.hasOwn(ORIGINALS, record.skillId) ? ORIGINALS[record.skillId] : undefined;
      return theirs ? { record, name: theirs.name, original: theirs.url } : { record, name: record.skillId };
    });
}
