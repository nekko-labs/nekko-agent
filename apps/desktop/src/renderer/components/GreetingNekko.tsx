import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.js';
import { isWinterPreset, snowballTap, type SeasonalHat } from '../seasonal.js';
import { SeasonalHatArt } from './SeasonalHat.js';

/** A bounded glance keeps both pixel eyes inside the face. */
export function greetingGaze(dx: number, dy: number) {
  const distance = Math.hypot(dx, dy);
  const scale = distance ? Math.min(1, distance / 120) / distance : 0;
  return { x: Math.round(dx * scale * 2 * 10) / 10, y: Math.round(dy * scale * 2 * 10) / 10 };
}

/**
 * Where the caret is drawn. Chromium often reports no rect for a collapsed
 * range at the end of a text node (the usual spot while typing), so measure
 * the character just before the caret and take its right edge instead.
 */
function caretRect(node: Node, offset: number): { left: number; top: number } | null {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const direct = range.getClientRects()[0];
  if (direct) return direct;
  if (node.nodeType === Node.TEXT_NODE && offset > 0) {
    range.setStart(node, offset - 1);
    const before = range.getClientRects();
    const last = before[before.length - 1];
    if (last) return { left: last.right, top: last.top };
  }
  return null;
}

/**
 * Points the peeking cat's eyes at the caret of the composer it hangs over:
 * a bounded, animation-frame-throttled read of `document.getSelection()`
 * scoped to the nearest `.composer-section`. With `restOnComposer`, a missing
 * caret sends the gaze to the composer's centre instead of keeping a stale one.
 */
export function useComposerGaze(ref: React.RefObject<SVGSVGElement | null>, { restOnComposer = false, deps = [] as unknown[] } = {}) {
  const [look, setLook] = useState({ x: 0, y: 1 });
  useEffect(() => {
    const svg = ref.current;
    const composer = svg?.closest('.composer-section');
    if (!svg || !composer) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const selection = document.getSelection();
        const editor = composer.querySelector('[contenteditable], textarea');
        if (!editor) return;
        let target: DOMRect | null = null;
        if (selection?.focusNode && editor.contains(selection.focusNode) && selection.rangeCount) {
          const caret = caretRect(selection.focusNode, selection.focusOffset);
          target = caret ? new DOMRect(caret.left, caret.top, 0, 0) : editor.getBoundingClientRect();
        } else if (restOnComposer) {
          const box = editor.getBoundingClientRect();
          target = new DOMRect(box.left + box.width / 2, box.top + box.height / 2, 0, 0);
        }
        if (!target) return;
        const face = svg.getBoundingClientRect();
        setLook(greetingGaze(target.left - (face.left + face.width / 2), target.top - (face.top + face.height / 2)));
      });
    };
    update();
    document.addEventListener('selectionchange', update);
    composer.addEventListener('input', update);
    composer.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    // The composer grows, shrinks and settles after mount (entrance, resize
    // grip, a plan sheet appearing), which moves the resting target.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    resized?.observe(composer);
    return () => {
      resized?.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', update);
      composer.removeEventListener('input', update);
      composer.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, restOnComposer, ...deps]);
  return look;
}

/**
 * The faces the per-chat Nekko can wear instead of following the caret:
 * `alert` is the low-memory card's alarm pose (ring eyes, open mouth, an amber
 * "!" over his right ear; `ALERT_MASCOT` in main/memoryWatch.ts), `smile` is
 * the laugh's ^ ^ eyes without the open mouth. `blink` and `effort` (eyes
 * squeezed shut) are for the pull-up refresh (agent-console/pagePose.ts).
 */
export type PeekFace = 'alert' | 'smile' | 'blink' | 'effort';
const SHUT_EYES = {
  blink: 'M10 17H14V18H10Z M19 17H23V18H19Z',
  effort: 'M10 14H12V15H10Z M11 15H13V16H11Z M12 16H14V17H12Z M11 17H13V18H11Z M10 18H12V19H10Z M21 14H23V15H21Z M20 15H22V16H20Z M19 16H21V17H19Z M20 17H22V18H20Z M21 18H23V19H21Z',
};

/** A four point pixel sparkle centred near (x, y); the same spots as the reel's (video/instagram-reel/src/reel.tsx). */
const spark = (x: number, y: number) => `M${x} ${y - 1}H${x + 1}V${y}H${x}Z M${x - 1} ${y}H${x}V${y + 1}H${x - 1}Z M${x + 1} ${y}H${x + 2}V${y + 1}H${x + 1}Z M${x} ${y + 1}H${x + 1}V${y + 2}H${x}Z`;
const PEEK_SPARKLES = [spark(-3, 2), spark(34, 9), spark(1, 14), spark(29, -1), spark(17, -5)].join(' ');

/** The pixel head peeking over a composer edge, paws hanging over it. */
export const PeekNekkoArt = React.forwardRef<SVGSVGElement, { className: string; look: { x: number; y: number }; laugh?: boolean; face?: PeekFace; hat?: SeasonalHat; paws?: boolean; /** Art pixels off the edge. */ hop?: number; /** His right paw is elsewhere. */ reaching?: boolean }>(function PeekNekkoArt(
  { className, look, laugh = false, face, hat, paws = true, hop = 0, reaching = false },
  ref,
) {
  const happyEyes = 'M10 17V15H11V14H13V15H14V17H13V16H11V17Z M19 17V15H20V14H22V15H23V17H22V16H20V17Z';
  return (
    <svg ref={ref} className={className} viewBox="0 0 32 30" width="80" height="75" shapeRendering="crispEdges" aria-hidden="true" focusable="false" overflow={hat || laugh || face === 'alert' ? 'visible' : undefined}>
      {/* The videos' happy Nekko: ^ ^ eyes and pixel sparkles twinkling around his head. */}
      {laugh && <path data-part="peek-sparkles" d={PEEK_SPARKLES} fill="var(--accent)" />}
      {/* Only the paws hang over the composer; the chin stays behind its edge.
          The window reaches 16 units higher so the hat and the "!" fit in it,
          startled hop included: the head (and all it wears) can then sink
          below the edge and be cut off there, not paint over the composer. */}
      <svg data-part="peek-face" y="-16" width="33" height="41" viewBox="0 -16 33 41" overflow="hidden">
        <g data-part="peek-head" transform={hop ? `translate(0 ${-hop})` : undefined}>
          <path d="M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z" fill="var(--nekko-face, var(--surface))" stroke="var(--nekko-line, var(--ink))" strokeWidth="2" />
          {face === 'alert' ? <g data-nekko-face="alert">
            <path d="M10 14H14V15H10Z M10 17H14V18H10Z M10 15H11V17H10Z M13 15H14V17H13Z M19 14H23V15H19Z M19 17H23V18H19Z M19 15H20V17H19Z M22 15H23V17H22Z M15 22H17V24H15Z" fill="var(--nekko-eyes, var(--ink))" />
            <path data-part="peek-bang" d="M29 -7H32V-2H29Z M29 -1H32V2H29Z" fill="var(--warning)" />
          </g> : face === 'smile' ? <g data-nekko-face="smile" fill="var(--nekko-eyes, var(--ink))">
            <path d={happyEyes} />
          </g> : face ? <path data-nekko-face={face} d={SHUT_EYES[face]} fill="var(--nekko-eyes, var(--ink))" /> : laugh ? <g data-nekko-laugh fill="var(--nekko-eyes, var(--ink))">
            <path d={happyEyes} />
          </g> : <g data-nekko-look transform={`translate(${look.x} ${look.y})`} fill="var(--nekko-eyes, var(--ink))">
            <path d="M11 15H13V18H11Z M20 15H22V18H20Z" />
          </g>}
          {/* His mouth: drawn only where a theme sets --nekko-mouth (every dark theme). */}
          {face !== 'alert' && <path data-part="peek-mouth" d="M15 20H17V21H15Z" fill="var(--nekko-mouth, transparent)" />}
          {/* Same hat art as NekkoAvatar, on the peek face's identical 32px grid. */}
          {hat && <SeasonalHatArt hat={hat} face="var(--nekko-face, var(--surface))" line="var(--nekko-line, var(--ink))" />}
        </g>
      </svg>
      {/* The outer group carries the show/hide motion; the inner one keeps the
          mirror transform, which a CSS transform would otherwise replace. */}
      <g className="peek-paws-slot" data-shown={paws || undefined} style={reaching ? { clipPath: 'inset(0 50% 0 0)' } : undefined}><g data-part="peek-paws" transform="translate(0 50) scale(1 -1)">
        <path d="M6 24H11V28H6Z M21 24H26V28H21Z" fill="var(--nekko-face, var(--surface))" />
        <path d="M5 23H12V27H11V24H6V27H5Z M20 23H27V27H26V24H21V27H20Z" fill="var(--nekko-line, var(--ink))" />
        <path d="M7.5 24H8V25.5H7.5Z M9 24H9.5V25.5H9Z M22.5 24H23V25.5H22.5Z M24 24H24.5V25.5H24Z" fill="var(--nekko-line, var(--ink))" opacity="0.55" />
      </g></g>
    </svg>
  );
});

/** How long a thrown snowball stays on screen: the arc, then the puff. */
const SNOWBALL_MS = 1_100;

/**
 * Winter's hidden snowball: a pixel ball that arcs up and away from the
 * greeting cat and bursts into a puff of flakes. Decorative only.
 */
export function Snowball() {
  return (
    <span className="winter-snowball" data-winter-egg="snowball" aria-hidden="true">
      <svg viewBox="0 0 8 8" width="12" height="12" shapeRendering="crispEdges"><path d="M2 0H6V1H7V2H8V6H7V7H6V8H2V7H1V6H0V2H1V1H2Z" fill="#f8fafc" stroke="#94a3b8" strokeWidth="0.6" /></svg>
      <span className="winter-snowball-puff">{[0, 1, 2, 3, 4, 5].map((i) => <i key={i} style={{ '--i': i } as React.CSSProperties} />)}</span>
    </span>
  );
}

/**
 * Local tap-to-laugh greeting; gaze follows this composer's caret at rest.
 * Under the Winter theme, three quick taps also make him throw a snowball.
 */
export function GreetingNekko() {
  const ref = useRef<SVGSVGElement>(null);
  const winter = useStore((s) => isWinterPreset(s.settings?.themePreset));
  const [laugh, setLaugh] = useState(0);
  const [snowball, setSnowball] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const snowballTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const taps = useRef<number[]>([]);
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(snowballTimer.current); }, []);
  const laughNow = () => {
    clearTimeout(timer.current);
    setLaugh(n => n + 1);
    timer.current = setTimeout(() => setLaugh(0), 1200);
    if (!winter) return;
    const tap = snowballTap(taps.current, Date.now());
    taps.current = tap.taps;
    if (!tap.throws) return;
    clearTimeout(snowballTimer.current);
    setSnowball(n => n + 1);
    snowballTimer.current = setTimeout(() => setSnowball(0), SNOWBALL_MS);
  };
  const look = useComposerGaze(ref, { deps: [laugh] });
  return (
    <span className="greeting-nekko-slot"><button type="button" className="greeting-nekko-button" onClick={laughNow} aria-label="Make Nekko laugh" aria-pressed={laugh > 0}>
      <PeekNekkoArt key={laugh} ref={ref} className={`greeting-nekko${laugh ? ' is-laughing' : ''}`} look={look} laugh={laugh > 0} />
    </button>{snowball > 0 && <Snowball key={snowball} />}</span>
  );
}
