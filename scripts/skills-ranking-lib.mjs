// Pure logic for the skills ranking job (scripts/skills-ranking.mjs): filters,
// star gains from daily snapshots, ranking, and the exact bytes written to the
// data branch. No network, no filesystem. See spec/chat/skills-marketplace-ranking.md.
import { createHash } from 'node:crypto';

export const SCHEMA = 1;
export const WINDOWS = { week: 7, month: 30, year: 365 };
export const RANKING_SIZE = 50;
export const HISTORY_KEEP_DAYS = 400;

// Filter values and why each one is set where it is.
export const FILTERS = {
  // A collection must be at least this old: brand-new repos are often
  // copies or first drafts that have not yet earned a trend line.
  minAgeDays: 30,
  // Below this, a few stars moving is noise, not a trend.
  minStars: 20,
  // Our Marketplace installs and shows the text, so an SPDX licence must be
  // declared (NOASSERTION and a missing licence both fail).
  requireLicense: true,
  // An archived repo no longer changes, so its ranking is stale.
  excludeArchived: true,
};

// Repositories (owner/name, any case) that must never be ranked, e.g. a
// collection that was taken down at its author's request. Empty until one is
// needed; add entries here with a comment saying why.
// Process (decision 0188): a maintainer adds an entry from a "Skill removal
// request" issue (.github/ISSUE_TEMPLATE/skill-removal.yml) after checking the
// requester owns the repository. Acknowledge within 2 working days; add the
// entry within 5 working days. Copies already installed are not removed.
export const EXCLUSIONS = [];

const DAY_MS = 86_400_000;

export function addDays(date, days) {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function dayDiff(later, earlier) {
  return Math.round((Date.parse(later) - Date.parse(earlier)) / DAY_MS);
}

// Stars gained over the window ending `today`. For every repo in today's
// snapshot: the base is the latest snapshot on or before (today - windowDays)
// that contains the repo. If there is none, the base is the oldest snapshot
// that contains the repo (the window is then shorter, and windowDays says so).
// A repo seen for the first time today has windowDays 0 and gained 0.
export function rankGains(snapshots, today, windowDays) {
  const todaySnapshot = snapshots[today];
  if (!todaySnapshot) throw new Error(`no snapshot for ${today}`);
  const target = addDays(today, -windowDays);
  const earlier = Object.keys(snapshots).filter(d => d < today).sort();

  return Object.entries(todaySnapshot).map(([repo, stars]) => {
    let base = null;
    for (let i = earlier.length - 1; i >= 0 && !base; i--) {
      const date = earlier[i];
      if (date <= target && repo in snapshots[date]) base = { date, stars: snapshots[date][repo] };
    }
    if (!base) {
      const oldest = earlier.find(date => repo in snapshots[date]);
      if (oldest) base = { date: oldest, stars: snapshots[oldest][repo] };
    }
    if (!base) return { repo, stars, gained: 0, windowDays: 0 };
    return { repo, stars, gained: stars - base.stars, windowDays: dayDiff(today, base.date) };
  });
}

export function sortAndCap(entries, cap = RANKING_SIZE) {
  return [...entries]
    .sort((a, b) => (b.gained - a.gained) || (b.stars - a.stars) || (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0))
    .slice(0, cap);
}

// Returns null when the repo passes, otherwise the reason it was dropped.
// `repo` is the GitHub repository metadata response.
export function metadataVerdict(repo, today, exclusions = EXCLUSIONS) {
  if (FILTERS.excludeArchived && repo.archived) return 'archived';
  const spdx = repo.license?.spdx_id ?? null;
  if (FILTERS.requireLicense && (!spdx || spdx === 'NOASSERTION')) return 'no-license';
  const name = repo.full_name.toLowerCase();
  if (exclusions.some(entry => entry.toLowerCase() === name)) return 'excluded';
  if (repo.stargazers_count < FILTERS.minStars) return 'too-few-stars';
  if (repo.created_at.slice(0, 10) > addDays(today, -FILTERS.minAgeDays)) return 'too-new';
  return null;
}

// A skill collection has a SKILL.md inside at least one folder (not at the
// repository root). `paths` are the file paths from the git trees API.
export function hasSkillFolder(paths) {
  return paths.some(path => /^.+\/SKILL\.md$/.test(path));
}

export function upsertSnapshot(history, today, snapshot) {
  return { schema: SCHEMA, snapshots: { ...history.snapshots, [today]: snapshot } };
}

export function pruneHistory(history, today) {
  const cutoff = addDays(today, -HISTORY_KEEP_DAYS);
  const snapshots = Object.fromEntries(
    Object.entries(history.snapshots).filter(([date]) => date >= cutoff),
  );
  return { schema: SCHEMA, snapshots };
}

// `meta` maps owner/name to { description, license, stars }. Every repo in
// today's snapshot has an entry.
export function buildIndex({ snapshots, today, meta, generatedAt }) {
  const rankings = {};
  for (const [key, windowDays] of Object.entries(WINDOWS)) {
    const entries = rankGains(snapshots, today, windowDays).map(g => ({
      repo: g.repo,
      url: `https://github.com/${g.repo}`,
      description: meta[g.repo]?.description ?? null,
      stars: g.stars,
      gained: g.gained,
      license: meta[g.repo]?.license ?? null,
      windowDays: g.windowDays,
    }));
    rankings[key] = sortAndCap(entries);
  }
  return { schema: SCHEMA, generatedAt, rankings };
}

// JSON with keys sorted at every level, 2-space indent, trailing newline.
export function stableStringify(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
  }
  return value;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
