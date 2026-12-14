/**
 * The looping decorations (a working agent's beam and rocket, the pixel cat,
 * the needs-you glow, the pulsing dots) animate what the compositor cannot run
 * by itself: a gradient's angle, SVG paths, colours, a shadow. Chromium ticks
 * such an animation on the main thread every frame, stepped or not, so while
 * an agent worked the page never went idle: a style pass (often a repaint) on
 * every frame at the display's rate, and every key and click queued behind a
 * decoration's frame. Measured on the speed contract, these alone added a
 * third to the composer's keypress latency while a reply streamed.
 *
 * Their steps are 15 fps or slower, so this clock pauses them and moves them
 * on itself, `DECOR_HZ` times a second: the same frames, drawn at the same
 * moments to within a tick, and an idle main thread in between. While the
 * window is hidden or unfocused (appActivity.ts) the clock stops, and they
 * hold their frame as before.
 */

/** The decorations' keyframe names (styles.css; `pulse` is Tailwind's animate-pulse). */
export const DECOR_ANIMATIONS: ReadonlySet<string> = new Set([
  'composer-beam-spin',
  'rocket-breathe', 'rocket-hover', 'rocket-flame', 'rocket-streak',
  'pixel-hop', 'pixel-open', 'pixel-happy', 'pixel-blink',
  'pixel-quiet-hop', 'pixel-quiet-open', 'pixel-quiet-blink',
  'wall-needs-you-pulse',
  'pulse',
]);

/** Twice the fastest decoration's step rate (the beam's 15 fps). */
export const DECOR_HZ = 30;

/** The slice of a CSS animation the clock drives. */
export interface DecorAnimation {
  readonly animationName?: string;
  readonly playState: string;
  readonly startTime: number | null | CSSNumberish;
  currentTime: number | null | CSSNumberish;
  readonly effect: { readonly target?: Element | null; getTiming?(): EffectTiming; getKeyframes?(): ComputedKeyframe[] } | null;
  pause(): void;
}

interface DecorDocument {
  readonly hidden: boolean;
  readonly documentElement: { hasAttribute(name: string): boolean };
  readonly timeline: { readonly currentTime: number | null | CSSNumberish };
  getAnimations(): DecorAnimation[];
  addEventListener(type: 'animationstart' | 'animationcancel', fn: (e: { animationName: string; target: EventTarget | null }) => void, capture: boolean): void;
  removeEventListener(type: 'animationstart' | 'animationcancel', fn: (e: { animationName: string; target: EventTarget | null }) => void, capture: boolean): void;
}

interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

const isDecor = (a: DecorAnimation): boolean => !!a.animationName && DECOR_ANIMATIONS.has(a.animationName);

// Cache timing once, never read animation styles on a tick. CSS steps apply
// separately to each keyframe interval, not uniformly to the entire iteration.
function stepSampler(name: string | undefined, timing?: EffectTiming, keys?: ComputedKeyframe[]) {
  const duration = timing?.duration;
  const alternate = timing?.direction === 'alternate' && keys?.length === 2;
  if (!timing || typeof duration !== 'number' || duration <= 0 || timing.delay || timing.iterationStart
    || (!alternate && (timing.direction ?? 'normal') !== 'normal') || timing.iterations !== Infinity || timing.easing !== 'linear'
    || !keys || keys.length < 2 || keys[0].computedOffset !== 0 || keys[keys.length - 1].computedOffset !== 1) return;
  const intervals: { from: number; to: number; count: number }[] = [];
  for (let i = 0; i < keys.length - 1; i++) {
    const { computedOffset: from, easing } = keys[i];
    const to = keys[i + 1].computedOffset;
    const count = easing === 'step-end' ? 1 : Number(easing?.match(/^steps\((\d+)(?:,\s*(?:end|jump-end))?\)$/)?.[1]);
    if (!count || to <= from) return;
    intervals.push({ from, to, count });
  }
  // Streak opacity has an intermediate keyframe; its transform runs
  // uninterrupted from 0 to 1. Count both sets of step boundaries.
  const extra = name === 'rocket-streak' ? intervals[0].count : 0;
  const total = extra + intervals.reduce((sum, interval) => sum + interval.count, 0);
  const index = (elapsed: number) => {
    if (elapsed < 0) return NaN;
    const iteration = Math.floor(elapsed / duration);
    const progress = (elapsed % duration) / duration;
    // A single alternate interval traverses the same boundaries in reverse.
    let step = Math.floor(progress * extra);
    for (const { from, to, count } of intervals) {
      if (progress < to) return iteration * total + step + Math.floor((progress - from) * count / (to - from) + 1e-9);
      step += count;
    }
    return NaN;
  };
  if (name === 'composer-beam-spin') return index;
  // Chromium may still paint the outgoing step at a rounded boundary.
  // Never cache that tick: seek again once safely inside the new step.
  return (elapsed: number) => {
    const before = index(elapsed - 0.01);
    return before === index(elapsed + 0.01) ? before : NaN;
  };
}

/** Start the clock; returns a stop function that hands every decoration back to the browser. */
export function startDecorClock(doc: DecorDocument = document as unknown as DecorDocument, timers: Timers = window as unknown as Timers): () => void {
  // Each animation's start time and element, read once: a CSS animation's
  // playState (or effect) brings the page's styles up to date when read, so
  // the tick touches neither.
  const held = new Map<DecorAnimation, { start: number; target: Element | null | undefined; sample: ReturnType<typeof stepSampler>; lastStep: number }>();
  let timer: unknown = null;
  const now = () => Number(doc.timeline.currentTime ?? 0);

  const tick = () => {
    if (doc.hidden || doc.documentElement.hasAttribute('data-app-inactive')) return;
    const t = now();
    for (const [a, state] of held) {
      const { start, target, sample } = state;
      if (!target?.isConnected) { held.delete(a); continue; }
      // A parked pane keeps its frame: nobody sees it, and moving it would restyle it for nothing.
      if (target.closest?.('[data-pane-hidden]')) continue;
      const step = sample?.(t - start) ?? NaN;
      if (step === state.lastStep) continue;
      state.lastStep = step;
      a.currentTime = t - start;
    }
    if (!held.size && timer !== null) { timers.clearInterval(timer); timer = null; }
  };
  const hold = (a: DecorAnimation) => {
    if (held.has(a) || a.playState === 'idle' || !isDecor(a)) return;
    const start = a.startTime == null ? now() - Number(a.currentTime ?? 0) : Number(a.startTime);
    const effect = a.effect;
    const timing = effect?.getTiming?.();
    const keys = effect?.getKeyframes?.();
    // The mascot hop changes duration as its owner starts and stops work.
    const sample = a.animationName === 'pixel-hop'
      ? undefined : stepSampler(a.animationName, timing, keys);
    a.pause();
    held.set(a, { start, target: effect?.target, sample, lastStep: NaN });
    if (timer === null) timer = timers.setInterval(tick, 1000 / DECOR_HZ);
  };
  const onStart = (e: { animationName: string; target: EventTarget | null }) => {
    if (!DECOR_ANIMATIONS.has(e.animationName)) return;
    const el = e.target as Element | null;
    for (const a of (el?.getAnimations?.({ subtree: true }) ?? []) as unknown as DecorAnimation[]) {
      if (a.animationName === e.animationName) hold(a);
    }
  };

  // A decoration the stylesheet takes away (the agent stopped, motion was
  // reduced) is let go at once: moving a cancelled animation would bring it back.
  const onCancel = (e: { animationName: string; target: EventTarget | null }) => {
    if (!DECOR_ANIMATIONS.has(e.animationName)) return;
    for (const [a, { target }] of held) if (a.animationName === e.animationName && target === e.target) held.delete(a);
  };

  for (const a of doc.getAnimations()) hold(a);
  doc.addEventListener('animationstart', onStart, true);
  doc.addEventListener('animationcancel', onCancel, true);
  return () => {
    doc.removeEventListener('animationstart', onStart, true);
    doc.removeEventListener('animationcancel', onCancel, true);
    if (timer !== null) timers.clearInterval(timer);
    timer = null;
    // Back to the browser's own clock, where each one already is.
    for (const a of held.keys()) (a as unknown as { play?: () => void }).play?.();
    held.clear();
  };
}
