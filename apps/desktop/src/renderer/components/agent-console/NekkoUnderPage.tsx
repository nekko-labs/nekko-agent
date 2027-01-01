import React, { useEffect, useId, useRef } from 'react';
import { REFRESH_CHAT_EVENT } from '../../chatOpeners.js';
import { reducedMotion } from '../../motion.js';
import type { ChatMascotHandle, NekkoAct } from '../ChatMascot.js';
import { LIFT, unit, type PagePose } from './pagePose.js';
import { attachPagePull, PagePull } from './pagePull.js';

/*
 * What is under a chat's page while it is pulled up, drawn between the transcript and the message box: the shade the
 * page throws, the spinner that becomes a tick, and the paw that pulls the page shut (pagePose.ts has the timing).
 * Nekko himself is the one on the message box (ChatMascot.tsx), in front of all this; he is told what to do.
 *
 * y 0 is the ledge the page rests on. His art pixels are 2.5 px; row 25 of his 32 is the message box's edge.
 */

const FACE = 'var(--nekko-face, var(--surface))';
const LINE = 'var(--nekko-line, var(--ink))';
const PIXEL = 2.5;
const CHIN = 25;

/** The page's lower edge at `y`: rounded corners, a dip where he holds it, and the far side `tilt` higher. */
export function edgePath(width: number, y: number, tilt: number, dip: number, hold: number): string {
  const r = Math.min(24, -y * 0.6), far = y - tilt;
  return `M${width} ${far - r}Q${width} ${far} ${width - r} ${far}C${width * 0.55} ${far} ${Math.max(hold + 26, width * 0.4)} ${y} ${hold + 26} ${y}`
    + `C${hold + 13} ${y} ${hold + 12} ${y + dip} ${hold} ${y + dip}S${hold - 13} ${y} ${hold - 26} ${y}H${r}Q0 ${y} 0 ${y - r}`;
}

type Point = readonly [number, number];
/** Where each of the spinner's eight spokes lies along the tick: three down its short stroke, five up the long one. */
const TICK: readonly (readonly [Point, Point])[] = (() => {
  const [from, corner, to]: Point[] = [[-9, 0.5], [-3, 6.5], [9, -6]];
  const along = (a: Point, b: Point, k: number): Point => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  return Array.from({ length: 8 }, (_, i) => (i < 3
    ? [along(from, corner, i / 3), along(from, corner, (i + 1) / 3)] as const
    : [along(corner, to, (i - 3) / 5), along(corner, to, (i - 2) / 5)] as const));
})();

/** The top of what the page rests on, the message box or the first card over it, and its left end. */
export function ledgeOf(frame: Element): { top: number; left: number } | null {
  for (let next = frame.nextElementSibling; next; next = next.nextElementSibling) {
    const column = next.querySelector(':scope > .composer-column');
    const parts = column ? Array.from(column.children) : [next];
    for (const part of parts) {
      if (part.matches('.plan-sheet-dock')) continue; // it floats over the page
      const box = part.getBoundingClientRect();
      if (box.height > 0) return box;
    }
  }
  return null;
}

/**
 * Pull the chat up to refresh it. A child of the transcript's frame, beside the scroller.
 *
 * Nothing in the chat renders during the act: each frame writes the page's transform and these shapes straight to the
 * DOM, and only Nekko renders, when his face, eyes or paws change.
 */
export function NekkoUnderPage({ sessionId, nekko, onRefresh }: {
  sessionId: string;
  /** The Nekko on this chat's message box, when there is one. */
  nekko: React.RefObject<ChatMascotHandle | null>;
  onRefresh: () => Promise<boolean>;
}) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const ground = useRef<SVGPathElement>(null);
  const clip = useRef<SVGPathElement>(null);
  const shade = useRef<SVGLinearGradientElement>(null);
  const casts = useRef<SVGGElement>(null);
  const edge = useRef<SVGPathElement>(null);
  const spinner = useRef<SVGGElement>(null);
  const box = useRef<SVGPathElement>(null);
  const arm = useRef<SVGGElement>(null);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => {
    const root = svg.current;
    const frame = root?.parentElement;
    const scroller = frame?.querySelector<HTMLElement>(':scope > [data-transcript-scroll]');
    if (!root || !frame || !scroller) return;
    const pane = frame.closest<HTMLElement>('[data-chat-surface]');
    let width = 0;
    /** The spinner's middle, and the top left of his art when he is up on the message box. */
    let spot = 0;
    let him: { x: number; y: number } | null = null;
    let told = '';
    const set = (el: Element | null, attrs: Record<string, string | number>) => { for (const [k, v] of Object.entries(attrs)) el?.setAttribute(k, String(v)); };
    const tell = (act: NekkoAct | null) => {
      const now = JSON.stringify(act);
      if (now === told) return;
      told = now;
      nekko.current?.act(act);
    };
    // An approval can send him down behind the box in the middle of it.
    const here = () => !!him && !!nekko.current?.up();

    const draw = (p: PagePose | null, lift: number) => {
      root.style.display = p ? 'block' : 'none';
      // Only while moved: a transform at rest would trap fixed popovers in rows.
      scroller.style.transform = lift > 0 ? `translateY(${-lift}px)` : '';
      // The page goes up behind the title, not over it.
      scroller.style.clipPath = lift > 0 ? `inset(${lift}px 0 0 0)` : '';
      if (pane) {
        if (p) pane.dataset.pagePull = ''; else delete pane.dataset.pagePull;
      }
      const reaching = !!p && p.reach > 0 && p.tuck < 1;
      tell(p && (p.look || p.face !== 'look') ? { face: p.face, look: p.look, hop: p.hop, paws: p.paws, reaching } : null);
      if (!p) return;
      const y = -p.hem, dip = Math.min(p.dip, p.hem);
      // The art's paw is 7 pixels wide from column 30.
      const line = edgePath(width, y, p.tilt, dip, him ? him.x + 33.5 * PIXEL : spot);
      const under = `${line}V0H${width}Z`;
      set(ground.current, { d: under, visibility: p.hem + p.tilt > 0.2 ? 'visible' : 'hidden' });
      set(clip.current, { d: under });
      set(shade.current, { y1: y - 24 });
      set(casts.current, { opacity: unit(p.hem / 40) });
      for (const cast of casts.current?.children ?? []) cast.setAttribute('d', line);
      set(edge.current, { d: line, opacity: unit((p.hem + p.tilt) / 24) });

      // The spinner's eight spokes, which fall into line as the tick.
      const k = p.tick;
      const at = (a: number, b: number) => (a + (b - a) * k).toFixed(2);
      set(spinner.current, { opacity: p.fade, transform: `translate(${spot} ${18 - 50 * p.spin})` });
      if (spinner.current) spinner.current.style.stroke = `color-mix(in srgb, var(--success) ${Math.round(k * 100)}%, var(--ink-soft))`;
      Array.from(spinner.current?.children ?? []).forEach((spoke, i) => {
        const a = (p.turn + i / 8) * 2 * Math.PI, [from, to] = TICK[i];
        set(spoke, { d: `M${at(7 * Math.cos(a), from[0])} ${at(7 * Math.sin(a), from[1])}L${at(14 * Math.cos(a), to[0])} ${at(14 * Math.sin(a), to[1])}`, 'stroke-opacity': at(0.25 + (0.75 * i) / 7, 1) });
      });

      // Out from behind his head, up, and over the page's edge; then down with it.
      set(arm.current, { visibility: reaching && here() ? 'visible' : 'hidden' });
      if (reaching && him) {
        const grip = (y + dip - him.y) / PIXEL - 3;
        const x = 23 + 7 * Math.min(1, p.reach * 1.6), top = 20 + (grip - 20) * p.reach + p.tuck * 12;
        set(arm.current, { transform: `translate(${him.x} ${him.y}) scale(${PIXEL}) translate(${x} ${top})` });
      }
    };

    const atEnd = () => scroller.clientHeight > 0 && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
    const pull = new PagePull({
      atEnd,
      gap: () => {
        const page = frame.getBoundingClientRect();
        const ledge = ledgeOf(frame);
        const top = Math.max(page.bottom, ledge?.top ?? page.bottom);
        const seat = nekko.current?.seat();
        width = frame.clientWidth;
        him = seat ? { x: seat.left - page.left, y: seat.top - top } : null;
        spot = him ? him.x + 44 * PIXEL : (ledge?.left ?? page.left) - page.left + 115;
        set(box.current, { d: `M-4000 -4000H4000V${him ? him.y + CHIN * PIXEL : 0}H-4000Z` });
        // Pulled very high, it goes behind the title with the page.
        root.style.clipPath = `inset(${page.top - top}px 0 -20px 0)`;
        root.style.bottom = `${page.bottom - top - 1}px`; // its own 1 px of height is under the ledge
        return top - page.bottom;
      },
      room: () => frame.clientHeight,
      draw,
      refresh: () => refresh.current(),
      pleased: () => nekko.current?.smile(true),
      here,
      still: reducedMotion,
    });
    const detach = attachPagePull(scroller, pull, atEnd);
    const onRefreshChat = (e: Event) => { if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) pull.refresh(); };
    window.addEventListener(REFRESH_CHAT_EVENT, onRefreshChat);
    return () => {
      window.removeEventListener(REFRESH_CHAT_EVENT, onRefreshChat);
      detach();
      pull.stop();
    };
  }, [sessionId, nekko]);

  return (
    <svg ref={svg} className="nekko-under-page" data-nekko-under-page aria-hidden="true" focusable="false" style={{ display: 'none' }}>
      <defs>
        <linearGradient ref={shade} id={`${id}shade`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="-100" y2="0">
          <stop offset="0" stopColor="var(--page-shade)" />
          <stop offset="1" stopColor="var(--page-shade)" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}under`}><path ref={clip} /></clipPath>
        <clipPath id={`${id}box`}><path ref={box} /></clipPath>
      </defs>
      <path ref={ground} fill={`url(#${id}shade)`} />
      <g clipPath={`url(#${id}under)`}>
        <g ref={casts} fill="none" stroke="var(--page-shade)" strokeOpacity="0.16">
          <path strokeWidth="6" /><path strokeWidth="14" /><path strokeWidth="24" />
        </g>
        <g ref={spinner} strokeWidth="3.5" strokeLinecap="round">
          {Array.from({ length: 8 }, (_, i) => <path key={i} />)}
        </g>
      </g>
      <path ref={edge} fill="none" stroke="var(--page-edge)" strokeWidth="1" />
      <g clipPath={`url(#${id}box)`}>
        <g ref={arm} data-part="page-paw" shapeRendering="crispEdges" visibility="hidden">
          <path d="M1 4H6V900H1Z M1 0H6V6H1Z M0 1H7V5H0Z" fill={LINE} />
          <path d="M2 6H5V900H2Z M1 1H6V5H1Z" fill={FACE} />
          <path d="M2.5 1H3V2.5H2.5Z M4 1H4.5V2.5H4Z" fill={LINE} opacity="0.6" />
        </g>
      </g>
    </svg>
  );
}
