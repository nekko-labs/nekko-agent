import { windowChrome } from '../chrome.js';

/*
 * A plugin's page gets the keyboard only when the person gives it (spec
 * platform/plugins). Nothing in a sandboxed frame stops its page from calling
 * `focus()`, and then what the person types in the message box would go to it.
 *
 * The page can't be told apart by looking at the focus alone, so the main
 * process says when the mouse was last pressed or Tab was last typed anywhere
 * in the window, frames included. A frame that has the focus without either
 * gives it back. One that keeps taking it is stopped.
 */

/** The person's last press or Tab, as main saw it. `x` and `y` are in the page's own pixels. */
export interface FrameInput { kind: 'press' | 'tab'; age: number; x?: number; y?: number }
/**
 * `assistive`: a screen reader or the like is on, and it moves the focus without either.
 * `focused`: which of `window.frames` has the focus, -1 for the page itself.
 */
export interface FrameInputReport { last: FrameInput | null; assistive: boolean; focused?: number }

/** How old a press or a Tab may be to explain a frame getting the focus. */
const RECENT_MS = 1_000;
/** A press main saw and the page saw too is the same one when they are this close. */
const SAME_PRESS_MS = 150;
/** Longer than a click keeps a page "activated" in Chromium. */
const ACTIVATION_MS = 6_000;
/** This many takes within this long, and the frame is stopped. */
const TAKES = 3;
const TAKES_MS = 10_000;
const SETTLE_MS = 100;

interface Guarded { onStop: () => void; layout: boolean; takes: number[] }

const frames = new Map<HTMLIFrameElement, Guarded>();
let holder: Element | null = null;
let ownPress = -Infinity;
let ownInput = -Infinity;
let ownTab = -Infinity;
/** The frame Nekko itself put the focus on: only that fires a focus event on the element. */
let given: { frame: Element; at: number } | null = null;
let checking = false;
/** Until then the focus is on its way back, and main may still name the frame that took it. */
let quietUntil = -Infinity;
let stopListening: (() => void) | null = null;

const now = () => performance.now();
const within = (x: number, y: number, r: DOMRect) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;

/** Whether the person gave `frame` the focus. */
function asked(frame: HTMLIFrameElement, before: Element | null, { last, assistive }: FrameInputReport): boolean {
  const t = now();
  if (assistive) return true;
  if (given?.frame === frame && t - given.at < RECENT_MS) return true;
  if (t - ownTab < RECENT_MS || (last?.kind === 'tab' && last.age < RECENT_MS)) return true;
  if (last?.kind === 'press' && last.age < RECENT_MS && Math.abs(t - last.age - ownPress) > SAME_PRESS_MS) {
    // Pressed in some frame: not this one's click when it was plainly in another.
    return ![...frames.keys()].some((f) => f !== frame && last.x !== undefined && last.y !== undefined && within(last.x, last.y, f.getBoundingClientRect()));
  }
  // A finger's tap is no mouse press. It activates the window, and when nothing was done outside the frames it was in one.
  return !(before instanceof HTMLIFrameElement) && t - ownInput > ACTIVATION_MS && navigator.userActivation?.isActive === true;
}

function giveBack(before: Element | null) {
  // This page may still think the frame before has the focus, and then focusing it does nothing.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
  quietUntil = now() + SETTLE_MS;
}

/** The frame that has the focus. Between two frames `document.activeElement` can keep naming the old one, so main's word goes first. */
function focusedFrame(active: HTMLIFrameElement, index: number | undefined): HTMLIFrameElement {
  const win = index === undefined || index < 0 ? undefined : window.frames[index];
  return (win && [...frames.keys()].find((f) => f.contentWindow === win)) ?? active;
}

async function check() {
  if (checking || now() < quietUntil) return;
  // Taking the focus from this page always shows here; only then is main asked.
  if (!(document.activeElement instanceof HTMLIFrameElement)) { holder = document.activeElement; return; }
  checking = true;
  try {
    const report = await windowChrome?.lastFrameInput?.().catch(() => null);
    const active = document.activeElement;
    if (!(active instanceof HTMLIFrameElement)) { holder = active; return; }
    // A preload older than this page can't say: leave the focus alone.
    if (!report) { holder = active; return; }
    const frame = focusedFrame(active, report.focused);
    if (frame === holder) return;
    const guarded = frames.get(frame);
    const before = holder;
    // A layout is the page itself: with nothing else focused, it may put the cursor in its own message box.
    const free = !!guarded?.layout && (!before || before === document.body || !before.isConnected);
    if (!guarded || free || asked(frame, before, report)) { holder = frame; return; }
    giveBack(before);
    const t = now();
    guarded.takes = [...guarded.takes.filter((at) => t - at < TAKES_MS), t];
    if (guarded.takes.length >= TAKES) guarded.onStop();
  } finally {
    checking = false;
  }
}

function listen(): () => void {
  holder = document.activeElement;
  const press = () => { ownPress = now(); ownInput = ownPress; };
  const key = (e: KeyboardEvent) => { ownInput = now(); if (e.key === 'Tab') ownTab = ownInput; };
  const focus = (e: FocusEvent) => {
    if (e.target instanceof HTMLIFrameElement) given = { frame: e.target, at: now() };
    void check();
  };
  const blur = () => void check();
  // Left for nothing, or on its way to a frame: the wait tells which.
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const left = () => { clearTimeout(leaving); leaving = setTimeout(blur, 30); };
  window.addEventListener('pointerdown', press, true);
  window.addEventListener('keydown', key, true);
  document.addEventListener('focusin', focus);
  document.addEventListener('focusout', left);
  // The window blurs when a frame takes the focus from the page. From one frame to another nothing says so here: look.
  window.addEventListener('blur', blur);
  const timer = setInterval(blur, 250);
  return () => {
    window.removeEventListener('pointerdown', press, true);
    window.removeEventListener('keydown', key, true);
    document.removeEventListener('focusin', focus);
    document.removeEventListener('focusout', left);
    clearTimeout(leaving);
    window.removeEventListener('blur', blur);
    clearInterval(timer);
    holder = null;
    given = null;
    quietUntil = -Infinity;
  };
}

/** Watches one plugin frame until the returned function is called. `onStop` runs when it keeps taking the focus. */
export function guardFocus(frame: HTMLIFrameElement, opts: { layout: boolean; onStop: () => void }): () => void {
  frames.set(frame, { ...opts, takes: [] });
  stopListening ??= listen();
  return () => {
    frames.delete(frame);
    if (holder === frame) holder = document.body;
    if (!frames.size) { stopListening?.(); stopListening = null; }
  };
}
