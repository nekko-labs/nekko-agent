import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { NekkoAvatar } from './Mascot.js';
import { LayoutIcon, PhotoIcon, PlusIcon, TerminalIcon } from '../icons.js';
import { SHORTCUTS } from '../shortcuts.js';
import { msg, tx, useTexts } from '../texts.js';

export type CreateKind = 'chat' | 'image' | 'video' | 'terminal';
/** Shared by the plus menu and empty zones. The existing media shortcut opens Photo. */
export const CREATE_OPTIONS = [
  ['chat', msg('Agent'), <NekkoAvatar size={16} stationary eyes={false} />, SHORTCUTS.newAgent],
  ['image', msg('Photo'), <PhotoIcon className="h-4 w-4" />, SHORTCUTS.newMedia],
  ['video', msg('Video'), <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="5" width="18" height="14" rx="4" /><path d="m10 9 5 3-5 3Z" /></svg>, null],
  ['terminal', msg('Terminal'), <TerminalIcon className="h-4 w-4" />, SHORTCUTS.newTerminal],
] as const;
export function CreateMenuRows({ onCreate, children }: { onCreate: (kind: CreateKind) => void; /** More rows after the kinds (the Agents panel adds New group). */ children?: React.ReactNode }) {
  return <>{CREATE_OPTIONS.map(([kind, name, icon, shortcut]) => ({ kind, label: tx(name), icon, shortcut })).map(({ kind, label, icon, shortcut }) => <button key={kind} type="button" className="create-row flex w-full items-center gap-2 rounded-md px-2 py-1 text-left" aria-label={label} data-create-kind={kind} title={shortcut ? `${label} (${shortcut.label})` : label} onClick={() => onCreate(kind)}>
    <span className="create-tile">{icon}</span>
    <span className="min-w-0 flex-1 text-sm font-medium leading-snug">{label}</span>
    {shortcut && <kbd className="kbd shrink-0">{shortcut.label}</kbd>}
  </button>)}{children}</>;
}

/** A row of the create menu that is not a kind of window: the same look as the kinds. */
export function CreateRow({ label, icon, onClick, ...rest }: { label: string; icon: React.ReactNode; onClick: () => void } & Record<`data-${string}`, string | undefined>) {
  return <button type="button" className="create-row flex w-full items-center gap-2 rounded-md px-2 py-1 text-left" aria-label={label} onClick={onClick} {...rest}>
    <span className="create-tile">{icon}</span>
    <span className="min-w-0 flex-1 text-sm font-medium leading-snug">{label}</span>
  </button>;
}

/** Hover menu with a grace period to cross the portal gap, also operable by keyboard. */
/** A row a plugin adds to the menu: one of its panels (#4333). */
export interface PluginCreateRow { id: string; label: string; plugin: string }

export function CreateMenu({ onCreate, onAddZone, anchorRef, plugins = [], onAddPlugin }: { onCreate: (kind: CreateKind) => void; onAddZone?: () => void; anchorRef?: React.RefObject<HTMLButtonElement | null>; plugins?: PluginCreateRow[]; onAddPlugin?: (id: string) => void }) {
  useTexts();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const ownAnchor = useRef<HTMLButtonElement>(null);
  const anchor = anchorRef ?? ownAnchor;
  const pop = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  const close = () => { cancel(); setOpen(false); };
  const show = () => { cancel(); setOpen(true); };
  const leave = () => { cancel(); timer.current = setTimeout(close, 180); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const p = pop.current?.getBoundingClientRect();
      if (a && p) setPos({ left: Math.max(8, Math.min(a.right - p.width, window.innerWidth - p.width - 8)), top: Math.max(8, Math.min(a.bottom + 6, window.innerHeight - p.height - 8)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!anchor.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [open]);
  return <>
    <button ref={anchor} type="button" className="btn btn-ghost agent-panel-plus px-2 py-1" aria-label={tx('Create new')} aria-haspopup="dialog" aria-expanded={open} data-wall-create-toggle onMouseEnter={show} onMouseLeave={leave} onClick={show} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); requestAnimationFrame(() => pop.current?.querySelector('button')?.focus()); } }}><PlusIcon className="h-[22px] w-[22px]" /></button>
    {open && createPortal(<div ref={pop} role="dialog" aria-label={tx('Create new')} data-wall-create-menu className="create-menu card fixed z-[1000] w-max p-1 shadow-(--shadow-float)" style={pos} onMouseEnter={cancel} onMouseLeave={leave} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}><CreateMenuRows onCreate={kind => { close(); onCreate(kind); }} />
      {onAddZone && <button type="button" className="create-row flex w-full items-center gap-2 rounded-md px-2 py-1 text-left" aria-label={tx('Add agent zone')} onClick={() => { close(); onAddZone(); }}>
        <span className="create-tile"><LayoutIcon className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1 text-sm font-medium leading-snug">{tx('Add agent zone')}</span>
      </button>}
      {onAddPlugin && plugins.length > 0 && <div role="group" aria-label={tx('From plugins')} data-create-plugins>
        <div className="px-2 pb-0.5 pt-1.5 text-xs text-ink-faint">{tx('From plugins')}</div>
        {plugins.map((p) => <button key={p.id} type="button" className="create-row flex w-full items-center gap-2 rounded-md px-2 py-1 text-left" aria-label={tx('{label} (from {plugin})', { label: p.label, plugin: p.plugin })} title={tx('From {plugin}', { plugin: p.plugin })} data-create-plugin={p.id} onClick={() => { close(); onAddPlugin(p.id); }}>
          <span className="create-tile"><LayoutIcon className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1 text-sm font-medium leading-snug">{p.label}</span>
        </button>)}
      </div>}
    </div>, document.body)}
  </>;
}
