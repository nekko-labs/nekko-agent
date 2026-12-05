import type { SpeedText } from './recommendationText.js';
import { HoverTip } from '../HoverTip.js';

/**
 * A speed as one figure, "~118 tok/s": the average over a typical reply, with
 * what it is made of (reading the prompt, writing the reply, the hardware and
 * calibration behind each) a hover away. Without a breakdown (an older
 * daemon) the reason is the figure's plain title.
 */
export function SpeedFigure({ speed, basis, className = 'text-ink-soft' }: { speed: SpeedText; basis?: string; className?: string }) {
  const figure = (
    <span className={`tabular-nums ${className}`} data-speed-basis={basis ?? 'unknown'} title={speed.tip ? undefined : speed.title}
      tabIndex={speed.tip ? 0 : undefined} aria-label={speed.tip ? speed.title : undefined}>
      {speed.text}
    </span>
  );
  if (!speed.tip) return figure;
  return <HoverTip label={speed.title} content={<SpeedTipBody tip={speed.tip} />} side="top">{figure}</HoverTip>;
}

export function SpeedTipBody({ tip }: { tip: NonNullable<SpeedText['tip']> }) {
  return (
    <div className="grid gap-2 text-xs" data-speed-tip>
      <div>
        <p className="font-medium text-ink">{tip.heading}</p>
        <p className="text-ink-soft">{tip.lead}</p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {tip.rows.map(r => (
          <div key={r.label} className="contents">
            <dt className="text-ink-faint">{r.label}</dt>
            <dd className="text-ink">
              {r.value}
              {r.basis && <span className="block text-ink-faint">{r.basis}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {tip.notes.map(n => <p key={n} className="text-ink-faint">{n}</p>)}
    </div>
  );
}
