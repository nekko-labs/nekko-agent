import React, { useEffect, useRef, useState } from 'react';
import { useShown } from '../simpleMode.js';
import { useFloatingMenu } from './floatingMenu.js';

/*
 * What shows (decision 0144, spec desktop/show-or-hide-each-piece): one Show or
 * Hide switch per piece, chosen in Settings > Customize > What shows. A shown
 * piece that means nothing right now still stays out of sight.
 */

export { useShown, useSimpleChoices } from '../simpleMode.js';

/** Renders its children only while the listed piece is on screen. */
export function Shown({ id, children }: { id: string; children: React.ReactNode }) {
  return useShown(id) ? <>{children}</> : null;
}

/** A popover in a portal that closes on an outside click or Escape. */
export function usePopover(width: number, tallest?: number) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const style = useFloatingMenu(open, anchor, width, tallest);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { const t = e.target as Node; if (!anchor.current?.contains(t) && !pop.current?.contains(t)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return { open, setOpen, anchor, pop, style };
}

/* ── Gauges ─────────────────────────────────────────────────────────────── */

/** Where `fraction` of a 240° sweep, open at the bottom, lands on a circle. */
const at = (c: number, r: number, fraction: number) => {
  const a = ((150 + 240 * Math.max(0, Math.min(1, fraction))) * Math.PI) / 180;
  return { x: c + r * Math.cos(a), y: c + r * Math.sin(a) };
};

/** A gauge's arc, `fraction` of the sweep, as an SVG path. */
export function arcPath(size: number, width: number, fraction: number): string {
  const c = size / 2;
  const r = c - width / 2;
  const f = Math.max(0, Math.min(1, fraction));
  const s = at(c, r, 0);
  const e = at(c, r, f);
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${240 * f > 180 ? 1 : 0} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

/** How hard the model works, as a dial: one notch per level the model takes. */
export function EffortDial({ index, count, size = 18 }: { index: number; count: number; size?: number }) {
  const f = (index + 1) / Math.max(1, count);
  const w = Math.max(2, size * 0.12);
  const c = size / 2;
  const tip = at(c, c * 0.72, f);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="effort-dial shrink-0">
      <path d={arcPath(size, w, 1)} fill="none" stroke="var(--surface-2)" strokeWidth={w} strokeLinecap="round" />
      <path d={arcPath(size, w, f)} fill="none" stroke="var(--accent)" strokeWidth={w} strokeLinecap="round" />
      <line x1={c} y1={c} x2={tip.x} y2={tip.y} stroke="var(--ink)" strokeWidth={Math.max(1.5, size * 0.07)} strokeLinecap="round" style={{ transition: 'all 200ms ease-out' }} />
      <circle cx={c} cy={c} r={size * 0.08} fill="var(--ink)" />
    </svg>
  );
}
