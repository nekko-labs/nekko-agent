/**
 * Pull a chat up past its newest message: the page lifts off the message box, Nekko pops up under it, waits with
 * the spinner, gets a fright when the reload lands, then pulls the page down over himself
 * (nekko-brain: pull-up-refresh-nekko-design-v2.html).
 *
 * One frame of it. Pure, so the timing is unit-tested; the phones' `PagePose` (NekkoPagePull.swift,
 * PullUpRefresh.kt) is the same.
 */
export interface PagePose {
  /** The page's edge above the ledge he stands on, in px; 0 is shut. */
  hem: number;
  /** How far he is up: 0 hidden, 1 standing with his paws on the ledge. */
  rise: number;
  face: 'look' | 'blink' | 'alert';
  /** His pupils, in art pixels. */
  look: readonly [number, number];
  /** Startled: art pixels off the ledge. */
  hop: number;
  /** The spinner's presence, its turn (in revolutions) and how far its spokes have swung into the "!". */
  spin: number;
  turn: number;
  fold: number;
  bang: number;
  /** The paws: 1 is on the page's edge, then `tuck` takes them down behind the ledge. */
  reach: number;
  tuck: number;
  /** How far the page's edge dips where he holds it. */
  dip: number;
  /** Reduced motion fades him instead of moving him. */
  fade: number;
}

/** Lift in px. */
export const LIFT = {
  ears: 44, arm: 100, hold: 76,
  /** Pulled back this far under `arm` he ducks again, so a wobble never flickers him. */
  slack: 14,
  /** The edge's height for his last look: just his eyes under it. */
  peek: 24,
  /** Over this much lift the edge comes away from the ledge and the page reads as a sheet. */
  part: 18,
} as const;

/** Seconds. */
export const TIME = {
  pop: 0.18, settle: 0.2, minLoad: 0.5, fold: 0.14, startle: 0.06,
  reachAt: 0.36, tugAt: 0.54, lookAt: 0.7, shutAt: 0.88, landAt: 1.02, end: 1.12, failEnd: 0.26,
} as const;

export const unit = (x: number) => Math.min(1, Math.max(0, x));
const out = (x: number) => 1 - (1 - unit(x)) ** 3;
const both = (x: number) => { const u = unit(x); return u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2; };

const REST: PagePose = { hem: 0, rise: 0, face: 'look', look: [0, 0], hop: 0, spin: 0, turn: 0, fold: 0, bang: 0, reach: 0, tuck: 0, dip: 0, fade: 1 };

/** The edge's height for a page lifted `lift`, over a ledge `gap` below the page's own end. */
export const hemFor = (lift: number, gap: number) => lift + gap * unit(lift / LIFT.part);
/** The page follows its edge down until it is back in place; the edge alone goes on to the ledge. */
export const liftFor = (pose: PagePose, gap: number) => Math.max(0, pose.hem - gap);

/** Under the pull. `up` is how far he has popped, 0...1. */
export function pulling(lift: number, up: number, gap: number, still: boolean): PagePose {
  const k = out(up);
  const tips = still ? 0 : 0.34 * unit((lift - LIFT.ears) / (LIFT.arm - LIFT.ears));
  return { ...REST, hem: hemFor(lift, gap), rise: still ? (up > 0 ? 1 : 0) : tips + (1 - tips) * k, look: [0, -1], spin: k, turn: unit(lift / LIFT.arm) * 0.75, fade: still ? k : 1 };
}

/** `t` seconds after the pull let go at `from`, `up` as he was then. */
export function loading(t: number, from: number, up: number, gap: number, still: boolean): PagePose {
  const k = Math.max(out(up), out(t / TIME.pop));
  const whole = 0.75 + t;
  const turn = still ? Math.floor(whole * 8) / 8 : whole; // the spokes step round, nothing glides
  const lead = (turn + 0.875) * 2 * Math.PI;
  const blink = t % 1.1;
  return {
    ...REST,
    hem: hemFor(from + (LIFT.hold - from) * out(t / TIME.settle), gap),
    rise: still ? 1 : k,
    face: blink > 0.9 && blink < 1.01 ? 'blink' : 'look',
    look: still ? [1, 0] : [1 + Math.round(Math.cos(lead)), Math.round(Math.sin(lead))],
    spin: k, turn, fade: still ? k : 1,
  };
}

/** `t` seconds after the chat was read again. */
export function finished(t: number, turn: number, gap: number, still: boolean): PagePose {
  const p: PagePose = { ...REST, hem: LIFT.hold + gap, rise: 1, face: t < TIME.startle ? 'look' : 'alert', look: [2, -1], spin: 1, turn, fold: unit(t / TIME.fold), bang: unit((t - 0.08) / 0.08) };
  if (still) {
    const k = out((t - TIME.reachAt) / TIME.settle);
    return { ...p, fold: 1, hem: p.hem * (1 - k), fade: 1 - k };
  }
  // The last tug gathers speed and stops dead on the ledge.
  const shut = unit((t - TIME.shutAt) / (TIME.landAt - TIME.shutAt));
  p.hop = t >= TIME.startle && t < TIME.startle + 0.13 ? 2 : 0;
  p.reach = out((t - TIME.reachAt) / (TIME.tugAt - TIME.reachAt));
  p.hem = t < TIME.lookAt ? p.hem + (LIFT.peek - p.hem) * both((t - TIME.tugAt) / (TIME.lookAt - TIME.tugAt)) : LIFT.peek * (1 - shut * shut);
  p.dip = t < TIME.tugAt ? 2 * p.reach : t < TIME.lookAt ? 6 : 4 * (1 - shut);
  if (t > TIME.lookAt + 0.05 && t < TIME.lookAt + 0.12) p.face = 'blink';
  // His paws are behind the ledge on that same frame, not poking over it.
  p.tuck = unit((t - TIME.landAt) / 0.04 + 1);
  return p;
}

/** The chat could not be read, or the reader took the page back: no fright and no paws. He ducks, and the page shuts. */
export function gaveUp(t: number, from: PagePose, still: boolean): PagePose {
  const k = out(t / TIME.failEnd);
  return {
    ...from,
    hem: from.hem * (1 - k),
    spin: from.spin * unit(1 - t / 0.12),
    face: 'blink',
    fade: still ? from.fade * (1 - k) : from.fade,
    rise: still ? from.rise : from.rise * (1 - k),
    tuck: Math.max(from.tuck, k), // mid-act his paws let go and drop behind the ledge
    bang: 0,
    dip: 0,
  };
}

/**
 * The page's give under the wheel or a finger: it moves less the further it goes, and hardly at all once he is up.
 * A finger runs out of screen; a wheel never does.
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
 * The most a pull grows, in px a millisecond. It takes about a quarter of a second of pushing to get him up however
 * hard the push is, so the flick many people give at the end of a chat only bumps the page.
 */
const WHEEL_SPEED = 1.25;
/** Steps that only shrink, for this many and this long, are a trackpad coasting. */
const COAST = { steps: 7, ms: 50, to: 0.88 } as const;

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
    this.fade = delta > 0 && delta <= before ? [...this.fade.slice(1 - COAST.steps), { delta, at: now }] : [{ delta, at: now }];
    const first = this.fade[0];
    if (this.fade.length === COAST.steps && now - first.at >= COAST.ms && delta < first.delta * COAST.to) {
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
