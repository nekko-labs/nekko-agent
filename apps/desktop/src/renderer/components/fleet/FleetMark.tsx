import React from 'react';

/**
 * The mark that stands for one computer in Fleet (#5793). Its shape says when
 * the computer takes work, so it never depends on colour; a hole in it means
 * the computer is working now.
 */
export type FleetMode = 'always' | 'idle' | 'vm' | 'off';

/** The mark drawn inside a larger picture, with its top left corner at `x`, `y`. */
export function MarkShape({ x = 0, y = 0, size: s, mode, working = false }: { x?: number; y?: number; size: number; mode: FleetMode; working?: boolean }) {
  const color = mode === 'off' ? 'var(--ink-faint)' : working ? 'var(--accent)' : 'var(--success)';
  const k = s * 0.13;
  const frame = { x: k / 2, y: k / 2, width: s - k, height: s - k, rx: s * 0.22, fill: 'none', stroke: color, strokeWidth: k };
  return (
    <g transform={`translate(${x} ${y})`} data-mark={mode} data-working={working || undefined}>
      {mode === 'always' && <rect width={s} height={s} rx={s * 0.22} fill={color} />}
      {mode === 'vm' && <circle cx={s / 2} cy={s / 2} r={s / 2} fill={color} />}
      {(mode === 'idle' || mode === 'off') && <rect {...frame} />}
      {mode === 'idle' && <path d={`M${k} ${s / 2}H${s - k}V${s * 0.76}a${s * 0.12} ${s * 0.12} 0 0 1 ${-s * 0.12} ${s * 0.12}H${k + s * 0.12}a${s * 0.12} ${s * 0.12} 0 0 1 ${-s * 0.12} ${-s * 0.12}Z`} fill={color} />}
      {working && mode !== 'off' && <circle cx={s / 2} cy={mode === 'idle' ? s * 0.69 : s / 2} r={mode === 'idle' ? s * 0.13 : s * 0.19} fill="var(--paper)" />}
    </g>
  );
}

/** The mark beside a word that says the same thing. */
export function FleetMark({ size = 12, mode, working }: { size?: number; mode: FleetMode; working?: boolean }) {
  return <svg className="block shrink-0 self-center" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true"><MarkShape size={size} mode={mode} working={working} /></svg>;
}
