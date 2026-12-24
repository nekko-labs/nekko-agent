import { describe, expect, it } from 'vitest';
import { finished, gaveUp, give, LIFT, liftFor, loading, pulling, TIME, WHEEL_REST_MS, WheelPull, type PagePose } from './pagePose.js';
import { PagePull } from './pagePull.js';

const GAP = 6;

describe('the poses, the same as the phones', () => {
  it('shows only his ears before he is pulled far enough, then all of him', () => {
    expect(pulling(LIFT.ears, 0, GAP, false).rise).toBe(0);
    expect(pulling(LIFT.arm, 0, GAP, false).rise).toBeCloseTo(0.34);
    expect(pulling(LIFT.arm, 1, GAP, false).rise).toBe(1);
    expect(pulling(LIFT.arm, 1, GAP, false).spin).toBe(1);
  });

  it('waits at the hold height, blinking now and then', () => {
    const p = loading(1, 130, 1, GAP, false);
    expect(liftFor(p, GAP)).toBe(LIFT.hold);
    expect(p.face).toBe('blink');
    expect(loading(0.5, 130, 1, GAP, false).face).toBe('look');
  });

  it('gets a fright, grabs the page, looks out, and shuts it over himself', () => {
    const at = (t: number) => finished(t, 1, GAP, false);
    expect(at(0.02).face).toBe('look');
    expect(at(0.1)).toMatchObject({ face: 'alert', hop: 2 });
    expect(at(TIME.fold)).toMatchObject({ fold: 1 });
    expect(at(TIME.reachAt).reach).toBe(0);
    expect(at(TIME.tugAt)).toMatchObject({ reach: 1, hem: LIFT.hold + GAP });
    expect(at(TIME.lookAt + 0.02).hem).toBe(LIFT.peek);
    expect(at(TIME.landAt)).toMatchObject({ hem: 0, tuck: 1 });
  });

  it('only fades with reduced motion', () => {
    for (const t of [0.1, 0.4, 0.5]) expect(finished(t, 1, GAP, true)).toMatchObject({ hop: 0, reach: 0, dip: 0, rise: 1 });
    expect(finished(TIME.reachAt + TIME.settle, 1, GAP, true)).toMatchObject({ fade: 0, hem: 0 });
  });

  it('has no fright or paws when the chat could not be read', () => {
    const p = gaveUp(TIME.failEnd, loading(1, 130, 1, GAP, false), false);
    expect(p).toMatchObject({ hem: 0, rise: 0, bang: 0, reach: 0, face: 'blink' });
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
  it('a steady push from the end gets him up', () => {
    expect(scroll(new WheelPull(), wobble(30, 20)).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('a gentle one gets there too, a brief one does not', () => {
    expect(scroll(new WheelPull(), wobble(60, 6)).furthest).toBeGreaterThan(LIFT.arm);
    expect(scroll(new WheelPull(), wobble(8, 20)).furthest).toBeLessThan(LIFT.ears + 20);
  });

  it('stiffens once he is up, however long the push', () => {
    expect(give(300)).toBeCloseTo(LIFT.arm);
    expect(give(5000)).toBeLessThan(LIFT.arm + 36);
  });

  it('a mouse wheel turned four or five notches gets there', () => {
    expect(scroll(new WheelPull(), [100, 100, 100, 100, 100], { every: 80 }).furthest).toBeGreaterThan(LIFT.arm);
  });

  it('a flick at the end only bumps the page, however hard, and lets go while it coasts', () => {
    for (const peak of [30, 80, 200, 400]) {
      const { furthest, released } = scroll(new WheelPull(), flick(peak));
      expect(furthest, `peak ${peak}`).toBeLessThan(LIFT.arm - 8);
      expect(released).toBeGreaterThan(0);
      expect(released).toBeLessThan(14);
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
function rig(result: boolean | Promise<boolean> = true, still = false) {
  const log = { reads: 0, under: [] as string[], frames: [] as { pose: PagePose | null; lift: number }[] };
  const pull = new PagePull({
    atEnd: () => true, gap: () => GAP, still: () => still,
    draw: (pose, lift) => log.frames.push({ pose, lift }),
    refresh: async () => { log.reads++; return result; },
    under: (under, pleased) => log.under.push(`${under ? 'under' : 'back'}${pleased ? ', pleased' : ''}`),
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
    await r.run(TIME.minLoad * 1000 - 50);
    expect(r.last().pose?.face).not.toBe('alert');
    await r.run(TIME.end * 1000 + 150);
    expect(r.log.reads).toBe(1);
    expect(r.log.under).toEqual(['under', 'back, pleased']);
    expect(r.last()).toEqual({ pose: null, lift: 0 });
    expect(r.pull.idle).toBe(true);
  });

  it('closes without reading when it was not far enough', async () => {
    const r = rig();
    r.pull.pull(70, r.now());
    await r.run(200, () => r.pull.pull(70, r.now()));
    expect(r.pull.release(r.now())).toBe(false);
    await r.run(600);
    expect(r.log).toMatchObject({ reads: 0, under: ['under', 'back'] });
    expect(r.last()).toEqual({ pose: null, lift: 0 });
  });

  it('ducks without a fright when the read fails', async () => {
    const r = rig(false);
    r.pull.refresh(r.now());
    await r.run(1200);
    expect(r.log.frames.some((f) => f.pose?.face === 'alert' || (f.pose?.reach ?? 0) > 0)).toBe(false);
    expect(r.log.under).toEqual(['under', 'back']);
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
