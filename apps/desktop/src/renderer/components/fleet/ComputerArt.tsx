import React from 'react';
import { BOX, faded, partsOf, type ArtState, type Ink, type Kind, type Part } from './fleetArt.js';

const ink = (v?: Ink) => v ? `var(--${v})` : 'none';

/** One computer's parts, for use inside a larger picture. */
export function ComputerParts({ kind, state, width = 60 }: { kind: Kind; state: ArtState; width?: number }) {
  return <>{partsOf(kind, state, width).map((p: Part, i) => {
    if (p.t === 'rect') return <rect key={i} x={p.x} y={p.y} width={p.w} height={p.h} rx={p.r} fill={ink(p.fill)} stroke={ink(p.stroke)} strokeWidth={p.stroke ? p.sw : undefined} strokeDasharray={p.dash?.join(' ')} />;
    if (p.t === 'dot') return <circle key={i} cx={p.x} cy={p.y} r={p.r} fill={ink(p.fill)} />;
    if (p.t === 'text') return <text key={i} x={p.x} y={p.y} textAnchor="middle" fontSize={p.size} fontWeight="600" fill={ink(p.fill)}>{p.text}</text>;
    return <path key={i} d={p.d} fill={ink(p.fill)} stroke={ink(p.stroke)} strokeWidth={p.sw} strokeLinecap="round" strokeLinejoin="round" />;
  })}</>;
}

/** A computer drawn as what it is (#5855). Words beside it say the same thing. */
export function ComputerArt({ kind, state, width }: { kind: Kind; state: ArtState; width: number }) {
  return (
    <svg className="block shrink-0" width={width} height={Math.round((width * BOX.h) / BOX.w)} viewBox={`${-BOX.w / 2} ${-BOX.h / 2} ${BOX.w} ${BOX.h}`} fill="none" opacity={faded(state) ? 0.6 : undefined}
      aria-hidden="true" data-computer-art={kind} data-state={state}><ComputerParts kind={kind} state={state} width={width} /></svg>
  );
}
