/**
 * The Configurations panel opens out of its button and closes back into it, as
 * a Mac window goes into the Dock: the edge by the button narrows first and the
 * rest follows. Only `transform`, `clip-path` and `opacity` move. With reduced
 * motion it only fades.
 */
const STEPS = 18;
const SLICES = 10;
const ease = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x * x * (3 - 2 * x));

export const OPEN_MS = 240;
export const CLOSE_MS = 190;

type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

/** Keyframes from open (first) to folded into `button` (last), and the point they fold to. */
export function foldFrames(panel: Box, button: Box): { frames: Keyframe[]; origin: string } {
  const { width: w, height: h } = panel;
  const left = button.left - panel.left;
  const right = left + button.width;
  const above = button.top >= panel.top + h / 2;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const narrow = ease(t / 0.55);
    const shrink = ease((t - 0.12) / 0.88);
    // Open, the clip reaches past the panel so its shadow shows.
    const pad = 60 * (1 - ease(t / 0.12));
    const a: string[] = [];
    const b: string[] = [];
    for (let j = 0; j <= SLICES; j++) {
      const y = j / SLICES;
      const near = above ? y : 1 - y;
      const n = narrow * ease(near * 0.9 + narrow * 0.35 - 0.12);
      const yy = j === 0 ? -pad : j === SLICES ? h + pad : y * h;
      a.push(`${(left * n - pad).toFixed(1)}px ${yy.toFixed(1)}px`);
      b.unshift(`${(w + (right - w) * n + pad).toFixed(1)}px ${yy.toFixed(1)}px`);
    }
    frames.push({ clipPath: `polygon(${[...a, ...b].join(',')})`, transform: `scale(${(1 - 0.55 * shrink).toFixed(4)}, ${(1 - 0.96 * shrink).toFixed(4)})`, opacity: t < 0.8 ? 1 : 1 - ((t - 0.8) / 0.2) * 0.9 });
  }
  return { frames, origin: `${left + button.width / 2}px ${button.top + button.height / 2 - panel.top}px` };
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const running = new WeakMap<HTMLElement, Animation>();

/** Fold `panel` out of `button` ('open') or into it ('close'). `done` runs at the end, or at once where nothing can move. */
export function fold(panel: HTMLElement | null, button: HTMLElement | null, way: 'open' | 'close', done?: () => void): void {
  if (!panel || !button || typeof panel.animate !== 'function') { done?.(); return; }
  running.get(panel)?.cancel();
  let move: Animation;
  if (still()) move = panel.animate(way === 'open' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out', fill: 'both' });
  else {
    const { frames, origin } = foldFrames(panel.getBoundingClientRect(), button.getBoundingClientRect());
    panel.style.transformOrigin = origin;
    move = panel.animate(way === 'open' ? frames.reverse() : frames, { duration: way === 'open' ? OPEN_MS : CLOSE_MS, easing: 'linear', fill: 'both' });
  }
  running.set(panel, move);
  move.onfinish = () => { running.delete(panel); if (way === 'open') move.cancel(); done?.(); };
}
