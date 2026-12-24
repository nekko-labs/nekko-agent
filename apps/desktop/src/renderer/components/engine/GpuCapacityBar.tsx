import type { FitPlan } from '@nekko-agent/shared';
import { HoverTip } from '../HoverTip.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { contextStops } from './loadSettings.js';
import './gpuCapacity.css';
import { tx, useTexts } from '../../texts.js';

/** `bytes` fits in available VRAM; `over` is the rest of the band, past it. */
type Band = { id: string; label: string; value: string; detail: string; bytes: number; over: number };
type Geometry = Pick<FitPlan, 'weightsBytes' | 'overheadBytes' | 'kvCacheBytes'>;

/**
 * Widths are incremental bytes; context labels are cumulative token milestones.
 * Every band keeps its full width so all milestones stay on the bar. When the full
 * context does not fit, its band is the red "Required for full context" in place of
 * Maximum, valued at the VRAM still missing.
 */
export function capacityBands(plan: Geometry, free: number, max: number, recommended: number | null): Band[] {
  const base = plan.weightsBytes + plan.overheadBytes;
  const full = base + plan.kvCacheBytes;
  const bands: Band[] = [{ id: 'model', label: tx('Model'), value: formatBytes(base), bytes: Math.min(base, free), over: Math.max(0, base - free),
    detail: `${tx('{weights} of weights and {buffers} of working buffers, before context.', { weights: formatBytes(plan.weightsBytes), buffers: formatBytes(plan.overheadBytes) })}${base > free ? ` ${tx('The model alone exceeds available VRAM.')}` : ''}` }];
  const minimum = contextStops(max)[0];
  type Stop = { id: string; label: string; target: number; why: string };
  const stops: Stop[] = [{ id: 'min', label: tx('Minimum'), target: minimum, why: tx('Smallest context in load settings.') }];
  if (recommended !== null && recommended >= minimum && recommended <= max) stops.push({ id: 'rec', label: tx('Recommended'), target: recommended, why: tx('Context per session in the speed recommendation, shown here at default precision.') });
  stops.push({ id: 'max', label: tx('Maximum'), target: max, why: tx('Longest context this model supports.') });
  // Stops at the same token count would leave the later ones zero-width and missing from the bar,
  // so they merge into the last of them, which keeps its colour and names the others.
  let previous = 0;
  stops.forEach((stop, i) => {
    if (stops[i + 1]?.target === stop.target) return;
    const merged = stops.filter(s => s.target === stop.target);
    const also = merged.slice(0, -1).map(s => s.label.toLowerCase());
    const why = merged.map(s => s.why).join(' ');
    const end = base + plan.kvCacheBytes * (stop.target / max);
    const start = base + plan.kvCacheBytes * (previous / max);
    const bytes = Math.min(free, end) - Math.min(free, start);
    const over = Math.max(free, end) - Math.max(free, start);
    previous = stop.target;
    if (stop.id === 'max' && full > free) {
      const name = also.length ? tx('Required for full context ({names})', { names: also.join(', ') }) : tx('Required for full context');
      bands.push({ id: 'short', label: name, value: tx('{size} more', { size: formatBytes(full - free) }), bytes, over,
        detail: tx('The model with its full {context} context needs {needed}. {free} is available, so {short} more is required.', { context: formatTokens(max), needed: formatBytes(full), free: formatBytes(free), short: formatBytes(full - free) }) });
      return;
    }
    const label = also.length ? `${stop.label} (${also.join(', ')})` : stop.label;
    bands.push({ id: stop.id, label, value: formatTokens(stop.target), bytes, over,
      detail: `${why} ${tx('{size} of context memory ({total} with the model).', { size: formatBytes(end - base), total: formatBytes(end) })} ${end > free ? tx('Does not fit now.') : tx('Fits now.')}` });
  });
  if (free > full) bands.push({ id: 'free', label: tx('Free after max'), value: formatBytes(free - full), bytes: free - full, over: 0, detail: tx('GPU memory left after loading the model with its full context.') });
  return bands;
}

export function GpuCapacityBar({ bands }: { bands: Band[] }) {
  useTexts();
  // One bar, each band one solid segment at its full size. When they need more than is
  // available, a line marks where available VRAM ends.
  const fits = bands.reduce((n, b) => n + b.bytes, 0);
  const over = bands.reduce((n, b) => n + b.over, 0);
  // With anything past it, everything up to the line is exactly the available VRAM.
  const share = (fits / (fits + over)) * 100;
  const align = share < 12 ? 'none' : share > 88 ? 'translateX(-100%)' : 'translateX(-50%)';
  return <>
    {over > 0 && <div className="gpu-capacity-mark" aria-hidden="true">
      <span style={{ left: `${share}%`, transform: align }}>{tx('{size} available', { size: formatBytes(fits) })}</span>
    </div>}
    <div className="gpu-capacity-track" aria-hidden="true">
      {bands.filter(b => b.bytes + b.over > 0).map(b => <HoverTip key={b.id} heading={b.label + ' · ' + b.value} label={b.detail} side="top">
        <span className="gpu-capacity-fill" data-band={b.id} style={{ flexGrow: b.bytes + b.over }} />
      </HoverTip>)}
      {over > 0 && <span className="gpu-capacity-edge" style={{ left: `${share}%` }} />}
    </div>
    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
      {bands.map(b => <HoverTip key={b.id} heading={b.label + ' · ' + b.value} label={b.detail} side="top">
        <div tabIndex={0} className="gpu-capacity-key">
          <dt className="flex items-center gap-1.5 text-xs text-ink-soft"><i aria-hidden="true" data-band={b.id} />{b.label}</dt>
          <dd className="mt-1 text-sm font-medium tabular-nums">{b.value}</dd>
        </div>
      </HoverTip>)}
    </dl>
  </>;
}
