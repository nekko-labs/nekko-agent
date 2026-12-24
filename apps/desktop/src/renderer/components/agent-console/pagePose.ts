/**
 * Pull a chat up past its newest message: the page lifts off the message box behind Nekko, the spinner pops up
 * beside him and makes him jump, he watches it, then he reaches back and pulls the page shut behind him
 * (nekko-brain: desktop-pull-up-refresh-design-v2.html). He never leaves the message box.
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
  tick: 0.16, glance: 0.26, reachAt: 0.34, grip: 0.5, heaveAt: 0.54, halfAt: 0.7, slamAt: 0.8, landAt: 0.93, end: 1,
  failEnd: 0.26,
} as const;

export const unit = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const out = (x: number) => 1 - (1 - unit(x)) ** 3;
const both = (x: number) => { const u = unit(x); return u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2; };
/** Ends a little past where it is going, then settles. */
const pop = (x: number) => { const u = unit(x) - 1; return 1 + 2.2 * u ** 3 + 1.2 * u ** 2; };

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

/** Under the pull. `up` is how far the spinner has popped, 0...1, and `since` how long ago it began to. */
export function pulling(lift: number, up: number, since: number, gap: number, still: boolean): PagePose {
  const tease = 0.34 * unit((lift - LIFT.arm / 2) / (LIFT.arm / 2));
  const turn = turned(unit(lift / LIFT.arm) * 0.75 + since, still);
  const him: Partial<PagePose> = up > 0 ? react(since, turn, still) : { look: lift > LIFT.arm * 0.6 ? [2, 1] : lift > 8 ? [0, -2] : REST.look };
  return { ...REST, hem: hemFor(lift, gap), spin: still ? 1 : tease + (1 - tease) * pop(up), fade: still ? up : 1, turn, ...him };
}

/** `t` seconds after the pull let go at `from`, with the spinner as it was then. */
export function loading(t: number, from: number, up: number, since: number, gap: number, still: boolean): PagePose {
  const risen = up + t / TIME.pop;
  const turn = turned(0.75 + since + t, still);
  return { ...REST, hem: hemFor(mix(from, LIFT.hold, out(t / TIME.settle)), gap), spin: still ? 1 : pop(risen), fade: still ? unit(risen) : 1, turn, ...react(since + t, turn, still) };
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

/** The chat could not be read, or the reader took the page back: no paw and no smile. The spinner sinks, and the page shuts itself. */
export function gaveUp(t: number, from: PagePose, still: boolean): PagePose {
  const k = out(t / TIME.failEnd);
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

/**
 * The page's give under the wheel or a finger: it moves less the further it goes, and hardly at all once the spinner
 * is up. A finger runs out of screen; a wheel never does.
 */
export function give(travel: number): number {
  if (travel <= 0) return 0;
  const lift = 600 * (1 - 1 / ((travel * 0.4) / 600 + 1));
  const past = (lift - LIFT.arm) / 36;
  return past <= 0 ? lift : LIFT.arm + 36 * (1 - 1 / (past + 1));
}

/** This long without a wheel event is the end of a scroll: a wheel has no finger to lift. */
export const WHEEL_REST_MS = 170;
/**
 * The most a pull grows, in px a millisecond. It takes about a fifth of a second of pushing to refresh however
 * hard the push is, so the flick many people give at the end of a chat only bumps the page.
 */
const WHEEL_SPEED = 1.25;
/** Steps that only shrink, for this long and to this share, are a trackpad coasting. Timed, since trackpads differ in how many they send. */
const COAST = { steps: 5, ms: 90, to: 0.88 } as const;

export type WheelStep = 'none' | 'pull' | 'release';

/**
 * Tells a pull from the scroll that merely arrived at the end, and from a trackpad's coasting.
 *
 * A pull has to begin at the end: events belong to one scroll until there is a rest between them. Once the fingers
 * leave a trackpad the system goes on sending ever smaller steps, up to a second of them. Those are not the reader
 * pulling, so a steady fade counts as letting go, and only a firmer push after it counts as a new pull.
 */
export class WheelPull {
  travel = 0;
  private last = -Infinity;
  private mine = false;
  private coasting = false;
  private fade: { delta: number; at: number }[] = [];

  /** One wheel event. `atEnd` is whether the chat shows its end; asked only as a scroll begins. */
  push(delta: number, now: number, atEnd: () => boolean): WheelStep {
    const since = now - this.last;
    this.last = now;
    if (since >= WHEEL_REST_MS) this.begin(delta > 0 && atEnd());
    // Pushed back past where it began: the rest of it scrolls the chat.
    if (delta < 0 && this.travel + delta <= 0) this.spend();
    if (!this.mine) return 'none';
    const before = this.fade[this.fade.length - 1]?.delta ?? Infinity;
    if (this.coasting) {
      if (delta <= before * 1.5 + 4) { this.fade = [{ delta, at: now }]; return 'none'; }
      this.begin(true);
    }
    this.fade = delta > 0 && delta <= before ? [...this.fade, { delta, at: now }] : [{ delta, at: now }];
    while (this.fade.length > COAST.steps && now - this.fade[1].at >= COAST.ms) this.fade.shift();
    const first = this.fade[0];
    if (this.fade.length >= COAST.steps && now - first.at >= COAST.ms && delta < first.delta * COAST.to) {
      this.coasting = true;
      this.travel = 0;
      return 'release';
    }
    this.travel = Math.max(0, this.travel + Math.min(delta, WHEEL_SPEED * (since >= WHEEL_REST_MS ? 16 : since)));
    return 'pull';
  }

  /** What is left of the scroll under way does nothing. */
  spend() { this.mine = false; this.travel = 0; }

  private begin(mine: boolean) {
    this.mine = mine;
    this.travel = 0;
    this.coasting = false;
    this.fade = [];
  }
}
