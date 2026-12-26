import { describe, expect, it } from 'vitest';
import { finished, finishTime, gaveUp, give, LIFT, liftFor, loading, pulling, TIME, travelFor, watchTime, WHEEL_REST_MS, WheelPull, type Held, type PagePose } from './pagePose.js';
import { PagePull } from './pagePull.js';

const GAP = 6;
const held = (lift: number, more: Partial<Held> = {}): Held => ({ lift, speed: 0, up: 1, since: 0.2, turn: 0.95, ...more });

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
    const at = (t: number) => loading(t, held(100), GAP, false);
    expect(liftFor(at(1), GAP)).toBeCloseTo(LIFT.hold);
    expect(Math.abs(liftFor(at(TIME.settled), GAP) - LIFT.hold)).toBeLessThan(0.5);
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

  it('hauls the page down from high up, and leaves a low one to settle by itself', () => {
    const at = (t: number, alone = false) => loading(t, held(420), GAP, false, alone);
    expect(loading(0.3, held(110), GAP, false).reach).toBe(0);
    expect(at(TIME.haulGrip)).toMatchObject({ reach: 1, dip: 6 });
    expect(liftFor(at(TIME.haulGrip), GAP)).toBeCloseTo(420);
    expect(at(0.6).face).toBe('effort');
    const rested = at(watchTime(held(420), false));
    expect(rested).toMatchObject({ reach: 0, dip: 0, tilt: 0 });
    expect(liftFor(rested, GAP)).toBeCloseTo(LIFT.hold);
    // Nobody there: it comes down alone.
    expect(at(0.3, true).reach).toBe(0);
    expect(liftFor(at(TIME.watch, true), GAP)).toBeCloseTo(LIFT.hold, 0);
  });

  it('carries on from the pull without a jump, in the page, the spinner or its turn', () => {
    for (const lift of [76, 84, 110, 139, 141, 420]) for (const [up, since] of [[0, 0], [0.5, 0.11], [1, 0.9]]) {
      const before = pulling(lift, up, since, GAP, false);
      const after = loading(0, held(lift, { up, since, turn: before.turn, speed: 300 }), GAP, false);
      for (const part of ['hem', 'spin', 'turn'] as const) expect(after[part], `${part} at ${lift}`).toBeCloseTo(before[part]);
      // Its speed carries over too: no step backwards on the first frame.
      const soon = loading(0.004, held(lift, { up, since, turn: before.turn, speed: 300 }), GAP, false);
      expect(soon.hem).toBeGreaterThan(before.hem);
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
    const p = gaveUp(TIME.failEnd, loading(1, held(100), GAP, false), false);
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

  it('takes about 245 px of scrolling, then goes on for as long as it is pulled', () => {
    expect(give(240)).toBeLessThan(LIFT.arm);
    expect(give(248)).toBeGreaterThan(LIFT.arm);
    for (const travel of [300, 1000, 5000]) expect(give(travel + 100) - give(travel)).toBeCloseTo(29.6, 1);
    for (const travel of [50, 240, 250, 3000]) expect(travelFor(give(travel))).toBeCloseTo(travel);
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

  it('a scroll that reaches the end and is still pushed goes straight on into a pull', () => {
    const wheel = new WheelPull();
    expect(scroll(wheel, wobble(40, 20), { atEnd: false }).furthest).toBe(0);
    expect(scroll(wheel, wobble(30, 20), { start: 1000 + 40 * 16 }).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('a flick that glides into the end never does, wherever in it the end comes', () => {
    for (const peak of [60, 200, 400]) for (const reached of [2, 4, 8, 20]) {
      const wheel = new WheelPull(), steps = flick(peak);
      scroll(wheel, steps.slice(0, reached), { atEnd: false });
      expect(scroll(wheel, steps.slice(reached), { start: 1000 + reached * 16 }).furthest, `peak ${peak}, end at ${reached}`).toBeLessThan(LIFT.arm - 8);
    }
  });

  it('nor when its steps arrive in pairs, or are rounded', () => {
    const wheel = new WheelPull();
    let at = 1000, furthest = 0;
    flick(60).forEach((d, i) => {
      const pair = i % 9 === 8;
      at += pair ? 32 : 16;
      wheel.push(Math.round(pair ? d * 2 : d), at, () => i > 8);
      furthest = Math.max(furthest, give(wheel.travel));
    });
    expect(furthest).toBeLessThan(10);
  });

  it('a hand that slowed for a moment is felt again', () => {
    const wheel = new WheelPull();
    scroll(wheel, [30, 28, 26, 24, 22, 20, 18, 16], { atEnd: false });
    expect(scroll(wheel, wobble(40, 15), { start: 1000 + 8 * 16 }).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('nothing more comes of a scroll he has taken the page back from, until there is a rest', () => {
    const wheel = new WheelPull();
    scroll(wheel, wobble(30, 20));
    wheel.spend();
    expect(scroll(wheel, wobble(40, 20), { start: 1000 + 30 * 16 }).furthest).toBe(0);
    expect(scroll(wheel, wobble(40, 20), { start: 1000 + 70 * 16 + WHEEL_REST_MS }).furthest).toBeGreaterThan(LIFT.arm);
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
    atEnd: () => true, gap: () => GAP, room: () => 460, still: () => false, here: () => here,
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
    await r.run(TIME.watch * 1000 - 30);
    expect(r.last().pose?.tick).toBe(0);
    await r.run(TIME.end * 1000 + 100);
    expect(r.log.reads).toBe(1);
    expect(r.log.pleased).toBe(1);
    expect(r.log.frames.some((f) => f.pose?.reach === 1)).toBe(true);
    expect(r.last()).toEqual({ pose: null, lift: 0 });
    expect(r.pull.idle).toBe(true);
  });

  /** The furthest the page's edge moves in one frame. */
  const widest = (frames: { lift: number }[]) => Math.max(...frames.slice(1).map((f, i) => Math.abs(f.lift - frames[i].lift)));

  it('never jumps, however long the pull was and however quick the read', async () => {
    for (const hold of [200, 500, 900]) {
      const r = rig();
      await r.run(hold, () => r.pull.pull(Math.min(120, r.now()), r.now()));
      r.pull.release(r.now());
      await r.run(3000);
      expect(r.last().pose).toBeNull();
      expect(widest(r.log.frames), `held ${hold} ms`).toBeLessThan(20);
    }
  });

  it('goes as high as it is pulled, and he hauls it back down', async () => {
    const r = rig();
    let up = 0;
    await r.run(700, () => r.pull.pull((up += 7), r.now()));
    expect(r.last().lift).toBeGreaterThan(250);
    r.pull.release(r.now());
    await r.run(500);
    expect(r.last().pose).toMatchObject({ face: 'effort', tick: 0 });
    await r.run(4000);
    expect(r.log).toMatchObject({ reads: 1, pleased: 1 });
    expect(widest(r.log.frames)).toBeLessThan(24);
  });

  it('takes the page back from a pull that never ends', async () => {
    for (const speed of [0, 20]) {
      const r = rig();
      let up = 100;
      let theirs = true;
      await r.run(TIME.enough * 1000 + 700, () => { theirs = r.pull.pull((up += speed), r.now()) && theirs; });
      expect(theirs).toBe(false);
      expect(r.log.reads).toBe(1);
      expect(Math.max(...r.log.frames.map((f) => f.lift))).toBeLessThanOrEqual(480);
    }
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
    await r.run(TIME.watch * 1000 + finishTime(true) * 1000 + 60);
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
