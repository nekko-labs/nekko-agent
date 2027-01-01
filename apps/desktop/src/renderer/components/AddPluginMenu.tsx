import React from 'react';
import { createPortal } from 'react-dom';
import { usePopover } from './ModeViews.js';
import { msg, tx } from '../texts.js';

export type AddKind = 'folder' | 'git' | 'file';

/** The three ways in besides the catalog, in the design's words (v2 frame 4). */
export const ADD_ITEMS: ReadonlyArray<{ kind: AddKind; label: string; detail: string }> = [
  { kind: 'folder', label: msg('From a folder…'), detail: msg('A plugin on this computer') },
  { kind: 'git', label: msg('From a Git URL…'), detail: msg('A repository on GitHub or elsewhere') },
  { kind: 'file', label: msg('From a file…'), detail: msg('A .nekko or .zip file') },
];

/**
 * The page's one primary: Add plugin, with a menu of the ways in (#4828). A popover per the design
 * system: it fades in and rises 4px. Arrow keys move between the items, Escape closes it and gives
 * the focus back to the button. An item whose bridge function is missing is not passed in.
 */
export function AddPluginMenu({ kinds, busy, onPick }: { kinds: AddKind[]; busy: boolean; onPick: (kind: AddKind) => void }) {
  const pop = usePopover(280, 240);
  const items = ADD_ITEMS.filter((i) => kinds.includes(i.kind));
  if (!items.length) return null;
  const focusItem = (to: 'first' | 'last') => requestAnimationFrame(() => {
    const all = pop.pop.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    (to === 'first' ? all?.[0] : all?.[all.length - 1])?.focus();
  });
  return (
    <>
      <button
        ref={pop.anchor}
        type="button"
        className="btn btn-primary"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={pop.open}
        data-add-plugin
        onClick={() => pop.setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pop.setOpen(true); focusItem(e.key === 'ArrowUp' ? 'last' : 'first'); }
        }}
      >
        {tx('Add plugin')} <span aria-hidden="true">▾</span>
      </button>
      {pop.open && createPortal(
        <div
          ref={pop.pop}
          style={pop.style}
          className="permissions-menu fixed z-[100] p-1"
          role="menu"
          aria-label={tx('Add a plugin')}
          data-add-plugin-menu
          onKeyDown={(e) => {
            if (e.key === 'Tab') { pop.setOpen(false); return; }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
            const at = all.indexOf(document.activeElement as HTMLElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (at + (e.key === 'ArrowUp' ? -1 : 1) + all.length) % all.length;
            all[next]?.focus();
          }}
        >
          {items.map((i, n) => (
            <button
              key={i.kind}
              type="button"
              role="menuitem"
              ref={n === 0 ? (el) => { if (el && !el.dataset.focused) { el.dataset.focused = '1'; el.focus(); } } : undefined}
              className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 focus-visible:bg-surface-2"
              data-add-kind={i.kind}
              onClick={() => { pop.setOpen(false); pop.anchor.current?.focus(); onPick(i.kind); }}
            >
              <span className="block text-xs font-medium text-ink">{tx(i.label)}</span>
              <span className="block text-2xs text-ink-faint">{tx(i.detail)}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
