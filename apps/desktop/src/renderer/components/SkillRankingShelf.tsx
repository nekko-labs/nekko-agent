import React, { useEffect, useState } from 'react';
import type { RankedSkillRepo, RankingPeriod, SkillRanking, SkillRankingResult } from '@nekko-agent/shared';
import { formatCount } from './runtimes/verdict.js';

const PERIODS: RankingPeriod[] = ['week', 'month', 'year'];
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
 * The repositories trending in `period`, two columns where there is room. Pass
 * `shared` (from `useSkillRanking`) to reuse the Marketplace's copy; without it
 * the shelf reads the ranking itself. Its heading and period are the Marketplace's.
 */
export function SkillRankingShelf({ enabled, shared, period }: { enabled: boolean; shared?: SkillRankingResult | null; period: RankingPeriod }) {
  const own = useSkillRanking(enabled && shared === undefined);
  const result = shared === undefined ? own : shared;

  if (!enabled || !result) return null;
  const { ranking, fetchedAt, stale, reason } = result;
  const rows: RankedSkillRepo[] = ranking ? ranking.rankings[period].slice(0, ROWS) : [];

  return (
    <section aria-label="Trending skills">
      {!ranking && <p className="text-xs text-ink-faint">Trending is not available yet. Open the Marketplace again when you are online.</p>}
      {ranking && stale && (
        <p className="text-xs text-ink-faint">
          Showing the copy from {fetchedAt ? new Date(fetchedAt).toLocaleDateString() : 'earlier'}
          {reason && reason !== 'off' ? ', which could not be refreshed.' : '.'}
        </p>
      )}
      {ranking && rows.length === 0 && <p className="text-xs text-ink-faint">Nothing trending in this period yet.</p>}
      <ul className="grid grid-cols-1 gap-x-10 @2xl:grid-cols-2">
        {rows.map((r) => (
          <li key={r.repo} className="min-w-0 py-1.5">
            <a
              href={r.url}
              className="block truncate text-sm font-medium hover:underline"
              onClick={(e) => {
                e.preventDefault();
                window.nekko.openPath(r.url).catch(() => {});
              }}
            >
              {r.repo}
            </a>
            <p className="truncate text-xs text-ink-faint">
              ★ {formatCount(r.stars)} · +{formatCount(r.gained)}
              {r.description ? ` · ${r.description}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
