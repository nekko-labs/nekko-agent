import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SyncDevice, SyncPhase } from '@nekko-agent/shared';
import { reducedMotionQuery } from '../../motion.js';
import { tx } from '../../texts.js';
import { ComputerParts } from '../fleet/ComputerArt.js';
import { NekkoCloudMarkPaths } from './NekkoCloudMark.js';

/** What to draw a device as. A device says only its name, so its name decides; most are computers. */
export function deviceKind(label: string | null | undefined): 'phone' | 'laptop' | 'pc' | 'server' {
  const name = (label ?? '').toLowerCase();
  if (/iphone|ipad|android|pixel|galaxy|phone|tablet/.test(name)) return 'phone';
  if (/book|laptop|thinkpad|surface|xps/.test(name)) return 'laptop';
  if (/server|nas\b|rack/.test(name)) return 'server';
  return 'pc';
}

/** A device as a small drawing, a phone included. */
export function DeviceArt({ label, width = 64, off = false }: { label: string | null | undefined; width?: number; off?: boolean }) {
  const kind = deviceKind(label);
  return (
    <svg className="device-art" width={width} height={Math.round(width * 52 / 66)} viewBox="-33 -26 66 52" fill="none" aria-hidden="true" data-device={kind} data-off={off || undefined}>
      {kind === 'phone' ? <>
        <rect x="-11" y="-21" width="22" height="42" rx="4.5" fill="var(--surface-2)" stroke="var(--ink-faint)" strokeWidth="1.2" />
        <rect x="-8" y="-17" width="16" height="34" rx="2" fill="var(--paper)" />
        <path d="M-4 -8H4M-4 -2H1" stroke="var(--ink-faint)" strokeWidth="2" strokeLinecap="round" />
        <circle cy="11" r="1.8" fill={off ? 'var(--ink-faint)' : 'var(--success)'} />
      </> : <ComputerParts kind={kind} state={off ? 'paused' : 'free'} />}
    </svg>
  );
}

const TOP = 64, DROP = 72, MOST = 4;

/**
 * Sync as a picture: every device side by side, each joined to Nekko Cloud.
 * While a sync runs, sealed packets travel each link both ways. At rest it is
 * still, and paused the links fade; reduced motion keeps it still always.
 */
export function SyncVisual({ phase, devices }: { phase: SyncPhase; devices: Pick<SyncDevice, 'id' | 'label' | 'thisDevice'>[] }) {
  const reduced = usePrefersReducedMotion();
  const moving = phase === 'syncing' && !reduced;
  const dim = phase === 'signed-out' || phase === 'off' || phase === 'needs-plan' || phase === 'paused';
  const tone = phase === 'error' ? 'error' : phase === 'idle' ? 'ok' : phase === 'awaiting-approval' || phase === 'needs-join' ? 'wait' : 'neutral';
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(704);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => { if (el.clientWidth) setW(el.clientWidth); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // This computer first, then the rest; a long list ends in how many more.
  const sorted = [...devices].sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice));
  const shown = sorted.slice(0, MOST);
  const more = sorted.length - shown.length;
  const mid = w / 2;
  const at = (i: number) => (w / shown.length) * (i + 0.5);
  const path = (i: number) => (Math.abs(at(i) - mid) < 1 ? `M ${mid} ${TOP} V ${TOP + DROP}` : `M ${mid} ${TOP} C ${mid} ${TOP + DROP * 0.7}, ${at(i)} ${TOP + DROP * 0.3}, ${at(i)} ${TOP + DROP}`);
  return (
    <div ref={box} className={`sync-visual tone-${tone}${dim ? ' is-dim' : ''}${moving ? ' is-moving' : ''}`}>
      <svg width={w} height={TOP + DROP} viewBox={`0 0 ${w} ${TOP + DROP}`} aria-hidden="true">
        {shown.map((d, i) => <path key={d.id} className="sync-link" d={path(i)} pathLength={1} />)}
        {moving && shown.flatMap((d, i) => [false, true].map((up) => <Packet key={`${d.id}${up}`} path={path(i)} up={up} delay={i * 0.15 + (up ? 0.55 : 0)} />))}
        <svg x={mid - 48} y="0" width="96" height="60" viewBox="0 4 64 40"><NekkoCloudMarkPaths hop={false} /></svg>
      </svg>
      <span className="sync-visual-cloud" aria-hidden="true">{tx('Nekko Cloud, encrypted')}</span>
      <ul style={{ gridTemplateColumns: `repeat(${Math.max(1, shown.length)}, minmax(0, 1fr))` }}>
        {shown.map((d, i) => (
          <li key={d.id} style={{ animationDelay: `${i * 50}ms` }}>
            <DeviceArt label={d.label} width={96} off={dim && d.thisDevice} />
            <b>{d.label ?? tx('Device')}</b>
            <small>{d.thisDevice ? tx('This computer') : ' '}</small>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-center text-xs text-ink-faint">{more === 1 ? tx('and 1 more') : tx('and {n} more', { n: more })}</p>}
    </div>
  );
}

function Packet({ path, up, delay }: { path: string; up: boolean; delay: number }) {
  return (
    // Hidden until its motion starts, or it would wait at the picture's origin.
    <g className="sync-packet" visibility="hidden">
      <set attributeName="visibility" to="visible" begin={`${delay}s`} />
      <rect x="-6" y="-4.5" width="12" height="9" rx="2.5" />
      <animateMotion dur="1.4s" begin={`${delay}s`} repeatCount="indefinite" path={path} keyPoints={up ? '1;0' : '0;1'} keyTimes="0;1" calcMode="spline" keySplines="0.45 0 0.25 1" />
      <animate attributeName="opacity" dur="1.4s" begin={`${delay}s`} repeatCount="indefinite" values="0;1;1;0" keyTimes="0;0.15;0.85;1" />
    </g>
  );
}

function usePrefersReducedMotion() {
  const [query] = useState(reducedMotionQuery);
  const [reduced, setReduced] = useState(() => query.matches);
  useEffect(() => {
    const on = () => setReduced(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, [query]);
  return reduced;
}
