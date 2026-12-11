import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './pillList.css';
import { CloseIcon } from '../icons.js';
import { useFloatingMenu } from './floatingMenu.js';

/** Pills shown before the rest fold into a "+N" counter. */
export const PILL_LIMIT = 3;

export interface PillItem {
  id: string;
  label: string;
  /** Hover text for the pill. */
  title?: string;
}

/** The pills to show and the ones folded into the counter. */
export function splitPills<T>(items: readonly T[], limit = PILL_LIMIT): { shown: T[]; rest: T[] } {
  return { shown: items.slice(0, limit), rest: items.slice(limit) };
}

const CLOSE_DELAY_MS = 150;

/**
 * Removable pills, the first three in a row and a "+N" counter for the rest.
 * Hovering (or focusing, or clicking) the counter opens a popover that lists
 * the rest, each with an X to remove it. Used for the skills on a prompt and
 * for a chat's saved skills and prompts.
 *
 * `prefix` is shown before each label (the "/" of a skill). Removing the last
 * folded item closes the popover, and the counter goes with it.
 */
export function PillList({ items, onRemove, prefix, noun, limit = PILL_LIMIT, className = '' }: {
  items: readonly PillItem[];
  onRemove: (id: string) => void;
  prefix?: string;
  /** What the items are, for labels: "skill", "prompt". */
  noun: string;
  limit?: number;
  className?: string;
}) {
  const { shown, rest } = splitPills(items, limit);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  // Opened with Enter or Space: focus moves into the popover so its X buttons can be reached.
  const focusIn = useRef(false);
  const visible = open && rest.length > 0;
  const style = useFloatingMenu(visible, anchor, 240, 280);
  const cancelClose = () => window.clearTimeout(timer.current);
  const scheduleClose = () => {
    cancelClose();
    // A pointer leaving never closes it under the keyboard's focus.
    timer.current = window.setTimeout(() => { if (!pop.current?.contains(document.activeElement)) setOpen(false); }, CLOSE_DELAY_MS);
  };
  /** Focus left the counter or the popover for somewhere outside both. */
  const leave = (e: React.FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && (pop.current?.contains(to) || anchor.current?.contains(to))) return;
    scheduleClose();
  };
  // Focus handed back to the counter after Escape must not reopen the popover.
  const returning = useRef(false);
  const show = () => {
    if (returning.current) { returning.current = false; return; }
    cancelClose();
    setOpen(true);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (visible && focusIn.current) pop.current?.querySelector<HTMLElement>('button')?.focus();
    focusIn.current = false;
  }, [visible]);

  const pill = (item: PillItem) => (
    <span key={item.id} className="skill-pill pill-list-pill text-xs" title={item.title} data-pill={item.id}>
      {prefix && <span className="skill-pill-slash">{prefix}</span>}
      <span className="pill-list-label">{item.label}</span>
      <button type="button" className="pill-list-x" title={`Remove ${noun}`} aria-label={`Remove ${item.label}`} onClick={() => onRemove(item.id)}>
        <CloseIcon className="h-3 w-3" />
      </button>
    </span>
  );

  return (
    <div className={`pill-list ${className}`} data-pill-list>
      {shown.map(pill)}
      {rest.length > 0 && (
        <button
          ref={anchor}
          type="button"
          className="pill-list-more"
          data-pill-overflow
          aria-haspopup="true"
          aria-expanded={visible}
          aria-label={`${rest.length} more ${noun}${rest.length === 1 ? '' : 's'}`}
          onMouseEnter={show}
          onMouseLeave={scheduleClose}
          onFocus={show}
          onBlur={leave}
          // Open only: hover and focus already opened it by the time a click lands.
          onClick={show}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && visible) { e.stopPropagation(); setOpen(false); }
            else if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              cancelClose();
              focusIn.current = true;
              if (visible) pop.current?.querySelector<HTMLElement>('button')?.focus(); else setOpen(true);
            }
          }}
        >
          +{rest.length}
        </button>
      )}
      {visible && createPortal(
        <div
          ref={pop}
          className="pill-list-pop card shadow-(--shadow-float)"
          style={style}
          role="dialog"
          aria-label={`More ${noun}s`}
          data-pill-popover
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onBlur={leave}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); returning.current = true; anchor.current?.focus(); returning.current = false; } }}
        >
          {rest.map((item) => (
            <div key={item.id} className="pill-list-pop-row" data-pill-overflow-item={item.id} title={item.title}>
              <span className="min-w-0 flex-1 truncate">{prefix}{item.label}</span>
              <button type="button" className="pill-list-pop-x" title={`Remove ${noun}`} aria-label={`Remove ${item.label}`} onClick={() => onRemove(item.id)}>
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
