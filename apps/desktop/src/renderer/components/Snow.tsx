import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

/*
 * Winter's settled snow: the bank along the bottom of the window and the ledge
 * on top of a chat's message box. Both are still drawings; their colours are
 * the --snow-* tokens in styles.css.
 */

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

type Point = [x: number, height: number];

/** A snow surface `width` long: soft round humps about `step` apart and up to `amp` high, over `base`. */
export function dunes(width: number, seed: number, base: number, amp: number, step: number): Point[] {
  const random = seeded(seed);
  const humps: Array<[centre: number, radius: number, height: number]> = [];
  for (let x = -step; x < width + step; x += step * (0.55 + random() * 0.8)) {
    humps.push([x, step * (0.35 + random() * 0.4), amp * (0.35 + random() * 0.65)]);
  }
  const points: Point[] = [];
  for (let i = 0; i <= Math.ceil(width / 6); i++) {
    const x = Math.min(i * 6, width);
    points.push([x, humps.reduce((sum, [c, r, a]) => sum + a * Math.exp(-((x - c) ** 2) / (2 * r * r)), base)]);
  }
  return points;
}

const line = (points: Point[], y: (height: number) => number) => points.map(([x, h]) => `${x.toFixed(1)} ${y(h).toFixed(1)}`).join('L');

/** Wide enough for any window: a narrower one shows its left part. */
const BANK_WIDTH = 5120;
const BANK_HEIGHT = 48;
const BACK = dunes(BANK_WIDTH, 911, 7, 15, 210);
const FRONT = dunes(BANK_WIDTH, 37, 3, 9.5, 130);
const bankPath = (points: Point[]) => `M${line(points, (h) => BANK_HEIGHT - h)}V${BANK_HEIGHT}H0Z`;
const BACK_PATH = bankPath(BACK);
const FRONT_PATH = bankPath(FRONT);
/** Tiny round glints inside the front dunes, as one path of dots. */
const GLINTS = (() => {
  const random = seeded(4242);
  return Array.from({ length: Math.round(BANK_WIDTH / 14) }, () => {
    const [x, h] = FRONT[Math.floor(random() * FRONT.length)];
    return `M${x} ${(BANK_HEIGHT - random() * h * 0.9).toFixed(1)}h0`;
  }).join('');
})();

/** Low dunes for the bottom edge of the window. */
export function SnowBank() {
  const id = useId();
  return (
    <svg width={BANK_WIDTH} height={BANK_HEIGHT}>
      <defs>
        <linearGradient id={`${id}far`} gradientUnits="userSpaceOnUse" x1="0" y1="22" x2="0" y2="48"><stop stopColor="var(--snow-far)" /><stop offset="1" stopColor="var(--snow-far-foot)" /></linearGradient>
        <linearGradient id={`${id}near`} gradientUnits="userSpaceOnUse" x1="0" y1="32" x2="0" y2="48"><stop stopColor="var(--snow)" /><stop offset="1" stopColor="var(--snow-foot)" /></linearGradient>
      </defs>
      <path d={BACK_PATH} fill={`url(#${id}far)`} opacity="var(--snow-far-opacity)" />
      <path d={FRONT_PATH} fill={`url(#${id}near)`} />
      <path d={GLINTS} stroke="#fff" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}

const LEDGE_HEIGHT = 30;
/** The box's top edge, in the ledge's own height (styles.css `.snow-ledge` hangs it there). */
const LEDGE_EDGE = 20;
/** The snow starts this far in from the box's rounded corners, and thins out to nothing over LEDGE_TAPER. */
const LEDGE_INSET = 9;
const LEDGE_TAPER = 26;

export function ledgePath(width: number): string {
  const length = width - LEDGE_INSET * 2;
  if (length < LEDGE_TAPER * 2) return '';
  const settle = (points: Point[]) => points.map(([x, h]): Point => [x + LEDGE_INSET, h * Math.sin(Math.min(1, x / LEDGE_TAPER, (length - x) / LEDGE_TAPER) * Math.PI / 2)]);
  const top = settle(dunes(length, 53, 1.5, 6.5, 64));
  const lip = settle(dunes(length, 71, 0.5, 4.2, 44)).reverse();
  return `M${line(top, (h) => LEDGE_EDGE - h)}L${line(lip, (h) => LEDGE_EDGE + h)}Z`;
}

/** Snow settled along the top edge of the message box it is placed in. Decorative: takes no input. */
export function SnowLedge() {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const d = useMemo(() => ledgePath(width), [width]);
  return (
    <div ref={ref} className="snow-ledge absolute" data-winter-egg="ledge" aria-hidden="true">
      {d && <svg width={width} height={LEDGE_HEIGHT}>
        <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="11" x2="0" y2="26"><stop stopColor="var(--snow)" /><stop offset="0.6" stopColor="var(--snow-mid)" /><stop offset="1" stopColor="var(--snow-lip)" /></linearGradient></defs>
        <path d={d} fill={`url(#${id})`} />
      </svg>}
    </div>
  );
}
