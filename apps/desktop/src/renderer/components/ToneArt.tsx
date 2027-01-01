import type { ReactNode } from 'react';
import type { ExperienceTone } from '../experienceTone.js';
import { PixelHead } from './Mascot.js';

/*
 * Nekko in each tone, for Customize > Tone (nekko-brain
 * nekko-designs/customize-experience-design.html). Pixel art on a 72x46 grid;
 * the moving parts play once, when a tone is pointed at or picked
 * (customizeExperience.css).
 */

const FACE = { fill: '#16161c', stroke: '#f3e8ee', strokeWidth: 2 };

const Nekko = ({ x, y, arm, children }: { x: number; y: number; arm?: string; children?: ReactNode }) => (
  <g transform={`translate(${x} ${y})`}>
    {arm && <g className={arm}><path d="M23 28H31V17H36V33H23Z" {...FACE} /><path d="M33 19H34V22H33Z" fill="#854f6c" /></g>}
    <path d="M9 25H23V29H25V33H7V29H9Z" {...FACE} />
    <g className="tone-nod"><g className="pixel-stationary"><PixelHead /></g>{children}</g>
  </g>
);

/** A step of the drawing, arriving after the ones before it. */
const Step = ({ n = 0, d, fill = 'var(--surface-2)', stroke }: { n?: number; d: string; fill?: string; stroke?: string }) => (
  <path className="tone-step" style={{ animationDelay: `${n * 180}ms` }} d={d} fill={stroke ? 'none' : fill} stroke={stroke} />
);
const INK = 'var(--ink-soft)';
const ACCENT = 'var(--accent)';
const heart = (x: number, y: number) => `M${x + 1} ${y}h2v1h1v-1h2v1h1v2h-1v1h-1v1h-1v1h-1v-1h-1v-1h-1v-1h-1v-2h1z`;

const ART: Record<ExperienceTone, ReactNode> = {
  Default: <>
    <Nekko x={6} y={12} />
    <Step d="M42 8H65V9H66V10H67V20H66V21H65V22H46L43 25V22H42V21H41V20H40V10H41V9H42Z" />
    <Step n={1} d="M45 12H62V14H45Z" fill={INK} /><Step n={2} d="M45 16H56V18H45Z" fill={INK} />
  </>,
  Friendly: <>
    <g className="pixel-happy"><Nekko x={14} y={12} arm="tone-wave" /></g>
    <Step n={1} d={heart(53, 14)} fill={ACCENT} /><Step n={2} d={heart(60, 5)} fill={ACCENT} /><Step n={3} d={heart(7, 8)} fill={ACCENT} />
  </>,
  Professional: <>
    <Nekko x={6} y={12}><path d="M9 13H15V20H9ZM17 13H24V20H17ZM15 15H17" fill="none" stroke={ACCENT} /></Nekko>
    <path d="M20 39H24V41H25V45H24V46H20V45H19V41H20Z" fill={ACCENT} />
    <Step d="M44 8H62V13H67V42H44Z" />
    <Step n={1} d="M48 14H57V16H48Z" fill={ACCENT} />
    <Step n={2} d="M48 20H63V22H48ZM48 24H63V26H48ZM48 28H63V30H48ZM48 32H57V34H48Z" fill={INK} />
    <Step n={3} d="M48 37H50V38H52V37H54V36H57V37H59V38H56V37H54V38H52V39H48Z" fill={ACCENT} />
  </>,
  Concise: <>
    <Nekko x={8} y={12} />
    <Step d="M44 10H62V11H63V12H64V27H63V28H62V29H48L45 32V29H44V28H43V27H42V12H43V11H44Z" />
    <Step n={1} d="M47 18H49V20H51V22H53V20H55V18H57V16H59V14H61V17H59V19H57V21H55V23H53V25H51V23H49V21H47Z" fill={ACCENT} />
  </>,
  Explanatory: <>
    <Nekko x={0} y={13} arm="tone-arm" />
    <path d="M41 3H71V30H41Z" fill="var(--surface-2)" />
    <Step n={1} d="M44 7H51V13H44Z" fill={ACCENT} />
    <Step n={2} d="M60 7H67V13H60Z" fill={INK} /><Step n={2} d="M52 9.5H59M63.5 14V19" stroke="var(--ink-faint)" />
    <Step n={3} d="M60 20H67V26H60Z" fill={INK} /><Step n={3} d="M44 17H55V19H44ZM44 21H52V23H44Z" fill="var(--ink-faint)" />
    <path className="tone-nod" d="M35 28H37V26H39V24H41V22H43V20H45V18H47V20H45V22H43V24H41V26H39V28H37V30H35Z" fill={ACCENT} />
  </>,
};

export const ToneArt = ({ tone }: { tone: ExperienceTone }) => (
  <svg className="tone-art" viewBox="0 0 72 46" shapeRendering="crispEdges" aria-hidden="true" focusable="false">{ART[tone]}</svg>
);
