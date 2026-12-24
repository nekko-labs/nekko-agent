import { finished, finishTime, gaveUp, give, LIFT, liftFor, loading, pulling, TIME, unit, WHEEL_REST_MS, WheelPull, type PagePose } from './pagePose.js';

/** What the pull needs from the page. The component draws; tests stand in for it. */
export interface PageParts {
  /** The chat shows its end, so there is a page edge to lift. */
  atEnd: () => boolean;
  /** From the page's end down to what it rests on: the message box, or the first card over it. Read as a pull starts. */
  gap: () => number;
  /** Draws a frame, with the page `lift` px up; null puts everything back. */
  draw: (pose: PagePose | null, lift: number) => void;
  /** Reads the chat again and says whether that worked. */
  refresh: () => Promise<boolean>;
  /** The page is shut again on a chat that was refreshed. */
  pleased: () => void;
  /** Nekko is up on the message box to pull the page shut; without him it shuts itself. */
  here: () => boolean;
  still: () => boolean;
}

type Phase =
  | { at: 'idle' }
  /** `target` is where the pull has the page; the page glides there, since a wheel moves in jumps. */
  | { at: 'pulling'; target: number }
  | { at: 'loading'; from: number; up: number; since: number }
  | { at: 'finishing'; turn: number; alone: boolean }
  | { at: 'leaving'; from: PagePose };

/** Runs it: one frame clock moves the page, the spinner and Nekko. */
export class PagePull {
  private phase: Phase = { at: 'idle' };
  private started = 0;
  private last = 0;
  private lift = 0;
  /** How far the spinner has popped, and for how long it has been up. */
  private up = 0;
  private since = 0;
  private gap = 0;
  private showing = false;
  private reading = false;
  private result: boolean | null = null;
  private frame = 0;
  private stopped = false;

  constructor(private parts: PageParts, private clocked = true) {}

  get idle() { return this.phase.at === 'idle'; }

  /** The reader has the page `lift` px past its end. */
  pull(lift: number, now = performance.now()) {
    if (this.reading || (this.phase.at !== 'idle' && this.phase.at !== 'pulling')) return;
    if (this.phase.at === 'idle') {
      if (lift <= 0) return;
      this.start(now);
    }
    this.phase = { at: 'pulling', target: lift };
  }

  /** The reader let go. Reads the chat again if they had pulled far enough. */
  release(now = performance.now()): boolean {
    if (this.phase.at !== 'pulling') return false;
    if (this.showing || this.phase.target >= LIFT.arm) {
      this.begin(this.lift, this.up, this.since, now);
      return true;
    }
    this.phase = { at: 'pulling', target: 0 };
    return false;
  }

  /** The reader goes elsewhere in the chat: whatever he was doing ends, and the page is theirs. */
  leave(now = performance.now()) {
    if (this.phase.at === 'pulling') { this.phase.target = 0; this.showing = false; }
    if (this.phase.at !== 'loading' && this.phase.at !== 'finishing') return;
    this.phase = { at: 'leaving', from: this.pose(now) };
    this.started = now;
  }

  /** Refresh without a pull: the same act when the chat's end is showing, else only the read. */
  refresh(now = performance.now()) {
    if (this.reading || this.stopped) return;
    if (this.phase.at !== 'idle' || !this.parts.atEnd()) { this.read(); return; }
    this.start(now);
    this.begin(0, 0, 0, now);
  }

  stop() {
    this.stopped = true;
    this.rest(false);
  }

  private start(now: number) {
    this.gap = this.parts.gap();
    this.last = now;
    this.lift = 0;
    this.up = 0;
    this.since = 0;
    this.showing = false;
    if (this.clocked && !this.frame) this.frame = requestAnimationFrame(this.fire);
  }

  private begin(from: number, up: number, since: number, now: number) {
    this.phase = { at: 'loading', from, up, since };
    this.started = now;
    this.last = now;
    this.read();
  }

  private read() {
    this.reading = true;
    this.result = null;
    this.parts.refresh().catch(() => false).then((ok) => {
      this.reading = false;
      this.result = ok;
    });
  }

  private rest(pleased: boolean) {
    this.phase = { at: 'idle' };
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.lift = 0;
    this.parts.draw(null, 0);
    if (pleased) this.parts.pleased();
  }

  private fire = (now: number) => {
    this.frame = requestAnimationFrame(this.fire);
    this.tick(now);
  };

  /** One frame. Everything it changes belongs to `now`. */
  tick(now: number) {
    if (this.phase.at === 'idle') return;
    const step = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (this.phase.at === 'pulling') {
      const { target } = this.phase;
      this.lift += (target - this.lift) * (1 - Math.exp(-step / (target > this.lift ? 0.035 : 0.06)));
      if (target === 0 && this.lift < 0.4) return this.rest(false);
      if (!this.showing && this.lift >= LIFT.arm) this.showing = true;
      else if (this.showing && this.lift < LIFT.arm - LIFT.slack) this.showing = false;
      this.up = unit(this.up + ((this.showing ? 1 : -1) * step) / TIME.pop);
      this.since = this.up > 0 ? this.since + step : 0;
    }
    const pose = this.pose(now);
    const t = (now - this.started) / 1000;
    if (this.phase.at === 'loading' && this.result !== null && this.phase.since + t >= TIME.minShow) {
      this.phase = this.result ? { at: 'finishing', turn: pose.turn, alone: this.parts.still() || !this.parts.here() } : { at: 'leaving', from: pose };
      this.started = now;
    } else if (this.phase.at === 'finishing' && t >= finishTime(this.phase.alone)) {
      return this.rest(true);
    } else if (this.phase.at === 'leaving' && t >= TIME.failEnd) {
      return this.rest(false);
    }
    this.parts.draw(pose, this.phase.at === 'pulling' ? this.lift : liftFor(pose, this.gap));
  }

  private pose(now: number): PagePose {
    const still = this.parts.still();
    const t = Math.max(0, (now - this.started) / 1000);
    switch (this.phase.at) {
      case 'loading': return loading(t, this.phase.from, this.phase.up, this.phase.since, this.gap, still);
      case 'finishing': return finished(t, this.phase.turn, this.gap, still, this.phase.alone);
      case 'leaving': return gaveUp(t, this.phase.from, still);
      default: return pulling(this.lift, this.up, this.since, this.gap, still);
    }
  }
}

/** Something under the pointer that can still scroll down keeps the wheel: a long code block, a table. */
function innerScroll(target: EventTarget | null, scroller: HTMLElement): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== scroller; el = el.parentElement) {
    if (el.scrollHeight - el.clientHeight > 1 && el.scrollHeight - el.scrollTop - el.clientHeight > 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

/** Feeds the pull from a wheel, a trackpad or a finger on `scroller`. */
export function attachPagePull(scroller: HTMLElement, pull: PagePull, atEnd: () => boolean): () => void {
  const wheel = new WheelPull();
  let rest: ReturnType<typeof setTimeout> | undefined;
  let finger: { id: number; y: number } | null = null;

  const letGo = () => { clearTimeout(rest); pull.release(); wheel.spend(); };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1);
    const step = wheel.push(delta, e.timeStamp, () => atEnd() && !innerScroll(e.target, scroller));
    if (step === 'none') { if (e.deltaY < 0) { clearTimeout(rest); pull.leave(); } return; }
    // The page moves by itself here: no second bounce of the system's own under it.
    e.preventDefault();
    clearTimeout(rest);
    if (step === 'release') { pull.release(); return; }
    pull.pull(give(wheel.travel));
    rest = setTimeout(letGo, WHEEL_REST_MS);
  };
  const onTouchStart = (e: TouchEvent) => {
    pull.leave();
    finger = e.touches.length === 1 && atEnd() ? { id: e.touches[0].identifier, y: e.touches[0].clientY } : null;
  };
  const onTouchMove = (e: TouchEvent) => {
    const touch = finger && Array.from(e.touches).find((t) => t.identifier === finger!.id);
    if (!finger || !touch) return;
    if (!atEnd()) { finger = null; pull.leave(); return; }
    pull.pull(give(finger.y - touch.clientY));
  };
  const onTouchEnd = () => { if (finger) pull.release(); finger = null; };
  const onTouchCancel = () => { if (finger) pull.leave(); finger = null; };
  // A click or a key that moves through the chat takes the page back too.
  const onDown = (e: PointerEvent) => { if (e.pointerType !== 'touch') pull.leave(); };
  const onKey = (e: KeyboardEvent) => { if (['PageUp', 'Home', 'ArrowUp'].includes(e.key)) pull.leave(); };

  scroller.addEventListener('wheel', onWheel, { passive: false });
  scroller.addEventListener('touchstart', onTouchStart, { passive: true });
  scroller.addEventListener('touchmove', onTouchMove, { passive: true });
  scroller.addEventListener('touchend', onTouchEnd);
  scroller.addEventListener('touchcancel', onTouchCancel);
  scroller.addEventListener('pointerdown', onDown);
  scroller.addEventListener('keydown', onKey);
  return () => {
    clearTimeout(rest);
    scroller.removeEventListener('wheel', onWheel);
    scroller.removeEventListener('touchstart', onTouchStart);
    scroller.removeEventListener('touchmove', onTouchMove);
    scroller.removeEventListener('touchend', onTouchEnd);
    scroller.removeEventListener('touchcancel', onTouchCancel);
    scroller.removeEventListener('pointerdown', onDown);
    scroller.removeEventListener('keydown', onKey);
  };
}
