import { fallTime, finished, finishTime, gaveUp, give, LIFT, liftFor, loading, pulling, spring, TIME, travelFor, unit, watchTime, WHEEL_REST_MS, WheelPull, type Held, type PagePose } from './pagePose.js';

/** What the pull needs from the page. The component draws; tests stand in for it. */
export interface PageParts {
  /** The chat shows its end, so there is a page edge to lift. */
  atEnd: () => boolean;
  /** From the page's end down to what it rests on: the message box, or the first card over it. Read as a pull starts. */
  gap: () => number;
  /** How high the page can go before it is out of sight. Read as a pull starts. */
  room: () => number;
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
  | { at: 'loading'; held: Held; alone: boolean }
  | { at: 'finishing'; turn: number; alone: boolean }
  | { at: 'leaving'; from: PagePose };

/** Runs it: one frame clock moves the page, the spinner and Nekko. */
export class PagePull {
  private phase: Phase = { at: 'idle' };
  private started = 0;
  private last = 0;
  private lift = 0;
  private speed = 0;
  /** How far the spinner has popped, and for how long it has been up. */
  private up = 0;
  private since = 0;
  private gap = 0;
  private room = Infinity;
  private showing = false;
  private reading = false;
  private result: boolean | null = null;
  private frame = 0;
  private stopped = false;

  constructor(private parts: PageParts, private clocked = true) {}

  get idle() { return this.phase.at === 'idle'; }

  /** How far up the page still is from a pull that was let go. */
  get lifted() { return this.phase.at === 'pulling' ? this.lift : 0; }

  /** The reader has the page `lift` px past its end. False when it is not theirs to pull: Nekko has it. */
  pull(lift: number, now = performance.now()): boolean {
    if (this.reading || (this.phase.at !== 'idle' && this.phase.at !== 'pulling')) return false;
    if (this.phase.at === 'idle') {
      if (lift <= 0) return true;
      this.start(now);
    }
    this.phase = { at: 'pulling', target: Math.min(lift, this.room) };
    return true;
  }

  /** The reader let go. Reads the chat again if they had pulled far enough. */
  release(now = performance.now()): boolean {
    if (this.phase.at !== 'pulling') return false;
    if (this.showing || this.phase.target >= LIFT.arm) {
      this.begin(now);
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
    this.begin(now);
  }

  stop() {
    this.stopped = true;
    this.rest(false);
  }

  private start(now: number) {
    this.gap = this.parts.gap();
    this.room = Math.max(LIFT.arm + 20, this.parts.room());
    this.last = now;
    this.lift = 0;
    this.speed = 0;
    this.up = 0;
    this.since = 0;
    this.showing = false;
    if (this.clocked && !this.frame) this.frame = requestAnimationFrame(this.fire);
  }

  private begin(now: number) {
    const { lift, speed, up, since } = this;
    const turn = lift > 0 ? this.pose(now).turn : 0;
    this.phase = { at: 'loading', held: { lift, speed, up, since, turn }, alone: this.parts.still() || !this.parts.here() };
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
      const [x, v] = spring(this.lift - target, this.speed, target > this.lift ? 45 : 26, step);
      this.lift = Math.max(0, target + x);
      this.speed = v;
      if (target === 0 && this.lift < 0.4 && v <= 0) return this.rest(false);
      if (!this.showing && this.lift >= LIFT.arm) this.showing = true;
      else if (this.showing && this.lift < LIFT.arm - LIFT.slack) this.showing = false;
      this.up = unit(this.up + ((this.showing ? 1 : -1) * step) / TIME.pop);
      this.since = this.up > 0 ? this.since + step : 0;
      // A wheel never runs out of room: pulled on and on, or nearly out of sight, he takes the page back himself.
      if (this.showing && target > 0 && (this.since >= TIME.enough || this.lift >= Math.max(LIFT.arm, this.room * 0.85))) this.begin(now);
    }
    const pose = this.pose(now);
    const t = (now - this.started) / 1000;
    if (this.phase.at === 'loading' && this.result !== null && this.phase.held.since + t >= TIME.minShow && t >= watchTime(this.phase.held, this.phase.alone)) {
      this.phase = this.result ? { at: 'finishing', turn: pose.turn, alone: this.parts.still() || !this.parts.here() } : { at: 'leaving', from: pose };
      this.started = now;
    } else if (this.phase.at === 'finishing' && t >= finishTime(this.phase.alone)) {
      return this.rest(true);
    } else if (this.phase.at === 'leaving' && t >= fallTime(this.phase.from)) {
      return this.rest(false);
    }
    this.parts.draw(pose, this.phase.at === 'pulling' ? this.lift : liftFor(pose, this.gap));
  }

  private pose(now: number): PagePose {
    const still = this.parts.still();
    const t = Math.max(0, (now - this.started) / 1000);
    switch (this.phase.at) {
      case 'loading': return loading(t, this.phase.held, this.gap, still, this.phase.alone);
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
  /** `y` is where it was when the chat reached its end; null until then. */
  let finger: { id: number; y: number | null } | null = null;

  const letGo = () => { clearTimeout(rest); pull.release(); wheel.drop(); };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1);
    const pulled = wheel.pulling;
    const step = wheel.push(delta, e.timeStamp, () => atEnd() && !innerScroll(e.target, scroller));
    if (step === 'none') { if (e.deltaY < 0) { clearTimeout(rest); pull.leave(); } return; }
    // The page moves by itself here: no second bounce of the system's own under it.
    e.preventDefault();
    clearTimeout(rest);
    if (step === 'release') { pull.release(); return; }
    // Part way through a scroll the browser no longer lets a step be stopped: the chat is scrolling back up by itself.
    if (e.deltaY < 0 && !atEnd()) { wheel.drop(); pull.leave(); return; }
    if (!pulled) wheel.resume(travelFor(pull.lifted));
    if (!pull.pull(give(wheel.travel))) { wheel.spend(); return; }
    rest = setTimeout(letGo, WHEEL_REST_MS);
  };
  const onTouchStart = (e: TouchEvent) => {
    pull.leave();
    finger = e.touches.length === 1 ? { id: e.touches[0].identifier, y: atEnd() ? e.touches[0].clientY : null } : null;
  };
  const onTouchMove = (e: TouchEvent) => {
    const touch = finger && Array.from(e.touches).find((t) => t.identifier === finger!.id);
    if (!finger || !touch) return;
    if (!atEnd()) { if (finger.y !== null) pull.leave(); finger.y = null; return; }
    finger.y ??= touch.clientY;
    if (!pull.pull(give(finger.y - touch.clientY))) finger = null;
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
