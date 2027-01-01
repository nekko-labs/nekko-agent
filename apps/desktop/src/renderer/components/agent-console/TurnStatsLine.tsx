import type React from 'react';
import type { TurnStats } from '@nekko-agent/shared';
import { formatRate, turnTokensPerSecond } from '@nekko-agent/shared';
import { fmtTok } from './transcript.js';
import { useShown } from '../../simpleMode.js';
import { ArrowUpIcon, BoltIcon, CheckIcon, CodeIcon, CubeIcon, DialIcon, DownloadIcon, WrenchIcon } from '../../icons.js';
import { HoverTip } from '../HoverTip.js';


const EFFORT_LABEL: Record<NonNullable<TurnStats['effort']>, string> = {
  low: 'Low', medium: 'Medium', normal: 'Normal', high: 'High', xhigh: 'Extra high', max: 'Max',
};

/** Display names the transcript knows, so the line can name models rather than ids. */
export interface TurnStatsNames {
  provider?: (providerId: string) => string | undefined;
  model?: (providerId: string, modelId: string) => string | undefined;
}

/** The parts of the line, shared by the component and its tests. */
export function turnStatsParts(stats: TurnStats, names: TurnStatsNames = {}): string[] {
  const model = names.model?.(stats.providerId, stats.modelId) ?? stats.modelId;
  const provider = names.provider?.(stats.providerId);
  const tps = turnTokensPerSecond(stats);
  const parts = [provider ? `${model} · ${provider}` : model];
  if (stats.effort) parts.push(`${EFFORT_LABEL[stats.effort] ?? stats.effort} effort`);
  parts.push(`${fmtTok(stats.inputTokens + (stats.cacheReadTokens ?? 0) + (stats.cacheWriteTokens ?? 0))} in`);
  const cached = cachedShare(stats);
  if (cached !== null) parts.push(`${cached}% cached`);
  parts.push(`${fmtTok(stats.outputTokens)} out`);
  if (tps > 0) parts.push(`${formatRate(tps)} tok/s`);
  parts.push(`${Math.max(1, Math.round(stats.wallMs / 1000))}s`);
  const saved = codeModeSaved(stats);
  if (saved) parts.push(saved);
  return parts;
}

/**
 * How much of the reply's input the model took from its prompt cache rather
 * than computing again, as a whole percent: with a local model, the share of
 * the prompt it did not have to prefill. Null when the provider reported no
 * cache reads, so a provider without counters never shows a made-up 0%.
 */
export function cachedShare(stats: TurnStats): number | null {
  const read = stats.cacheReadTokens ?? 0;
  if (read <= 0) return null;
  const total = stats.inputTokens + read + (stats.cacheWriteTokens ?? 0);
  return Math.min(100, Math.floor((read / total) * 100));
}

/** "≈12k saved by code mode", when a code-mode reply came out ahead. */
export function codeModeSaved(stats: TurnStats): string | null {
  const c = stats.codeMode;
  return c && c.tokensSaved > 0 ? `≈${fmtTok(c.tokensSaved)} saved by code mode` : null;
}

type RowIcon = (p: { className?: string }) => React.ReactElement;

/** One line of the hover detail: an icon, the line, and any sub-lines under it. */
export interface TurnStatsRow { icon: RowIcon; text: string; sub?: string[] }

/** Where a code-mode reply's estimate comes from, for the hover detail. */
function codeModeRow(stats: TurnStats): TurnStatsRow | null {
  const c = stats.codeMode;
  if (!c) return null;
  const n = (v: number) => Math.round(v).toLocaleString();
  return {
    icon: CodeIcon,
    text: `Code mode (estimated, ~4 characters a token): ${c.tokensSaved >= 0 ? `${n(c.tokensSaved)} saved` : `${n(-c.tokensSaved)} more than a tool list`}`,
    sub: [
      `Tool definitions not sent: ${n(c.schemaTokensSaved)} (${n(c.schemaTokensPerCall)} a call for ${c.toolsWrapped} tools, ${stats.calls} call${stats.calls === 1 ? '' : 's'})`,
      `Results kept out of context: ${n(c.resultTokensSaved)} (${c.toolCalls} tool call${c.toolCalls === 1 ? '' : 's'} in ${c.runs} run${c.runs === 1 ? '' : 's'})`,
      `Tool lookups: −${n(c.searchTokens)}`,
    ],
  };
}

/** The hover detail's rows, exact counts, each with its icon. */
export function turnStatsRows(stats: TurnStats): TurnStatsRow[] {
  const cache = (stats.cacheReadTokens ?? 0) + (stats.cacheWriteTokens ?? 0);
  const share = cachedShare(stats);
  const rows: Array<TurnStatsRow | null> = [
    { icon: CubeIcon, text: `Model: ${stats.modelId} (${stats.providerId})` },
    stats.effort ? { icon: DialIcon, text: `Effort: ${stats.effort}` } : null,
    { icon: DownloadIcon, text: `Input: ${stats.inputTokens.toLocaleString()} new${cache ? ` + ${(stats.cacheReadTokens ?? 0).toLocaleString()} cache read + ${(stats.cacheWriteTokens ?? 0).toLocaleString()} cache write` : ''}` },
    share !== null ? { icon: BoltIcon, text: `Prompt cache: ${share}% of the input reused, not computed again` } : null,
    { icon: ArrowUpIcon, text: `Output: ${stats.outputTokens.toLocaleString()}` },
    { icon: WrenchIcon, text: `${stats.calls} model call${stats.calls === 1 ? '' : 's'}${stats.steps ? `, ${stats.steps} tool step${stats.steps === 1 ? '' : 's'}` : ''}` },
    codeModeRow(stats),
  ];
  return rows.filter((r): r is TurnStatsRow => !!r);
}

/** The same detail as plain text: the tip's accessible label. */
export function turnStatsTitle(stats: TurnStats): string {
  return turnStatsRows(stats).flatMap((r) => [r.text, ...(r.sub ?? []).map((l) => `  ${l}`)]).join('\n');
}

/** The hover detail: one row per measurement, an icon leading each. */
function TurnStatsDetail({ stats }: { stats: TurnStats }) {
  return <ul className="turn-stats-detail" data-turn-stats-detail>
    {turnStatsRows(stats).map(({ icon: Icon, text, sub }) => <li key={text}>
      <Icon className="turn-stats-detail__icon" />
      <span>
        {text}
        {sub && <ul>{sub.map((l) => <li key={l}>{l}</li>)}</ul>}
      </span>
    </li>)}
  </ul>;
}

/**
 * A finished reply's closing row: "Done." on the left and its measurements
 * right-aligned on the same line. At least 30px always separates the two, and
 * when the row is too narrow the measurements wrap onto the next line (still
 * right-aligned). Without a Done the stats keep their own line.
 */
export function DoneRow({ done, stats, names }: { done: boolean; stats?: TurnStats; names?: TurnStatsNames }) {
  if (!done) return stats ? <ReplyStatsRow stats={stats} names={names} /> : null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-8 gap-y-0.5 text-2xs text-ink-faint" data-done-row>
      <span className="flex shrink-0 items-center gap-2">
        <span className="flex items-center gap-1"><CheckIcon className="h-3 w-3" />Done.</span>
      </span>
      {stats && <TurnStatsLine stats={stats} names={names} inline />}
    </div>
  );
}

/** Turn measurements and model provenance when there is no Done row. */
export function ReplyStatsRow({ stats, names }: { stats: TurnStats; names?: TurnStatsNames }) {
  return <TurnStatsLine stats={stats} names={names} />;
}

/**
 * A finished reply's measurements, kept in the transcript under the reply:
 * which model and effort produced it, what it read and wrote, how fast. Lets a
 * long chat show where the tokens went, and which stretch ran on which model.
 */
export function TurnStatsLine({ stats, names, inline = false }: { stats: TurnStats; names?: TurnStatsNames; inline?: boolean }) {
  if (!useShown('stats')) return null;
  return (
    // `inline`: sits right-aligned in the reply's Done row (see DoneRow).
    <HoverTip label={turnStatsTitle(stats)} content={<TurnStatsDetail stats={stats} />} side="top">
      <div className={`${inline ? 'ml-auto justify-end' : 'mt-1'} flex min-w-0 flex-wrap items-center gap-x-2 text-2xs text-ink-faint`} data-turn-stats tabIndex={0}>
        {turnStatsParts(stats, names).map((p, i) => <span key={i}>{i > 0 && '· '}{p}</span>)}
      </div>
    </HoverTip>
  );
}
