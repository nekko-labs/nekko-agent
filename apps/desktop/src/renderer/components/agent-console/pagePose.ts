/**
 * Pull a chat up past its newest message: the page lifts off the message box behind Nekko, the spinner pops up
 * beside him and makes him jump, he watches it, then he reaches back and pulls the page shut behind him
 * (nekko-brain: desktop-pull-up-refresh-design-v3.html). He never leaves the message box. The page goes as high as it
 * is pulled; from high up he reaches after it and hauls it back down first.
 *
 * One frame of it. Pure, so the timing is unit-tested. The phones have their own act (NekkoPagePull.swift,
 * PullUpRefresh.kt), where he is not on the message box to begin with.
 */
export interface PagePose {
  /** The page's edge above the ledge it rests on, in px; 0 is shut. */
  hem: number;
  /** How much higher the far side of the edge is: he pulls at one end, and the rest trails. */
  tilt: number;
  /** How far the edge dips where he holds it. */
  dip: number;
  /** The spinner's rise from behind the message box, a little past 1 as it pops; its turn, in revolutions; and how far its spokes have become the tick. */
  spin: number;
  turn: number;
  tick: number;
  /** Reduced motion fades the spinner instead of moving it. */
  fade: number;
  /** His face, his pupils (null leaves them on the caret) and his hop, both in art pixels, and whether his paws are up on the box. */
  face: 'look' | 'blink' | 'alert' | 'effort' | 'smile';
  look: readonly [number, number] | null;
  hop: number;
  paws: boolean;
  /** The paw he pulls with: 1 is on the page's edge, then `tuck` takes it down behind the ledge. */
  reach: number;
  tuck: number;
}

/** Lift in px. */
export const LIFT = {
  /** Here the spinner pops up and letting go refreshes: about 245 px of scrolling. */
  arm: 84,
  /** The page waits here, clear of his ears. */
  hold: 68,
  /** Let go above this, he hauls the page back down; under it, it settles by itself. */
  high: 140,
  /** Pulled back this far under `arm` the spinner sinks again, so a wobble never flickers it. */
  slack: 14,
  /** Between his two heaves, just over his ears. */
  half: 38,
  /** Over this much lift the edge comes away from the ledge and the page reads as a sheet. */
  part: 18,
} as const;

/** Seconds: from the spinner's pop, then from the chat having been read. */
export const TIME = {
  pop: 0.22, settle: 0.2, jump: 0.05, calm: 0.42, minShow: 0.7,
  /** The page is at rest by `settled`, and he watches the spinner until `watch` at least, however quick the read. */
  settled: 0.42, watch: 0.8,
  /** Still being pulled this long after the spinner popped: he has had enough, and takes the page back. */
  enough: 1.5,
  /** Hauling it down from high up: his grip, the haul's start, and how long his paw takes to come back. */
  haulGrip: 0.2, haulAt: 0.24, back: 0.16,
  tick: 0.16, glance: 0.26, reachAt: 0.34, grip: 0.5, heaveAt: 0.54, halfAt: 0.7, slamAt: 0.8, landAt: 0.93, end: 1,
  failEnd: 0.26,
} as const;

export const unit = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const out = (x: number) => 1 - (1 - unit(x)) ** 3;
const both = (x: number) => { const u = unit(x); return u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2; };
/** Ends a little past where it is going, then settles. */
const pop = (x: number) => { const u = unit(x) - 1; return 1 + 2.2 * u ** 3 + 1.2 * u ** 2; };

/**
 * A spring that never overshoots, `t` seconds on from `x` past its target and moving at `v` a second. Everything that
 * moves the page between being pulled and being held is this, so its speed carries over from one to the next.
 */
export function spring(x: number, v: number, stiffness: number, t: number): readonly [number, number] {
  const c = v + stiffness * x, fade = Math.exp(-stiffness * t);
  return [(x + c * t) * fade, (v - stiffness * c * t) * fade];
}

const REST: PagePose = { hem: 0, tilt: 0, dip: 0, spin: 0, turn: 0, tick: 0, fade: 1, face: 'look', look: null, hop: 0, paws: false, reach: 0, tuck: 0 };

/** The edge's height for a page lifted `lift`, over a ledge `gap` below the page's own end. */
export const hemFor = (lift: number, gap: number) => lift + gap * unit(lift / LIFT.part);
/** The page follows its edge down until it is back in place; the edge alone goes on to the ledge. */
export const liftFor = (pose: PagePose, gap: number) => Math.max(0, pose.hem - gap);

/** Him, `t` seconds after the spinner popped up beside him: a fright, then his eyes go round with it. */
function react(t: number, turn: number, still: boolean): Partial<PagePose> {
  if (still || t < TIME.jump) return { look: [2, 0] };
  if (t < TIME.calm) return { face: 'alert', hop: t < TIME.jump + 0.13 ? 2 : 0, paws: true };
  const lead = (turn + 0.875) * 2 * Math.PI;
  const blink = (t - TIME.calm) % 1.3;
  return { face: blink > 0.95 && blink < 1.06 ? 'blink' : 'look', look: [1 + Math.round(Math.cos(lead)), Math.round(Math.sin(lead))], paws: true };
}
/** The spokes step round for reduced motion: nothing glides. */
const turned = (turn: number, still: boolean) => (still ? Math.floor(turn * 8) / 8 : turn);

/** How much of the spinner peeks out before it pops. */
const teaseFor = (lift: number) => 0.34 * unit((lift - LIFT.arm / 2) / (LIFT.arm / 2));

/** Under the pull. `up` is how far the spinner has popped, 0...1, and `since` how long ago it began to. */
export function pulling(lift: number, up: number, since: number, gap: number, still: boolean): PagePose {
  const tease = teaseFor(lift);
  const turn = turned(unit(lift / LIFT.arm) * 0.75 + since, still);
  const him: Partial<PagePose> = up > 0 ? react(since, turn, still) : { look: lift > LIFT.arm * 0.6 ? [2, 1] : lift > 8 ? [0, -2] : REST.look };
  // Far up, he looks after the page instead.
  if (lift > LIFT.high && him.face === 'look') him.look = [1, -2];
  return { ...REST, hem: hemFor(lift, gap), spin: still ? 1 : tease + (1 - tease) * pop(up), fade: still ? up : 1, turn, ...him };
}

/** The page and the spinner at the moment the pull let go, so what comes next carries on from there. */
export interface Held {
  lift: number;
  /** px a second, up. */
  speed: number;
  up: number;
  since: number;
  turn: number;
}
/** How long he takes to haul the page down from there; 0 when it settles by itself. */
const haulFor = (held: Held, alone: boolean) => (alone || held.lift <= LIFT.high ? 0 : Math.min(0.75, 0.36 + (held.lift - LIFT.high) / 1200));
/** The least time between letting go and closing: the page has come to rest and he has watched the spinner. */
export const watchTime = (held: Held, alone: boolean) => {
  const haul = haulFor(held, alone);
  return haul ? TIME.haulAt + haul + TIME.back + 0.3 : TIME.watch;
};

/** `t` seconds after the pull let go. `alone`: nobody hauls the page down from high up. */
export function loading(t: number, held: Held, gap: number, still: boolean, alone = still): PagePose {
  const risen = held.up + t / TIME.pop, tease = teaseFor(held.lift);
  const turn = turned(held.turn + t, still);
  const p: PagePose = { ...REST, hem: 0, spin: still ? 1 : tease + (1 - tease) * pop(risen), fade: still ? unit(risen) : 1, turn, ...react(held.since + t, turn, still) };
  const haul = haulFor(held, alone);
  if (!haul) return { ...p, hem: hemFor(Math.max(0, LIFT.hold + spring(held.lift - LIFT.hold, held.speed, 16, t)[0]), gap) };
  // It coasts to a stop as he reaches up for it, then comes down with his paw, his end first.
  const top = held.lift + held.speed * 0.05 * (1 - Math.exp(-t / 0.05));
  const k = unit((t - TIME.haulAt) / haul), end = TIME.haulAt + haul;
  p.hem = hemFor(mix(top, LIFT.hold, both(k)), gap);
  if (t < end) {
    const grip = unit((t - TIME.haulGrip + 0.06) / 0.06);
    return { ...p, reach: out(t / TIME.haulGrip), dip: 6 * grip, tilt: 22 * Math.sin(k * Math.PI), face: k > 0 ? 'effort' : 'look', look: [2, -2], hop: 0, paws: true };
  }
  const back = both((t - end) / TIME.back);
  return { ...p, reach: 1 - back, dip: 6 * (1 - back) };
}

/** How long `finished` takes. `alone`: nobody pulls the page shut, for reduced motion or with no Nekko on the message box. */
export const finishTime = (alone: boolean) => (alone ? TIME.reachAt + TIME.settle : TIME.end);

/** `t` seconds after the chat was read again. */
export function finished(t: number, turn: number, gap: number, still: boolean, alone = still): PagePose {
  const full = hemFor(LIFT.hold, gap);
  const p: PagePose = { ...REST, hem: full, spin: 1, turn, tick: still ? 1 : both(t / TIME.tick), look: t < TIME.glance || alone ? [2, 0] : [2, -2], paws: !still };
  if (alone) {
    const k = out((t - TIME.reachAt) / TIME.settle);
    return { ...p, hem: full * (1 - k), fade: still ? 1 - k : 1 };
  }
  if (t > 0.07 && t < 0.15) p.face = 'blink';
  p.reach = out((t - TIME.reachAt) / (TIME.grip - TIME.reachAt));
  if (t >= TIME.grip) { p.look = [0, 0]; p.dip = 3; } // he looks at you, not at the page
  const trail = 22 * Math.sin(0.8 * Math.PI);
  if (t >= TIME.landAt) {
    // Shut, and the far side lands a moment later. The thud lifts him a pixel.
    return { ...p, hem: 0, dip: 0, tilt: 16 * (1 - unit((t - TIME.landAt) / 0.05)), face: 'smile', hop: t < TIME.end ? 1 : 0, reach: 0, tuck: 1 };
  }
  if (t >= TIME.slamAt) {
    // The last heave gathers speed and stops dead on the ledge.
    const k = (t - TIME.slamAt) / (TIME.landAt - TIME.slamAt);
    return { ...p, hem: LIFT.half * (1 - k * k), tilt: 16 * k, dip: 6 * (1 - k), face: 'effort', tuck: unit((t - TIME.landAt) / 0.04 + 1) };
  }
  if (t >= TIME.halfAt) {
    const k = (t - TIME.halfAt) / (TIME.slamAt - TIME.halfAt);
    return { ...p, hem: LIFT.half + 2.5 * Math.sin(k * Math.PI), tilt: trail * (1 - k), dip: 4 };
  }
  if (t >= TIME.heaveAt) {
    const k = both((t - TIME.heaveAt) / (TIME.halfAt - TIME.heaveAt));
    return { ...p, hem: mix(full, LIFT.half, k), tilt: 22 * Math.sin(k * Math.PI * 0.8), dip: 6, face: 'effort' };
  }
  return p;
}

/** How long `gaveUp` takes: longer from high up. */
export const fallTime = (from: PagePose) => TIME.failEnd + Math.max(0, from.hem - 100) / 1600;

/** The chat could not be read, or the reader took the page back: no paw and no smile. The spinner sinks, and the page shuts itself. */
export function gaveUp(t: number, from: PagePose, still: boolean): PagePose {
  const k = out(t / fallTime(from));
  return {
    ...from,
    hem: from.hem * (1 - k),
    tilt: from.tilt * (1 - k),
    dip: 0,
    spin: still ? from.spin : from.spin * (1 - both(t / 0.18)),
    fade: still ? from.fade * (1 - k) : from.fade,
    face: t < 0.14 && !still ? 'blink' : 'look',
    look: [0, 0],
    hop: 0,
    paws: false,
    tuck: Math.max(from.tuck, k), // mid-heave his paw lets go and drops behind the ledge
  };
}

const GIVE = 1500; // px of scrolling; the first of them lift 0.4 px each
/** The scrolling it takes to pop the spinner, and what each px of it lifts from there on. */
const FAR = (GIVE * LIFT.arm) / (600 - LIFT.arm);
const PACE = 0.4 * (1 - LIFT.arm / 600) ** 2;
/** How much scrolling lifts the page `lift` px. */
export const travelFor = (lift: number): number => (lift <= LIFT.arm ? (GIVE * Math.max(0, lift)) / (600 - Math.max(0, lift)) : FAR + (lift - LIFT.arm) / PACE);
/**
 * The page's give under the wheel or a finger: it moves less the further it goes, up to where the spinner pops, then
 * goes on at that pace for as long as it is pulled.
 */
export function give(travel: number): number {
  if (travel <= 0) return 0;
  return travel <= FAR ? 600 * (1 - 1 / (travel / GIVE + 1)) : LIFT.arm + PACE * (travel - FAR);
}

/** This long without a wheel event is the end of a scroll: a wheel has no finger to lift. */
export const WHEEL_REST_MS = 170;
/**
 * The most a pull grows on its way to the spinner, in px a millisecond. It takes about a fifth of a second of pushing
 * to refresh however hard the push is, so the flick many people give at the end of a chat only bumps the page.
 */
const WHEEL_SPEED = 1.25;
/**
 * Steps that only shrink, for this long and to this share, are a trackpad coasting. Timed, since trackpads differ in
 * how many they send. A coasting trackpad sends a step every frame: a wheel's notches, `apart`, never count.
 */
const COAST = { steps: 5, ms: 90, to: 0.8, apart: 60 } as const;
/** Steps that look like they might be: until that is clear, they do not bring the spinner up. */
const FADING = { steps: 4, ms: 40, to: 0.93 } as const;
/** A hand rather than a glide: this long without slowing, with steps that grow now and then, no slower than this (px/ms). */
const STEADY = { ms: 120, to: 0.95, rises: 2, speed: 0.4 } as const;

export type WheelStep = 'none' | 'pull' | 'release';
interface Step { delta: number; at: number; ms: number }
/** Two steps that arrived as one, on a busy computer: twice the size, and no faster. */
const paired = (before: Step, step: Step) => step.ms > before.ms * 1.5 && step.delta / step.ms <= (before.delta / before.ms) * 1.1;

/**
 * Tells a pull from a trackpad's coasting.
 *
 * A scroll that reaches the end and is still being pushed goes straight on into a pull. Once the fingers leave a
 * trackpad the system goes on sending ever smaller steps, up to a second of them. Those are not the reader pulling,
 * so a steady fade, before the end or past it, counts as letting go until a hand is felt again: a firmer push, or
 * one that has stopped fading.
 */
export class WheelPull {
  travel = 0;
  private last = -Infinity;
  private mine = false;
  private spent = false;
  private coasting = false;
  /** The steps since they last grew; while coasting, the latest ones. */
  private steps: Step[] = [];

  /** The scroll under way is a pull. */
  get pulling() { return this.mine; }

  /** One wheel event. `atEnd` is whether the chat shows its end; asked only while something is pushing down on it. */
  push(delta: number, now: number, atEnd: () => boolean): WheelStep {
    const since = now - this.last;
    this.last = now;
    if (since >= WHEEL_REST_MS) {
      this.drop();
      this.spent = this.coasting = false;
      this.steps = [];
    }
    const step: Step = { delta, at: now, ms: since >= WHEEL_REST_MS ? 16 : Math.max(1, since) };
    if (this.coasting) {
      if (delta >= 0 && !this.pushed(step)) return 'none'; // a glide never turns round
      this.coasting = false;
      this.steps = [];
    }
    // Pushed back past where it began: the rest of it scrolls the chat.
    if (delta < 0 && this.travel + delta <= 0) this.drop();
    if (this.fades(step)) {
      const pulled = this.mine;
      this.coasting = true;
      this.drop();
      return pulled ? 'release' : 'none';
    }
    if (!this.mine) {
      if (delta <= 0 || this.spent || !atEnd()) return 'none';
      this.mine = true;
    }
    if (this.travel >= FAR) this.travel = Math.max(0, this.travel + delta);
    else {
      const next = this.travel + Math.min(delta, WHEEL_SPEED * step.ms);
      this.travel = Math.max(0, this.shrunk(FADING) ? Math.min(next, FAR - 1) : next);
    }
    return 'pull';
  }

  /** The page was still up from the last pull: this one goes on from there. */
  resume(travel: number) { this.travel += travel; }

  /** What is left of the scroll under way does nothing. */
  spend() { this.drop(); this.spent = true; }
  /** It is no pull any more, but could be one again. */
  drop() { this.mine = false; this.travel = 0; }

  private shrunk({ steps, ms, to }: { steps: number; ms: number; to: number }) {
    const first = this.steps[0], last = this.steps[this.steps.length - 1];
    return this.steps.length >= steps && last.at - first.at >= ms && last.delta < first.delta * to;
  }

  private fades(step: Step): boolean {
    const before = this.steps[this.steps.length - 1];
    const fading = !!before && step.delta > 0 && step.ms < COAST.apart && (step.delta <= before.delta || paired(before, step));
    this.steps = fading ? [...this.steps, step] : [step];
    while (this.steps.length > COAST.steps && step.at - this.steps[1].at >= COAST.ms) this.steps.shift();
    return this.shrunk(COAST);
  }

  /** Whether `step`, while coasting, shows a hand on the wheel again. */
  private pushed(step: Step): boolean {
    const before = this.steps[this.steps.length - 1];
    this.steps.push(step);
    if (before && step.delta > before.delta * 1.5 + 4 && !paired(before, step)) return true;
    while (step.at - this.steps[1].at >= STEADY.ms) this.steps.shift();
    if (step.at - this.steps[0].at < STEADY.ms) return false;
    const rises = this.steps.filter((s, i) => i > 0 && s.delta > this.steps[i - 1].delta && s.delta / s.ms > (this.steps[i - 1].delta / this.steps[i - 1].ms) * 1.02).length;
    const half = this.steps.length >> 1;
    const speed = (steps: Step[]) => steps.reduce((n, s) => n + s.delta, 0) / steps.reduce((n, s) => n + s.ms, 0);
    const late = speed(this.steps.slice(half));
    return rises >= STEADY.rises && late >= STEADY.speed && late >= speed(this.steps.slice(0, half)) * STEADY.to;
  }
}
