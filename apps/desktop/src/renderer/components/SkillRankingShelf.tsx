import React, { useEffect, useState } from 'react';
import type { RankedSkillRepo, RankingPeriod, SkillRanking, SkillRankingResult } from '@nekko-agent/shared';
import { formatCount } from './runtimes/verdict.js';

const PERIODS: RankingPeriod[] = ['week', 'month', 'year'];
const PERIOD_LABEL: Record<RankingPeriod, string> = { week: 'Week', month: 'Month', year: 'Year' };
/** Rows per period: the shelf is a short list, the card grid comes later (#5151). */
const ROWS = 10;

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
 * The Trending shelf. Pass `shared` (from `useSkillRanking`) to reuse the
 * Marketplace's copy; without it the shelf reads the ranking itself.
 */
export function SkillRankingShelf({ enabled, shared }: { enabled: boolean; shared?: SkillRankingResult | null }) {
  const own = useSkillRanking(enabled && shared === undefined);
  const [period, setPeriod] = useState<RankingPeriod>('week');
  const result = shared === undefined ? own : shared;

  if (!enabled || !result) return null;
  const { ranking, fetchedAt, stale, reason } = result;
  const rows: RankedSkillRepo[] = ranking ? ranking.rankings[period].slice(0, ROWS) : [];

  return (
    <section className="mb-4" aria-label="Trending skills">
      <div className="flex items-center justify-between px-2">
        <p className="text-xs font-medium text-ink-soft">Trending</p>
        <span className="flex items-center gap-2 text-2xs">
          {PERIODS.map((p) => (
            <button
              key={p}
              className={p === period ? 'text-ink' : 'text-accent hover:underline'}
              aria-pressed={p === period}
              onClick={() => setPeriod(p)}
            >
              {PERIOD_LABEL[p]}
            </button>
          ))}
        </span>
      </div>
      {!ranking && <p className="px-2 pt-1 text-2xs text-ink-faint">Trending is not available yet. Open the Marketplace again when you are online.</p>}
      {ranking && stale && (
        <p className="px-2 pt-1 text-2xs text-ink-faint">
          Showing the copy from {fetchedAt ? new Date(fetchedAt).toLocaleDateString() : 'earlier'}
          {reason && reason !== 'off' ? ', which could not be refreshed.' : '.'}
        </p>
      )}
      {ranking && rows.length === 0 && <p className="px-2 pt-1 text-2xs text-ink-faint">Nothing trending in this period yet.</p>}
      <ul className="mt-1">
        {rows.map((r) => (
          <li key={r.repo} className="px-2 py-1">
            <a
              href={r.url}
              className="block truncate text-xs font-medium hover:underline"
              onClick={(e) => {
                e.preventDefault();
                window.nekko.openPath(r.url).catch(() => {});
              }}
            >
              {r.repo}
            </a>
            <p className="truncate text-2xs text-ink-faint">
              ★ {formatCount(r.stars)} · +{formatCount(r.gained)}
              {r.description ? ` · ${r.description}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
