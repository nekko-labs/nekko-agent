import React from 'react';
import { EASE_OUT } from '../easing.js';
import { CloseIcon } from '../icons.js';
import { reducedMotionQuery } from '../motion.js';
import { tx, useTexts } from '../texts.js';

type Box = { left: number; top: number; width: number; height: number };
const boxOf = (el: Element): Box => el.getBoundingClientRect();
const from = (small: Box, big: Box) => `translate(${small.left - big.left}px, ${small.top - big.top}px) scale(${small.width / big.width}, ${small.height / big.height})`;

/**
 * A playing video that can fill the window without starting over. Moving a frame
 * or a player in the page reloads it, so the stage stays where it is and is lifted
 * into the browser's top layer instead (`popover`), above whatever clips the chat.
 * The space it left keeps its height, so the chat behind doesn't jump.
 */
export function VideoStage({ title, ratio, expanded, onClose, actions, children }: {
  title: string;
  /** Width over height of the picture, for the expanded size. */
  ratio: number;
  expanded: boolean;
  onClose: () => void;
  /** Buttons beside Close while expanded. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  useTexts();
  const slot = React.useRef<HTMLSpanElement>(null);
  const stage = React.useRef<HTMLSpanElement>(null);
  const picture = React.useRef<HTMLSpanElement>(null);
  const close = React.useRef<HTMLButtonElement>(null);
  // `open` follows `expanded`, later on the way out: the picture returns to its place first.
  const [open, setOpen] = React.useState(false);
  const small = React.useRef<Box | null>(null);
  const done = React.useRef(onClose);
  done.current = onClose;

  React.useLayoutEffect(() => {
    if (expanded && !open && picture.current) { small.current = boxOf(picture.current); setOpen(true); }
  }, [expanded, open]);

  React.useLayoutEffect(() => {
    const el = stage.current, pic = picture.current;
    if (!open || !el || !pic) return;
    const trigger = document.activeElement as HTMLElement | null;
    el.setAttribute('popover', 'manual');
    try { el.showPopover?.(); } catch { /* fixed above the chat all the same */ }
    close.current?.focus({ preventScroll: true });
    const still = reducedMotionQuery().matches;
    el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: still ? 150 : 200, easing: EASE_OUT, pseudoElement: '::before' });
    if (small.current && !still) pic.animate?.([{ transform: from(small.current, boxOf(pic)) }, { transform: 'none' }], { duration: 260, easing: EASE_OUT });
    return () => {
      try { el.hidePopover?.(); } catch { /* not in the top layer */ }
      el.removeAttribute('popover');
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  React.useEffect(() => {
    if (!open || expanded) return;
    const el = stage.current, pic = picture.current, home = slot.current;
    const back = pic && home && !reducedMotionQuery().matches
      ? pic.animate?.([{ transform: 'none' }, { transform: from(boxOf(home), boxOf(pic)) }], { duration: 200, easing: EASE_OUT, fill: 'forwards' }) : undefined;
    const fade = el?.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: EASE_OUT, fill: 'forwards', pseudoElement: '::before' });
    const end = setTimeout(() => { back?.cancel(); fade?.cancel(); setOpen(false); }, back ? 200 : 150);
    return () => { clearTimeout(end); back?.cancel(); fade?.cancel(); };
  }, [open, expanded]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = stage.current;
      if (!el) return;
      if (e.key === 'Escape') {
        // Out of the system's full screen first: that is the browser's own Escape.
        if (document.fullscreenElement) return;
        e.preventDefault(); e.stopPropagation(); done.current();
      } else if (e.key === 'Tab') {
        const stops = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], video, iframe')];
        const edge = e.shiftKey ? stops[0] : stops.at(-1);
        if (document.activeElement !== edge && el.contains(document.activeElement)) return;
        e.preventDefault();
        (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
    };
    // Keys pressed inside a site's player stay there, Escape too. Tab leads out of it, and back to Close.
    const onFocus = (e: FocusEvent) => { if (!stage.current?.contains(e.target as Node)) close.current?.focus({ preventScroll: true }); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('focusin', onFocus); };
  }, [open]);

  const shut = (e: React.SyntheticEvent) => { e.stopPropagation(); onClose(); };
  return <span ref={slot} className="video-slot" style={{ '--video-ratio': ratio } as React.CSSProperties}>
    <span ref={stage} className="video-stage" data-expanded={open || undefined} onClick={open ? shut : undefined}
      {...(open ? { role: 'dialog', 'aria-modal': true, 'aria-label': title } : {})}>
      {open && <span className="video-stage-bar" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate text-sm" title={title}>{title}</span>
        {actions}
        <button ref={close} type="button" className="btn btn-outline bg-surface" onClick={shut} data-video-close><CloseIcon className="h-4 w-4" /> {tx('Close')}</button>
      </span>}
      <span ref={picture} className="video-stage-picture" onClick={open ? (e) => e.stopPropagation() : undefined}>{children}</span>
    </span>
  </span>;
}
