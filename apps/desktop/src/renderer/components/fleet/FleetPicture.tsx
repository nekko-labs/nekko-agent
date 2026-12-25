import React, { useEffect, useState } from 'react';
import { ComputerParts } from './ComputerArt.js';
import { faded, type ArtState, type Kind } from './fleetArt.js';

/**
 * The two pictures of Fleet's opening (#5855). A company: twelve computers
 * people recognise, then a step back to the whole fleet with the same twelve
 * in the middle, still computers. One person: Nekko at a laptop, handing a
 * task to the computer beside it. Each plays once; reduced motion shows the end.
 */
const NEAR: readonly [Kind, ArtState][] = [
  ['laptop', 'free'], ['server', 'working'], ['vm', 'free'], ['pc', 'free'],
  ['server', 'free'], ['laptop', 'off'], ['pc', 'working'], ['vm', 'working'],
  ['vm', 'free'], ['pc', 'off'], ['server', 'working'], ['laptop', 'free'],
];
const KINDS: readonly Kind[] = ['laptop', 'vm', 'pc', 'server', 'vm', 'laptop', 'pc', 'vm', 'laptop', 'server', 'vm', 'pc', 'laptop'];
const COLS = 12, ROWS = 8;
const spot = (col: number, row: number) => [15 + col * 24.5, 16 + row * 22.4] as const;
/** Where the twelve sit in the whole fleet: columns 4 to 7, rows 3 to 5. */
const inMiddle = (col: number, row: number) => col >= 4 && col < 8 && row >= 3 && row < 6;
const FAR = Array.from({ length: COLS * ROWS }, (_, i) => {
  const n = (i * 7 + (i >> 3)) % KINDS.length;
  const state: ArtState = n === 5 || n === 11 ? 'off' : (i * 5) % 11 < 4 ? 'working' : 'free';
  return { i, col: i % COLS, row: Math.floor(i / COLS), kind: KINDS[n], state };
}).filter((c) => !inMiddle(c.col, c.row));
/** A computer's width in the whole fleet, in the picture's units. */
const TINY = 0.31;

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** 1, then 2 after `wait` ms: transitions do the moving, as an inactive window pauses keyframes. */
function usePlayOnce(wait: number): 1 | 2 {
  const [step, setStep] = useState<1 | 2>(() => (still() ? 2 : 1));
  useEffect(() => {
    if (step === 2) return;
    const t = setTimeout(() => setStep(2), wait);
    return () => clearTimeout(t);
  }, [step, wait]);
  return step;
}

export function FleetPicture() {
  const step = usePlayOnce(1300);
  return (
    <svg className="fleet-picture" data-step={step} viewBox="0 0 300 188" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
      <rect width="300" height="188" fill="var(--accent-soft)" />
      {FAR.map(({ i, col, row, kind, state }) => {
        const [x, y] = spot(col, row);
        return <g key={i} className="fleet-far" style={{ transitionDelay: step === 2 ? `${Math.round((Math.abs(col - 5.5) + Math.abs(row - 4)) * 50)}ms` : undefined }}>
          <g transform={`translate(${x} ${y}) scale(${TINY})`} opacity={faded(state) ? 0.6 : undefined}><ComputerParts kind={kind} state={state} width={20} /></g>
        </g>;
      })}
      {NEAR.map(([kind, state], i) => {
        const col = i % 4, row = Math.floor(i / 4), [x, y] = spot(4 + col, 3 + row);
        return <g key={i} className="fleet-near" style={{ transform: step === 2 ? `translate(${x}px, ${y}px) scale(${TINY})` : `translate(${42 + col * 72}px, ${36 + row * 58}px)` }}>
          <g className="fleet-near-large"><ComputerParts kind={kind} state={state} /></g>
          <g className="fleet-near-small"><ComputerParts kind={kind} state={state} width={20} /></g>
        </g>;
      })}
    </svg>
  );
}

const CAT = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';
const EDGE = { stroke: 'var(--ink-faint)', strokeWidth: 1.6 };
const Line = ({ d, stroke = 'var(--ink-faint)', width = 3 }: { d: string; stroke?: string; width?: number }) => <path d={d} stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;

export function HandOffPicture() {
  const step = usePlayOnce(500);
  const fur = { fill: 'var(--invite-cat)', stroke: 'var(--invite-cat-edge)' };
  return (
    <svg className="fleet-picture" data-step={step} data-fleet-handoff viewBox="0 0 300 188" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
      <rect width="300" height="188" fill="var(--accent-soft)" />
      <rect y="150" width="300" height="38" fill="var(--surface-2)" /><path d="M0 150H300" stroke="var(--line)" strokeWidth="2" />
      <g shapeRendering="crispEdges">
        <path d="M58 104H112V150H58Z" {...fur} strokeWidth="4" />
        <g transform="translate(37 24) scale(3)"><path d={CAT} {...fur} strokeWidth="1.5" /><path fill="var(--invite-cat-edge)" d="M12 16H14V19H12Z M20 16H22V19H20Z" /><path fill="var(--accent)" d="M16 20H18V21H16Z" /></g>
        <path className="fleet-paw" d="M104 118H146V132H104Z" {...fur} strokeWidth="4" />
      </g>
      <rect x="42" y="104" width="86" height="46" rx="6" fill="var(--surface)" {...EDGE} /><path transform="translate(75 116) scale(.62)" d={CAT} fill="var(--ink-faint)" opacity=".55" /><rect x="34" y="149" width="102" height="6" rx="3" fill="var(--surface)" {...EDGE} />
      <rect x="182" y="62" width="78" height="56" rx="6" fill="var(--surface)" {...EDGE} /><rect x="188" y="68" width="66" height="44" rx="3" fill="var(--paper)" /><Line d="M221 119V144M204 148H238" width={4} />
      <rect x="268" y="84" width="24" height="65" rx="5" fill="var(--surface)" {...EDGE} /><Line d="M274 94H286M274 101H286" width={2} /><circle cx="280" cy="136" r="3.4" fill="var(--success)" />
      <Line d="M195 78l3 3l5 -6M195 90l3 3l5 -6" stroke="var(--success)" width={2.4} /><Line d="M210 79H244M210 91H236" />
      <rect x="195" y="101" width="52" height="5" rx="2.5" fill="var(--surface-2)" /><rect className="fleet-progress" x="195" y="101" width="34" height="5" rx="2.5" fill="var(--accent)" />
      <g className="fleet-task"><g transform="rotate(-7 160 106)"><rect x="142" y="84" width="34" height="42" rx="5" fill="var(--paper)" stroke="var(--accent)" strokeWidth="2" /><Line d="M149 95H169M149 103H169M149 111H161" stroke="var(--accent)" width={2.6} /></g></g>
    </svg>
  );
}
