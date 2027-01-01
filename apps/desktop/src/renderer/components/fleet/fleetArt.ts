import type { ComputerStatus } from '@nekko-agent/shared';
import type { Form } from '../../views/fleetRouting.js';

/**
 * Fleet's computers as data (#5855): one source for the page, which draws them
 * as SVG, and the map, which stamps them on a canvas. The box is 66 by 52,
 * centred on 0,0. A small size has its own, simpler parts, so a computer still
 * reads as a laptop, desktop, server or VM at 24 pixels.
 */
export type Kind = 'laptop' | 'pc' | 'server' | 'vm';
export type ArtState = 'free' | 'working' | 'busy' | 'off' | 'paused';
/** Design tokens, plus `tint`: a lit screen (`--fleet-tint`, fleet.css). */
export type Ink = 'surface-2' | 'paper' | 'ink-faint' | 'ink-soft' | 'accent' | 'success' | 'warning' | 'fleet-tint';
export type Part =
  | { t: 'rect'; x: number; y: number; w: number; h: number; r: number; fill?: Ink; stroke?: Ink; sw?: number; dash?: [number, number] }
  | { t: 'dot'; x: number; y: number; r: number; fill: Ink }
  | { t: 'path'; d: string; fill?: Ink; stroke: Ink; sw: number }
  | { t: 'text'; x: number; y: number; size: number; text: string; fill: Ink };

export const BOX = { w: 66, h: 52 };
/** Below this width the simpler parts are drawn. */
export const SMALL = 34;
const EDGE: Ink = 'ink-faint';

const box = (x: number, y: number, w: number, h: number, r: number, fill?: Ink, stroke?: Ink, sw = 1.2, dash?: [number, number]): Part => ({ t: 'rect', x, y, w, h, r, fill, stroke, sw, dash });
const dot = (x: number, y: number, r: number, fill: Ink): Part => ({ t: 'dot', x, y, r, fill });
const line = (d: string, stroke: Ink = EDGE, sw = 2): Part => ({ t: 'path', d, stroke, sw });
const lamp = (s: ArtState): Ink => s === 'off' || s === 'paused' ? EDGE : s === 'working' ? 'accent' : s === 'busy' ? 'warning' : 'success';
const screen = (s: ArtState): Ink => s === 'working' ? 'fleet-tint' : 'paper';
const words = (s: ArtState): Ink => s === 'working' ? 'accent' : EDGE;

const LARGE: Record<Kind, (s: ArtState) => Part[]> = {
  laptop: (s) => s === 'off'
    ? [box(-28, 9, 56, 5, 2.5, 'surface-2', EDGE), box(-30, 15, 60, 5, 2.5, 'surface-2', EDGE)]
    : [box(-24, -20, 48, 33, 4, 'surface-2', EDGE), box(-20, -16, 40, 25, 2, screen(s)), line('M-15 -9H4M-15 -3H-3', words(s)), { t: 'path', d: 'M-30 15H30L27 20H-27Z', fill: 'surface-2', stroke: EDGE, sw: 1.2 }, dot(24, 17.5, 1.6, lamp(s))],
  pc: (s) => [
    box(-30, -20, 38, 27, 3, 'surface-2', EDGE), box(-27, -17, 32, 21, 1.5, screen(s)), ...(s === 'off' ? [] : [line('M-22 -11H-5M-22 -5H-11', words(s))]),
    line('M-11 7V14M-19 15H-3', EDGE, 2.4), box(13, -20, 17, 36, 3, 'surface-2', EDGE), line('M18 -14H25M18 -9H25', EDGE, 1.8), dot(21.5, 9, 2.4, lamp(s)),
  ],
  server: (s) => [box(-21, -23, 42, 46, 5, 'surface-2', EDGE), ...[-18, -5, 8].flatMap((y) => [box(-16, y, 32, 10, 2.5, screen(s)), dot(-11, y + 5, 2, lamp(s)), line(`M-5 ${y + 5}H11`, words(s), 1.8)])],
  vm: (s) => [
    box(-28, -22, 56, 44, 7, undefined, EDGE, 1.6, [4, 4]), box(-20, -14, 40, 28, 4, screen(s), EDGE),
    { t: 'text', x: 0, y: 4.5, size: 13, text: 'VM', fill: s === 'working' ? 'accent' : s === 'off' ? EDGE : 'ink-soft' }, dot(14, -9, 1.8, lamp(s)),
  ],
};

const lit = (x: number, y: number, w: number, h: number, s: ArtState): Part => s === 'working' ? box(x, y, w, h, 2, 'accent') : dot(x + w / 2, y + h / 2, 4.5, lamp(s));
const TINY: Record<Kind, (s: ArtState) => Part[]> = {
  laptop: (s) => s === 'off' ? [box(-28, 10, 56, 8, 3, EDGE)] : [box(-22, -18, 44, 30, 5, 'paper', EDGE, 3.6), box(-30, 15, 60, 6, 3, EDGE), lit(-14, -10, 28, 14, s)],
  pc: (s) => [box(-29, -19, 38, 26, 4, 'paper', EDGE, 3.6), line('M-10 9V17M-19 17H-1', EDGE, 3.6), box(17, -19, 13, 37, 3, 'surface-2', EDGE, 3.6), ...(s === 'off' ? [] : [lit(-21, -11, 22, 10, s)])],
  server: (s) => [-20, -5, 10].flatMap((y) => [box(-24, y, 48, 11, 3.5, 'paper', EDGE, 3.2), s === 'working' ? box(-17, y + 3.5, 34, 4, 2, 'accent') : dot(-15, y + 5.5, 2.8, lamp(s))]),
  vm: (s) => [box(-28, -21, 56, 42, 7, undefined, EDGE, 3.4, [8, 6]), box(-16, -11, 32, 22, 4, 'paper', EDGE, 3), lit(-9, -4.5, 18, 9, s)],
};

export const partsOf = (kind: Kind, state: ArtState, width: number): Part[] => (width < SMALL ? TINY : LARGE)[kind](state);
/** Asleep, off and paused computers recede. */
export const faded = (s: ArtState) => s === 'off' || s === 'paused';

const BY_ICON: Partial<Record<string, Kind>> = { laptop: 'laptop', desktop: 'pc', tower: 'pc', mini: 'pc', gpu: 'pc', server: 'server', rack: 'server', cloud: 'server' };
/** What to draw a computer as: a VM is a VM; otherwise the icon its owner chose, then what it says it is. */
export function kindOf(form: Form | undefined, icon: ComputerStatus['icon']): Kind {
  if (form === 'vm') return 'vm';
  return (icon && BY_ICON[icon]) || (form === 'laptop' || form === 'server' ? form : 'pc');
}
