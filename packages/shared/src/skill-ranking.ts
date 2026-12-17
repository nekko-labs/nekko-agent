/**
 * The Marketplace's Trending ranking (#5150): the `skills-index.json` the
 * daily ranking job publishes on the `data/skills-index` branch. The daemon
 * (`skills:ranking`) downloads it when the Marketplace opens, checks its
 * SHA-256 and keeps the last good copy. These are the types the desktop reads.
 */

export type RankingPeriod = 'week' | 'month' | 'year';

/** One repository in a ranking (`E` in the job's contract). */
export interface RankedSkillRepo {
  repo: string;
  url: string;
  description: string | null;
  stars: number;
  /** Stars gained in the period. */
  gained: number;
  license: string | null;
  windowDays?: number;
}

export interface SkillRanking {
  schema: 1;
  generatedAt: string;
  rankings: Record<RankingPeriod, RankedSkillRepo[]>;
}

/** Why the copy shown is not a fresh download (`reason` in the daemon's answer). */
export type SkillRankingReason = 'off' | 'blocked' | 'unreachable' | 'bad-hash' | 'bad-file' | 'too-large';

export interface SkillRankingResult {
  ranking: SkillRanking | null;
  fetchedAt: number | null;
  stale: boolean;
  reason?: SkillRankingReason;
}
