import React, { useId } from 'react';

/* Kitt, the calico cat of the flow map. Bobert's Kitt (#4834) brings the full set of poses; the shapes are the same. */
const HEAD = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';
const GINGER = 'M3 4H7V7H9V9H12V11H14V13H12V14H9V15H7V14H3Z';
const BLACK = 'M20 8H25V6H29V13H27V14H24V12H22V11H20Z';
const CHEEK = 'M22 19H26V22H24V23H21V21H22Z';
const SPOT = 'M7 18H9V20H7Z';
const OPEN = 'M11 15H13V18H11Z M20 15H22V18H20Z';
const HAPPY = 'M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z';

export type KittPose = 'idle' | 'think' | 'happy';

export function KittHead({ size, pose = 'idle' }: { size: number; pose?: KittPose }) {
  const id = `kitt${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <svg className="kitt" viewBox="0 0 32 32" width={size} height={size} shapeRendering="crispEdges" aria-hidden="true" data-kitt={pose}>
      <defs><clipPath id={id}><path d={HEAD} /></clipPath></defs>
      <path d={HEAD} className="kitt-base" />
      <g clipPath={`url(#${id})`}><path d={GINGER} className="kitt-ginger" /><path d={BLACK} className="kitt-black" /><path d={CHEEK} className="kitt-ginger" /><path d={SPOT} className="kitt-black" /></g>
      <path d={HEAD} className="kitt-line" />
      <path className="kitt-eyes" d={pose === 'happy' ? HAPPY : OPEN} />
      <path d="M15 20H17V21H15Z" className="kitt-mouth" />
      {pose === 'think' && <g className="kitt-dots"><rect x="29" y="3" width="2" height="2" /><rect x="32" y="3" width="2" height="2" /><rect x="35" y="3" width="2" height="2" /></g>}
    </svg>
  );
}
