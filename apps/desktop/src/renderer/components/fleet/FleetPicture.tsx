import React, { useEffect, useState } from 'react';
import { MarkShape, type FleetMode } from './FleetMark.js';

/**
 * The company picture of Fleet's opening (#5793): twelve computers people
 * recognise, then each one's mark, then a step back to the whole fleet with
 * the same twelve in the middle. Plays once; reduced motion starts at the end.
 */
type Kind = 'laptop' | 'server' | 'pc' | 'vm';
const EDGE = { stroke: 'var(--ink-faint)', strokeWidth: 1.2 };
const Lines = ({ d, color = 'var(--ink-faint)' }: { d: string; color?: string }) => <path d={d} stroke={color} strokeWidth="2" strokeLinecap="round" />;

/** One computer, about 60 by 46, centred on 0,0. */
export function ComputerShape({ kind, mode, working = false }: { kind: Kind; mode: FleetMode; working?: boolean }) {
  const lit = working ? 'var(--accent)' : 'var(--ink-faint)';
  const lamp = mode === 'off' ? 'var(--ink-faint)' : working ? 'var(--accent)' : 'var(--success)';
  if (kind === 'server') return <>
    <rect x="-21" y="-23" width="42" height="46" rx="5" fill="var(--surface-2)" {...EDGE} />
    {[-18, -5, 8].map((y) => <g key={y}><rect x="-16" y={y} width="32" height="10" rx="2.5" fill="var(--paper)" /><circle cx="-11" cy={y + 5} r="2" fill={lamp} /><Lines d={`M-5 ${y + 5}H11`} /></g>)}
  </>;
  if (kind === 'vm') return <>
    <rect x="-28" y="-22" width="56" height="44" rx="7" stroke="var(--ink-faint)" strokeWidth="1.6" strokeDasharray="4 4" />
    <rect x="-20" y="-14" width="40" height="28" rx="4" fill="var(--paper)" {...EDGE} />
    <text y="4.5" textAnchor="middle" fill={working ? 'var(--accent)' : 'var(--ink-soft)'} fontSize="13" fontWeight="600">VM</text>
  </>;
  if (kind === 'pc') return <>
    <rect x="-30" y="-20" width="38" height="27" rx="3" fill="var(--surface-2)" {...EDGE} /><rect x="-27" y="-17" width="32" height="21" rx="1.5" fill="var(--paper)" />
    {mode !== 'off' && <Lines d="M-22 -11H-5M-22 -5H-11" color={lit} />}
    <Lines d="M-11 7V14M-19 15H-3" />
    <rect x="13" y="-20" width="17" height="36" rx="3" fill="var(--surface-2)" {...EDGE} /><Lines d="M18 -14H25M18 -9H25" /><circle cx="21.5" cy="9" r="2.4" fill={lamp} />
  </>;
  if (mode === 'off') return <>
    <rect x="-28" y="9" width="56" height="5" rx="2.5" fill="var(--surface-2)" {...EDGE} /><rect x="-30" y="15" width="60" height="5" rx="2.5" fill="var(--surface-2)" {...EDGE} />
    <Lines d="M4 -9H10L4 -2H10M15 -5H19L15 0H19" />
  </>;
  return <>
    <rect x="-24" y="-20" width="48" height="33" rx="4" fill="var(--surface-2)" {...EDGE} /><rect x="-20" y="-16" width="40" height="25" rx="2" fill="var(--paper)" />
    <Lines d="M-15 -9H4M-15 -3H-3" color={lit} /><path d="M-30 15H30L27 20H-27Z" fill="var(--surface-2)" {...EDGE} />
  </>;
}

const NEAR: readonly [Kind, FleetMode, boolean?][] = [
  ['laptop', 'idle'], ['server', 'always', true], ['vm', 'vm'], ['pc', 'idle'],
  ['server', 'always'], ['laptop', 'off'], ['pc', 'idle', true], ['vm', 'vm', true],
  ['vm', 'vm'], ['pc', 'off'], ['server', 'always', true], ['laptop', 'idle'],
];
const MODES: readonly FleetMode[] = ['idle', 'always', 'vm', 'idle', 'off', 'idle', 'vm', 'always', 'off', 'idle', 'vm', 'off', 'idle'];
const COLS = 19, STEP = 13, LEFT = 28, TOP = 30;
/** Where the twelve sit in the whole fleet: columns 8 to 11, rows 3 to 5. */
const inMiddle = (col: number, row: number) => col >= 8 && col < 12 && row >= 3 && row < 6;
const FAR = Array.from({ length: COLS * 10 }, (_, i) => ({ i, col: i % COLS, row: Math.floor(i / COLS) })).filter((c) => !inMiddle(c.col, c.row));

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function FleetPicture() {
  const [step, setStep] = useState(() => (still() ? 3 : 1));
  useEffect(() => {
    if (step === 3) return;
    const t = setTimeout(() => setStep(step + 1), step === 1 ? 1300 : 900);
    return () => clearTimeout(t);
  }, [step]);
  return (
    <svg className="fleet-picture" data-step={step} viewBox="0 0 300 188" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
      <rect width="300" height="188" fill="var(--accent-soft)" />
      {FAR.map(({ i, col, row }) => {
        const mode = MODES[(i * 7 + (i >> 3)) % MODES.length];
        return <g key={i} className="fleet-far" style={{ transitionDelay: step === 3 ? `${Math.round((Math.abs(col - 9.5) + Math.abs(row - 4)) * 35)}ms` : undefined }}>
          <MarkShape x={LEFT + col * STEP} y={TOP + row * STEP} size={9} mode={mode} working={(i * 5) % 11 < 4} />
        </g>;
      })}
      {NEAR.map(([kind, mode, working], i) => {
        const col = i % 4, row = Math.floor(i / 4);
        const at = step === 3 ? `translate(${LEFT + (8 + col) * STEP + 4.5}px, ${TOP + (3 + row) * STEP + 4.5}px)` : `translate(${42 + col * 72}px, ${36 + row * 58}px)`;
        return <g key={i} className="fleet-near" style={{ transform: at }}>
          <g className="fleet-near-computer"><ComputerShape kind={kind} mode={mode} working={working} /></g>
          <g className="fleet-near-mark"><MarkShape x={-13} y={-13} size={26} mode={mode} working={working} /></g>
        </g>;
      })}
    </svg>
  );
}

const CAT = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';

/** The one-person picture: a laptop, a spare computer, and Nekko linking them. */
export function PairPicture() {
  return (
    <svg className="fleet-picture" viewBox="0 0 300 188" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
      <rect width="300" height="188" fill="var(--accent-soft)" />
      <path d="M0 158H300" stroke="var(--line)" strokeWidth="2" />
      <path d="M84 100C122 42 190 42 226 96" stroke="var(--accent)" strokeWidth="2.5" strokeDasharray="1 8" strokeLinecap="round" />
      <g transform="translate(70 128) scale(1.5)"><ComputerShape kind="laptop" mode="idle" /></g>
      <g transform="translate(232 134) scale(1.5)"><ComputerShape kind="pc" mode="always" working /></g>
      <g transform="translate(128 34) scale(1.7)" shapeRendering="crispEdges">
        <path d={CAT} fill="var(--invite-cat)" stroke="var(--invite-cat-edge)" strokeWidth="2" />
        <path fill="var(--invite-cat-edge)" d="M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z" /><path fill="var(--accent)" d="M15 20H17V21H15Z" />
      </g>
    </svg>
  );
}
