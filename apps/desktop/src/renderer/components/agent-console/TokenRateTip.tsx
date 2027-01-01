import { HISTORY_BARS, type TokenRate } from '../../tokenRate.js';
import { fmtTok } from './transcript.js';

/**
 * What the activity row's tok/min stands for, on hover: the last ten minutes
 * as bars, then everything this reply has used so far and how much of it the
 * provider served from its cache.
 */
export function TokenRateTip({ rate }: { rate: TokenRate }) {
  const { subagents } = rate;
  const peak = Math.max(1, ...rate.bars);
  const share = rate.total > 0 ? Math.round((rate.cached / rate.total) * 100) : 0;
  const w = 160, h = 32, gap = 2, bw = (w - gap * (HISTORY_BARS - 1)) / HISTORY_BARS;
  return (
    <div className="flex flex-col gap-2 text-xs" data-token-rate-tip>
      <div className="font-semibold text-ink">Tokens per minute</div>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-label="Tokens per 30 seconds over the last 10 minutes" role="img">
        {rate.bars.map((n, i) => {
          const bh = n > 0 ? Math.max(2, Math.round((n / peak) * h)) : 1;
          return <rect key={i} x={i * (bw + gap)} y={h - bh} width={bw} height={bh} rx={1} fill={n > 0 ? 'var(--accent)' : 'var(--line)'} />;
        })}
      </svg>
      <div className="flex justify-between text-ink-faint"><span>10 min ago</span><span>now</span></div>
      <div className="flex flex-col gap-1 tabular-nums">
        <div className="flex justify-between gap-4"><span className="text-ink-soft">This reply</span><span>{fmtTok(rate.total)} tokens</span></div>
        <div className="flex justify-between gap-4"><span className="text-ink-soft">Cached</span><span>{fmtTok(rate.cached)} ({share}%)</span></div>
      </div>
      {subagents > 0 && <div className="text-ink-faint">Includes {subagents} {subagents === 1 ? 'subagent' : 'subagents'}</div>}
    </div>
  );
}
