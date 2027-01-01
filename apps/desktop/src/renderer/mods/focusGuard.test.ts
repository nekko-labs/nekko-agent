// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameInputReport } from './focusGuard.js';

let guardFocus: typeof import('./focusGuard.js').guardFocus;
let report: FrameInputReport;
let typing: HTMLInputElement;
let a: HTMLIFrameElement;
let b: HTMLIFrameElement;
const stopA = vi.fn();
const offs: (() => void)[] = [];

const settle = () => new Promise((r) => setTimeout(r, 5));
/** What a page does when it calls `focus()`: the element has the focus, and no focus event says so. */
async function takes(frame: HTMLIFrameElement) {
  const quiet = (e: Event) => e.stopImmediatePropagation();
  window.addEventListener('focusin', quiet, true);
  frame.focus();
  window.removeEventListener('focusin', quiet, true);
  window.dispatchEvent(new Event('blur'));
  await settle();
  // Past the pause that lets the focus settle after it was given back.
  await new Promise((r) => setTimeout(r, 110));
}
const watch = (frame: HTMLIFrameElement, onStop = vi.fn(), layout = false) => { offs.push(guardFocus(frame, { layout, onStop })); };

beforeAll(async () => {
  (window as unknown as { nekkoChrome: object }).nekkoChrome = { platform: 'darwin', titleBarHeight: 0, lastFrameInput: async () => report };
  ({ guardFocus } = await import('./focusGuard.js'));
});
beforeEach(() => {
  report = { last: null, assistive: false };
  stopA.mockClear();
  typing = document.body.appendChild(document.createElement('input'));
  a = document.body.appendChild(document.createElement('iframe'));
  b = document.body.appendChild(document.createElement('iframe'));
  a.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  b.getBoundingClientRect = () => new DOMRect(0, 100, 100, 100);
  typing.focus();
});
afterEach(() => { offs.splice(0).forEach((off) => off()); document.body.replaceChildren(); });

describe('a plugin page and the keyboard', () => {
  it('gives the focus back when the person did nothing in the frame', async () => {
    watch(a, stopA);
    await takes(a);
    expect(document.activeElement).toBe(typing);
    expect(stopA).not.toHaveBeenCalled();
  });

  it('stops a page that keeps taking it', async () => {
    watch(a, stopA);
    for (let i = 0; i < 3; i++) await takes(a);
    expect(document.activeElement).toBe(typing);
    expect(stopA).toHaveBeenCalledTimes(1);
  });

  it('leaves it after a press in the frame, and Tab', async () => {
    watch(a, stopA);
    report.last = { kind: 'press', age: 20, x: 10, y: 10 };
    await takes(a);
    expect(document.activeElement).toBe(a);
    typing.focus();
    await settle();
    report.last = { kind: 'tab', age: 20 };
    await takes(a);
    expect(document.activeElement).toBe(a);
  });

  it('is not fooled by a press in the message box, an old one, or one in another panel', async () => {
    watch(a, stopA);
    watch(b);
    typing.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    report.last = { kind: 'press', age: 5, x: 10, y: 300 };
    await takes(a);
    expect(document.activeElement).toBe(typing);
    report.last = { kind: 'press', age: 5_000, x: 10, y: 10 };
    await takes(a);
    expect(document.activeElement).toBe(typing);
    await new Promise((r) => setTimeout(r, 200));
    report.last = { kind: 'press', age: 5, x: 10, y: 150 };
    await takes(a);
    expect(document.activeElement).toBe(typing);
  });

  it('gives it back to the panel the person was typing in', async () => {
    watch(a, stopA);
    watch(b);
    report.last = { kind: 'press', age: 20, x: 10, y: 10 };
    await takes(a);
    report.last = null;
    await takes(b);
    expect(document.activeElement).toBe(a);
  });

  it('sees a second take the page itself is not told about, from main', async () => {
    const onStop = vi.fn();
    watch(a, stopA);
    watch(b, onStop);
    report.last = { kind: 'press', age: 20, x: 10, y: 10 };
    await takes(a);
    report.last = null;
    // The page still names a; main knows b has it.
    report.focused = [...document.querySelectorAll('iframe')].indexOf(b);
    const back = vi.spyOn(a, 'focus');
    await new Promise((r) => setTimeout(r, 300));
    expect(back).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 800));
    expect(onStop).toHaveBeenCalled();
    expect(stopA).not.toHaveBeenCalled();
  });

  it('leaves it where Nekko puts it, and with a screen reader on', async () => {
    watch(a, stopA);
    a.focus();
    await settle();
    expect(document.activeElement).toBe(a);
    typing.focus();
    await settle();
    report.assistive = true;
    await takes(a);
    expect(document.activeElement).toBe(a);
  });

  it('lets a layout focus its own page only while nothing else has the focus', async () => {
    watch(a, stopA, true);
    await takes(a);
    expect(document.activeElement).toBe(typing);
    typing.blur();
    await new Promise((r) => setTimeout(r, 60));
    await takes(a);
    expect(document.activeElement).toBe(a);
  });

  it('a panel gets nothing just because nothing had the focus', async () => {
    typing.blur();
    await new Promise((r) => setTimeout(r, 60));
    watch(a, stopA);
    // jsdom keeps the focus on a frame that is blurred; Chromium lets it go.
    const blur = vi.spyOn(a, 'blur');
    await takes(a);
    expect(blur).toHaveBeenCalledTimes(1);
  });
});
