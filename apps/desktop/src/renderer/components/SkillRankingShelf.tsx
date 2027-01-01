import React, { useEffect, useState } from 'react';
import type { RankedSkillRepo, RankingPeriod, SkillRanking, SkillRankingResult } from '@nekko-agent/shared';
import { formatCount } from './runtimes/verdict.js';
import { SKILL_GRID } from './SkillWorkflow.js';

const PERIODS: RankingPeriod[] = ['week', 'month', 'year'];
/** Cards per period: a short pick, not a directory. */
const CARDS = 12;
const PERIOD_DAYS: Record<RankingPeriod, number> = { week: 7, month: 30, year: 365 };

/** The stars gained, with the days they really cover while the history is shorter than the period. */
function gainedText(r: RankedSkillRepo, period: RankingPeriod): string {
  const days = r.windowDays;
  const over = days !== undefined && days < PERIOD_DAYS[period] ? `in ${days} ${days === 1 ? 'day' : 'days'}` : `this ${period}`;
  return `+${formatCount(r.gained)} ${over}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One entry the shelf can show; anything without a repo, url and counts is dropped. */
function narrowRepo(v: unknown): RankedSkillRepo | null {
  if (!isObject(v) || typeof v.repo !== 'string' || typeof v.url !== 'string') return null;
  if (typeof v.stars !== 'number' || typeof v.gained !== 'number') return null;
  return {
    repo: v.repo,
    url: v.url,
    description: typeof v.description === 'string' ? v.description : null,
    stars: v.stars,
    gained: v.gained,
    license: typeof v.license === 'string' ? v.license : null,
    ...(typeof v.windowDays === 'number' ? { windowDays: v.windowDays } : {}),
  };
}

/** The daemon's ranking, narrowed: schema 1 with the three periods, or none. */
function narrowRanking(v: unknown): SkillRanking | null {
  if (!isObject(v) || v.schema !== 1 || !isObject(v.rankings)) return null;
  const rankings = {} as Record<RankingPeriod, RankedSkillRepo[]>;
  for (const p of PERIODS) {
    const list = v.rankings[p];
    if (!Array.isArray(list)) return null;
    rankings[p] = list.map(narrowRepo).filter((r): r is RankedSkillRepo => r !== null);
  }
  return { schema: 1, generatedAt: typeof v.generatedAt === 'string' ? v.generatedAt : '', rankings };
}

function narrowResult(v: unknown): SkillRankingResult {
  const o = isObject(v) ? v : {};
  const reason = typeof o.reason === 'string' ? (o.reason as SkillRankingResult['reason']) : undefined;
  return {
    ranking: narrowRanking(o.ranking),
    fetchedAt: typeof o.fetchedAt === 'number' ? o.fetchedAt : null,
    stale: o.stale !== false,
    ...(reason ? { reason } : {}),
  };
}

/**
 * The Marketplace's ranking (#5150). It is downloaded once, when the Marketplace
 * opens (the daemon keeps it at most 6 hours); nothing is fetched while the
 * switch is off, and nothing at app start. The card grid and the Trending shelf
 * both read this one copy.
 */
export function useSkillRanking(enabled: boolean): SkillRankingResult | null {
  const [result, setResult] = useState<SkillRankingResult | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    window.nekko
      .skillRanking?.()
      .then((r) => live && setResult(narrowResult(r)))
      .catch(() => live && setResult({ ranking: null, fetchedAt: null, stale: true }));
    return () => {
      live = false;
    };
  }, [enabled]);

  return result;
}

/**
 * The repositories trending in `period`, as cards. A click opens the repository's
 * skills in the app (`onOpen`); `opening` is the one being read. Pass `shared`
 * (from `useSkillRanking`) to reuse the Marketplace's copy; without it the shelf
 * reads the ranking itself. Its heading and period are the Marketplace's.
 */
export function SkillRankingShelf({
  enabled,
  shared,
  period,
  opening = null,
  onOpen,
}: {
  enabled: boolean;
  shared?: SkillRankingResult | null;
  period: RankingPeriod;
  opening?: string | null;
  onOpen: (repo: string) => void;
}) {
  const own = useSkillRanking(enabled && shared === undefined);
  const result = shared === undefined ? own : shared;

  if (!enabled || !result) return null;
  const { ranking, fetchedAt, stale, reason } = result;
  const repos: RankedSkillRepo[] = ranking ? ranking.rankings[period].slice(0, CARDS) : [];

  return (
    <section aria-label="Trending skills">
      {!ranking && <p className="text-xs text-ink-faint">Trending is not available yet. Open the Marketplace again when you are online.</p>}
      {ranking && stale && (
        <p className="mb-3 text-xs text-ink-faint">
          Showing the copy from {fetchedAt ? new Date(fetchedAt).toLocaleDateString() : 'earlier'}
          {reason && reason !== 'off' ? ', which could not be refreshed.' : '.'}
        </p>
      )}
      {ranking && repos.length === 0 && <p className="text-xs text-ink-faint">Nothing trending in this period yet.</p>}
      <div className="grid gap-3" style={{ gridTemplateColumns: SKILL_GRID }}>
        {repos.map((r) => (
          <TrendingCard key={r.repo} repo={r} period={period} opening={opening === r.repo} onOpen={() => onOpen(r.repo)} />
        ))}
      </div>
    </section>
  );
}

function TrendingCard({ repo: r, period, opening, onOpen }: { repo: RankedSkillRepo; period: RankingPeriod; opening: boolean; onOpen: () => void }) {
  const [owner, name] = r.repo.split('/');
  return (
    // The whole card opens the repository. The title button has no handler of its own: its click bubbles up here.
    <article className="card flex h-44 min-w-0 cursor-pointer flex-col gap-2 overflow-hidden p-4" aria-label={r.repo} aria-busy={opening} onClick={onOpen}>
      <button className="min-w-0 shrink-0 text-left" title={r.repo}>
        <span className="block truncate font-mono text-sm font-semibold hover:underline">{name ?? r.repo}</span>
      </button>
      <p className="shrink-0 truncate text-2xs text-ink-faint">{owner}</p>
      <p className="line-clamp-2 shrink-0 text-xs text-ink-soft">{r.description}</p>
      <div className="flex shrink-0 flex-wrap items-center gap-2 text-2xs text-ink-faint">
        <span>★ {formatCount(r.stars)}</span>
        <span style={{ color: 'var(--success-text)' }}>{gainedText(r, period)}</span>
        {r.license && <span>{r.license}</span>}
      </div>
      <div className="mt-auto flex shrink-0 items-center justify-between gap-2 pt-1 text-2xs">
        <span className="text-ink-soft" role={opening ? 'status' : undefined}>{opening ? 'Reading its skills…' : 'See its skills'}</span>
        <button
          className="text-ink-faint hover:text-ink"
          aria-label={`Open ${r.repo} on GitHub`}
          onClick={(e) => {
            e.stopPropagation();
            window.nekko.openPath(r.url).catch(() => {});
          }}
        >
          GitHub ↗
        </button>
      </div>
    </article>
  );
}
