import React, { useEffect, useId, useRef } from 'react';
import { REFRESH_CHAT_EVENT } from '../../chatOpeners.js';
import { reducedMotion } from '../../motion.js';
import type { SeasonalHat } from '../../seasonal.js';
import { SeasonalHatArt } from '../SeasonalHat.js';
import { LIFT, unit, type PagePose } from './pagePose.js';
import { attachPagePull, PagePull } from './pagePull.js';

/*
 * What is under a chat's page while it is pulled up, drawn between the transcript and the message box: the shade the
 * page throws, Nekko, his spinner and "!", and his paws on the page's edge (pagePose.ts has the timing).
 *
 * y 0 is the ledge he stands on. His art pixels are 2 px; row 25 of his 32 is the ledge.
 */

const HEAD = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';
const EYES = {
  look: 'M11 15H13V18H11Z M20 15H22V18H20Z',
  blink: 'M10 17H14V18H10Z M19 17H23V18H19Z',
  alert: 'M10 14H14V15H10Z M10 17H14V18H10Z M10 15H11V17H10Z M13 15H14V17H13Z M19 14H23V15H19Z M19 17H23V18H19Z M19 15H20V17H19Z M22 15H23V17H22Z M15 22H17V24H15Z',
};
const FACE = 'var(--nekko-face, var(--surface))';
const LINE = 'var(--nekko-line, var(--ink))';

const art = (cx: number, dy = 0) => `translate(${cx - 32} ${-50 + dy * 2}) scale(2)`;

/** The page's lower edge at `y`: rounded corners, and a dip at each paw. */
export function edgePath(width: number, y: number, dip: number, paws: readonly number[]): string {
  const r = Math.min(24, -y * 0.6);
  const dips = [...paws].sort((a, b) => b - a).map((x) => `H${x + 26}C${x + 13} ${y} ${x + 12} ${y + dip} ${x} ${y + dip}S${x - 13} ${y} ${x - 26} ${y}`).join('');
  return `M${width} ${y - r}Q${width} ${y} ${width - r} ${y}${dips}H${r}Q0 ${y} 0 ${y - r}`;
}

/** An arm up from behind the ledge, its paw hooked over the page's edge at `y`. */
function Arm({ ref }: { ref: React.Ref<SVGGElement> }) {
  return (
    <g ref={ref}>
      <path d="M1 4H6V60H1Z M1 0H6V6H1Z M0 1H7V5H0Z" fill={LINE} />
      <path d="M2 6H5V60H2Z M1 1H6V5H1Z" fill={FACE} />
      <path d="M2.5 1H3V2.5H2.5Z M4 1H4.5V2.5H4Z" fill={LINE} opacity="0.6" />
    </g>
  );
}

function RestingPaw({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <path d="M0 22H7V26H6V27H1V26H0Z" fill={LINE} />
      <path d="M1 22H6V26H1Z" fill={FACE} />
      <path d="M2.5 24.5H3V26H2.5Z M4 24.5H4.5V26H4Z" fill={LINE} opacity="0.6" />
    </g>
  );
}

/** The top of what he stands on: the message box, or the first card over it. */
export function ledgeTop(frame: Element): number | null {
  for (let next = frame.nextElementSibling; next; next = next.nextElementSibling) {
    const column = next.querySelector(':scope > .composer-column');
    const parts = column ? Array.from(column.children) : [next];
    for (const part of parts) {
      if (part.matches('.plan-sheet-dock')) continue; // it floats over the page
      const box = part.getBoundingClientRect();
      if (box.height > 0) return box.top;
    }
  }
  return null;
}

/**
 * Pull the chat up to refresh it. A child of the transcript's frame, beside the scroller.
 *
 * Nothing here renders during the act: each frame writes the page's transform and these shapes straight to the DOM.
 */
export function NekkoUnderPage({ sessionId, cat, hat, onRefresh, onUnder }: {
  sessionId: string;
  /** Nekko is shown in chats (`settings.mascotEnabled`); without him the page and the spinner do it alone. */
  cat: boolean;
  hat?: SeasonalHat;
  onRefresh: () => Promise<boolean>;
  onUnder: (under: boolean, pleased: boolean) => void;
}) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const ground = useRef<SVGPathElement>(null);
  const clip = useRef<SVGPathElement>(null);
  const shade = useRef<SVGLinearGradientElement>(null);
  const casts = useRef<SVGGElement>(null);
  const edge = useRef<SVGPathElement>(null);
  const him = useRef<SVGGElement>(null);
  const body = useRef<SVGGElement>(null);
  const eyes = useRef<SVGPathElement>(null);
  const bang = useRef<SVGPathElement>(null);
  const spinner = useRef<SVGGElement>(null);
  const arms = useRef<SVGGElement>(null);
  const left = useRef<SVGGElement>(null);
  const right = useRef<SVGGElement>(null);
  const paws = useRef<SVGGElement>(null);
  const live = useRef({ onRefresh, onUnder });
  live.current = { onRefresh, onUnder };

  useEffect(() => {
    const root = svg.current;
    const frame = root?.parentElement;
    const scroller = frame?.querySelector<HTMLElement>(':scope > [data-transcript-scroll]');
    if (!root || !frame || !scroller) return;
    const pane = frame.closest<HTMLElement>('[data-chat-surface]');
    let width = 0;
    const set = (el: Element | null, attrs: Record<string, string | number>) => { for (const [k, v] of Object.entries(attrs)) el?.setAttribute(k, String(v)); };

    const draw = (p: PagePose | null, lift: number) => {
      root.style.display = p ? 'block' : 'none';
      // Only while moved: a transform at rest would trap fixed popovers in rows.
      scroller.style.transform = lift > 0 ? `translateY(${-lift}px)` : '';
      // The page goes up behind the title, not over it.
      scroller.style.clipPath = lift > 0 ? `inset(${lift}px 0 0 0)` : '';
      if (pane) {
        if (p) pane.dataset.pagePull = ''; else delete pane.dataset.pagePull;
      }
      if (!p) return;
      const cx = Math.round(width / 2), y = -p.hem;
      const open = p.hem > 0.2;
      const line = edgePath(width, y, Math.min(p.dip, p.hem), [cx - 42, cx + 42]);
      const under = `${line}V0H${width}Z`;
      set(ground.current, { d: under });
      set(clip.current, { d: under });
      set(shade.current, { y1: y - 24 });
      casts.current?.setAttribute('opacity', String(unit(p.hem / 40)));
      for (const cast of casts.current?.children ?? []) cast.setAttribute('d', line);
      set(edge.current, { d: line, opacity: unit(p.hem / 24) });

      // He steps in whole pixels; the page glides.
      const sink = Math.round((1 - p.rise) * 22) - p.hop;
      set(him.current, { opacity: open ? p.fade : 0 });
      set(body.current, { transform: art(cx, sink), visibility: p.rise > 0.01 ? 'visible' : 'hidden' });
      set(eyes.current, { d: EYES[p.face], transform: p.face === 'look' ? `translate(${p.look[0]} ${p.look[1]})` : '' });
      const k = Math.max(0.4, p.bang);
      set(bang.current, { visibility: p.bang > 0 ? 'inherit' : 'hidden', transform: `translate(0 ${2 - 2 * k}) scale(1 ${k})` });

      // The spinner's eight spokes, which swing upright and become the "!".
      const f = p.fold;
      const size = (0.6 + 0.4 * p.spin) * (1 - f) + 0.6 * f;
      const beside = cat ? 48 - 19 * f : 0;
      set(spinner.current, { opacity: p.spin * (1 - f * f), transform: `translate(${cx + beside} ${-32 - 22 * f * (cat ? 1 : 0)}) scale(${size})` });
      Array.from(spinner.current?.children ?? []).forEach((spoke, i) => {
        const turning = p.turn * 360 + i * 45;
        spoke.setAttribute('transform', `rotate(${turning + (-90 + (i - 3.5) * 4 - turning) * f})`);
      });

      // Out to the sides, up, and over the page's edge; then down with it.
      const reaching = p.reach > 0;
      set(arms.current, { visibility: cat && reaching && p.tuck < 1 ? 'visible' : 'hidden', transform: art(cx) });
      if (reaching) {
        const grip = 25 - (p.hem - Math.min(p.dip, p.hem)) / 2 - 3;
        const x = 5 - 13.5 * Math.min(1, p.reach * 1.6), top = 20 + (grip - 20) * p.reach + p.tuck * 12;
        set(left.current, { transform: `translate(${x} ${top})` });
        set(right.current, { transform: `translate(${25 - x} ${top})` });
      }
      set(paws.current, { visibility: cat && !reaching && p.rise > 0.7 ? 'visible' : 'hidden', opacity: p.fade, transform: art(cx, Math.max(0, Math.round((1 - p.rise) * 6) - 1)) });
    };

    const atEnd = () => scroller.clientHeight > 0 && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
    const pull = new PagePull({
      atEnd,
      gap: () => {
        const box = frame.getBoundingClientRect();
        const gap = Math.max(0, (ledgeTop(frame) ?? box.bottom) - box.bottom);
        width = frame.clientWidth;
        root.style.bottom = `${-gap - 1}px`; // its own 1 px of height is under the ledge
        return gap;
      },
      draw,
      refresh: () => live.current.onRefresh(),
      under: (under, pleased) => live.current.onUnder(under, pleased),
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
  }, [sessionId, cat]);

  return (
    <svg ref={svg} className="nekko-under-page" data-nekko-under-page aria-hidden="true" focusable="false" style={{ display: 'none' }}>
      <defs>
        <linearGradient ref={shade} id={`${id}shade`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="-100" y2="0">
          <stop offset="0" stopColor="var(--page-shade)" />
          <stop offset="1" stopColor="var(--page-shade)" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}under`}><path ref={clip} /></clipPath>
        <clipPath id={`${id}above`}><path d="M-4000 -4000H4000V0H-4000Z" /></clipPath>
      </defs>
      <path ref={ground} fill={`url(#${id}shade)`} />
      <g clipPath={`url(#${id}under)`}>
        <g ref={casts} fill="none" stroke="var(--page-shade)" strokeOpacity="0.16">
          <path strokeWidth="6" /><path strokeWidth="14" /><path strokeWidth="24" />
        </g>
        <g ref={him}>
          {cat && <g ref={body} shapeRendering="crispEdges">
            <path d={HEAD} fill={FACE} stroke={LINE} strokeWidth="2" />
            <path ref={eyes} fill="var(--nekko-eyes, var(--ink))" />
            <path d="M15 20H17V21H15Z" fill="var(--nekko-mouth, transparent)" />
            {hat && <SeasonalHatArt hat={hat} />}
            <path ref={bang} d="M29 -7H32V-2H29Z M29 -1H32V2H29Z" fill="var(--warning)" />
          </g>}
          <g ref={spinner} stroke="var(--ink-soft)" strokeWidth="3.5" strokeLinecap="round">
            {Array.from({ length: 8 }, (_, i) => <path key={i} d="M7 0H14" strokeOpacity={0.25 + (0.75 * i) / 7} />)}
          </g>
        </g>
      </g>
      <path ref={edge} fill="none" stroke="var(--page-edge)" strokeWidth="1" />
      {cat && <g clipPath={`url(#${id}above)`}><g ref={arms} shapeRendering="crispEdges"><Arm ref={left} /><Arm ref={right} /></g></g>}
      {cat && <g ref={paws} shapeRendering="crispEdges"><RestingPaw x={5} /><RestingPaw x={20} /></g>}
    </svg>
  );
}
