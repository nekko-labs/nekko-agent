import { describe, expect, it } from 'vitest';
import { finished, finishTime, gaveUp, give, LIFT, liftFor, loading, pulling, TIME, WHEEL_REST_MS, WheelPull, type PagePose } from './pagePose.js';
import { PagePull } from './pagePull.js';

const GAP = 6;

describe('the poses', () => {
  it('shows only the top of the spinner before the pull is far enough, then pops it up and he jumps', () => {
    expect(pulling(LIFT.arm / 2, 0, 0, GAP, false).spin).toBeCloseTo(0);
    expect(pulling(LIFT.arm, 0, 0, GAP, false).spin).toBeCloseTo(0.34);
    expect(pulling(LIFT.arm, 1, TIME.pop, GAP, false).spin).toBeCloseTo(1);
    expect(pulling(LIFT.arm, 0.5, 0.1, GAP, false)).toMatchObject({ face: 'alert', hop: 2, paws: true });
  });

  it('leaves his eyes on the caret until the page moves', () => {
    expect(pulling(4, 0, 0, GAP, false).look).toBeNull();
    expect(pulling(30, 0, 0, GAP, false).look).toEqual([0, -2]);
  });

  it('waits at the hold height, his eyes going round with the spinner', () => {
    const at = (t: number) => loading(t, 100, 1, 0.2, GAP, false);
    expect(liftFor(at(1), GAP)).toBe(LIFT.hold);
    expect(at(0.1).face).toBe('alert');
    expect(new Set([0.3, 0.55, 0.8, 1.05].map((t) => String(at(t).look))).size).toBe(4);
    expect(at(0.2 + TIME.calm).face).toBe('look');
  });

  it('turns the spinner into a tick, reaches back, heaves twice and smiles', () => {
    const at = (t: number) => finished(t, 1, GAP, false);
    const full = LIFT.hold + GAP;
    expect(at(TIME.tick)).toMatchObject({ tick: 1, hem: full, reach: 0 });
    expect(at(TIME.grip)).toMatchObject({ reach: 1, hem: full });
    expect(at(0.62)).toMatchObject({ face: 'effort' });
    expect(at(TIME.halfAt).hem).toBe(LIFT.half);
    expect(at(TIME.landAt)).toMatchObject({ hem: 0, tuck: 1, face: 'smile', hop: 1 });
    expect(at(TIME.end)).toMatchObject({ hem: 0, tilt: 0 });
  });

  it('never jumps from one frame to the next as he closes it', () => {
    for (let t = 0; t < TIME.end; t += 0.002) {
      const [a, b] = [finished(t, 1, GAP, false), finished(t + 0.002, 1, GAP, false)];
      expect(Math.abs(a.hem - b.hem), `hem at ${t}`).toBeLessThan(2.5);
      expect(Math.abs(a.tilt - b.tilt), `tilt at ${t}`).toBeLessThan(2.5);
    }
  });

  it('only fades with reduced motion', () => {
    expect(pulling(LIFT.arm, 0.5, 0.1, GAP, true)).toMatchObject({ spin: 1, fade: 0.5, hop: 0, face: 'look' });
    for (const t of [0.1, 0.4, 0.5]) expect(finished(t, 1, GAP, true)).toMatchObject({ tick: 1, tilt: 0, hop: 0, reach: 0, dip: 0 });
    expect(finished(finishTime(true), 1, GAP, true)).toMatchObject({ fade: 0, hem: 0 });
  });

  it('shuts itself, with the tick but no paw, when he is not on the message box', () => {
    expect(finished(0.4, 1, GAP, false, true)).toMatchObject({ tick: 1, reach: 0, dip: 0, fade: 1 });
    expect(finished(finishTime(true), 1, GAP, false, true).hem).toBe(0);
  });

  it('has no tick, paw or smile when the chat could not be read', () => {
    const p = gaveUp(TIME.failEnd, loading(1, 100, 1, 0.2, GAP, false), false);
    expect(p).toMatchObject({ hem: 0, spin: 0, tick: 0, reach: 0, paws: false, face: 'look' });
  });
});

/** Feeds `deltas` every `every` ms from `start`, and says what came of them. */
function scroll(wheel: WheelPull, deltas: number[], { start = 1000, every = 16, atEnd = true } = {}) {
  let released = -1, furthest = 0;
  deltas.forEach((d, i) => {
    if (wheel.push(d, start + i * every, () => atEnd) === 'release' && released < 0) released = i;
    furthest = Math.max(furthest, give(wheel.travel));
  });
  return { released, furthest };
}
const flick = (peak: number) => [peak / 3, peak * 0.8, peak, ...Array.from({ length: 60 }, (_, i) => peak * 0.95 ** (i + 1))];
const wobble = (n: number, d: number) => Array.from({ length: n }, (_, i) => d + (i % 3) * 3);

describe('telling a pull from a scroll', () => {
  it('a steady push from the end refreshes', () => {
    expect(scroll(new WheelPull(), wobble(30, 20)).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('a gentle one gets there too, a brief one does not', () => {
    expect(scroll(new WheelPull(), wobble(60, 6)).furthest).toBeGreaterThan(LIFT.arm);
    expect(scroll(new WheelPull(), wobble(8, 20)).furthest).toBeLessThan(LIFT.arm - 20);
  });

  it('takes about 245 px of scrolling, then stiffens however long the push', () => {
    expect(give(240)).toBeLessThan(LIFT.arm);
    expect(give(248)).toBeGreaterThan(LIFT.arm);
    expect(give(5000)).toBeLessThan(LIFT.arm + 36);
  });

  it('a mouse wheel turned four notches gets there', () => {
    expect(scroll(new WheelPull(), [100, 100, 100, 100], { every: 80 }).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('a flick at the end only bumps the page, however hard, and lets go while it coasts', () => {
    for (const peak of [30, 80, 200, 400]) {
      const { furthest, released } = scroll(new WheelPull(), flick(peak));
      expect(furthest, `peak ${peak}`).toBeLessThan(LIFT.arm - 8);
      expect(released).toBeGreaterThan(0);
      expect(released).toBeLessThan(14);
    }
  });

  it('and the same from a trackpad that sends twice as many steps', () => {
    const half = (peak: number) => [peak / 6, peak / 3, peak * 0.8, peak, ...Array.from({ length: 120 }, (_, i) => peak * Math.sqrt(0.95) ** (i + 1))];
    for (const peak of [30, 80, 200, 400]) {
      const { furthest, released } = scroll(new WheelPull(), half(peak), { every: 8 });
      expect(furthest, `peak ${peak}`).toBeLessThan(LIFT.arm - 8);
      expect(released).toBeGreaterThan(0);
      expect(released * 8).toBeLessThan(200);
    }
  });

  it('a scroll that arrives at the end is not a pull, until there is a rest', () => {
    const wheel = new WheelPull();
    wheel.push(40, 1000, () => false);
    expect(scroll(wheel, wobble(40, 20), { start: 1016 }).furthest).toBe(0);
    expect(scroll(wheel, wobble(40, 20), { start: 1016 + 40 * 16 + WHEEL_REST_MS }).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('gives the scroll back when it turns up again', () => {
    const wheel = new WheelPull();
    scroll(wheel, [20, 22, 25]);
    expect(wheel.push(-10, 1048, () => true)).toBe('pull');
    expect(wheel.push(-200, 1064, () => true)).toBe('none');
    expect(wheel.push(-20, 1080, () => true)).toBe('none');
  });
});

/** A page with no screen: the frames are made by hand, 16 ms apart. */
function rig(result: boolean | Promise<boolean> = true, here = true) {
  const log = { reads: 0, pleased: 0, frames: [] as { pose: PagePose | null; lift: number }[] };
  const pull = new PagePull({
    atEnd: () => true, gap: () => GAP, still: () => false, here: () => here,
    draw: (pose, lift) => log.frames.push({ pose, lift }),
    refresh: async () => { log.reads++; return result; },
    pleased: () => { log.pleased++; },
  }, false);
  let now = 0;
  const run = async (ms: number, each?: () => void) => { for (const end = now + ms; now < end;) { now += 16; each?.(); pull.tick(now); await Promise.resolve(); } };
  return { pull, log, run, now: () => now, last: () => log.frames[log.frames.length - 1] };
}

describe('the act', () => {
  it('reads the chat once and comes back pleased', async () => {
    const r = rig();
    r.pull.pull(130, r.now());
    await r.run(300, () => r.pull.pull(130, r.now()));
    expect(r.last().lift).toBeGreaterThan(LIFT.arm);
    expect(r.log.reads).toBe(0);
    expect(r.pull.release(r.now())).toBe(true);
    await r.run(300);
    expect(r.last().pose?.tick).toBe(0);
    await r.run(TIME.end * 1000 + 300);
    expect(r.log.reads).toBe(1);
    expect(r.log.pleased).toBe(1);
    expect(r.log.frames.some((f) => f.pose?.reach === 1)).toBe(true);
    expect(r.last()).toEqual({ pose: null, lift: 0 });
    expect(r.pull.idle).toBe(true);
  });

  it('closes without reading when it was not far enough', async () => {
    const r = rig();
    r.pull.pull(70, r.now());
    await r.run(200, () => r.pull.pull(70, r.now()));
    expect(r.pull.release(r.now())).toBe(false);
    await r.run(600);
    expect(r.log).toMatchObject({ reads: 0, pleased: 0 });
    expect(r.last()).toEqual({ pose: null, lift: 0 });
  });

  it('shuts itself when he is not there, and still says it worked', async () => {
    const r = rig(true, false);
    r.pull.refresh(r.now());
    await r.run(TIME.minShow * 1000 + finishTime(true) * 1000 + 60);
    expect(r.log.frames.some((f) => (f.pose?.reach ?? 0) > 0)).toBe(false);
    expect(r.log.pleased).toBe(1);
    expect(r.last()).toEqual({ pose: null, lift: 0 });
  });

  it('closes without a tick or a paw when the read fails', async () => {
    const r = rig(false);
    r.pull.refresh(r.now());
    await r.run(1200);
    expect(r.log.frames.some((f) => (f.pose?.tick ?? 0) > 0 || (f.pose?.reach ?? 0) > 0)).toBe(false);
    expect(r.log.pleased).toBe(0);
    expect(r.last().pose).toBeNull();
  });

  it('gives the page back at once, and the read carries on', async () => {
    let done = (_: boolean) => {};
    const r = rig(new Promise<boolean>((resolve) => { done = resolve; }));
    r.pull.refresh(r.now());
    await r.run(400);
    r.pull.leave(r.now());
    await r.run(TIME.failEnd * 1000 + 40);
    expect(r.last()).toEqual({ pose: null, lift: 0 });
    r.pull.pull(130, r.now()); // still reading: nothing to start
    expect(r.pull.idle).toBe(true);
    done(true);
    await r.run(32);
    r.pull.pull(130, r.now());
    expect(r.pull.idle).toBe(false);
  });
});
