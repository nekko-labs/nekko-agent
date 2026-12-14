import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CommandWallState } from '../commandWall.js';
import { ScreensControl } from './ScreensControl.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { useStore } from '../store.js';
import { profilesEnabled, profilesOf } from '../profiles.js';
import { ProfileMark } from './profiles/ProfileMark.js';
import { setAgentsView } from '../agentsView.js';

export const LAYOUT_LABEL = { focus: 'Single agent', grid: 'Multi-agent' } as const;
type Props = {
  wall: CommandWallState;
  setWall: (update: (s: CommandWallState) => CommandWallState) => void;
  /** Multi-agent was clicked (even when already on): the board's cue for the zones tour. */
  onPickMultiAgent?: () => void;
  onCustomize?: () => void;
  /** The Agents page shows chats as tabs (#4957): no board layouts to pick from. */
  tabs?: boolean;
};

/** Original layout glyph, shared by the trigger and the illustrated choices. */
export function AgentLayoutIcon({ mode, preview = false }: { mode: 'focus' | 'grid'; preview?: boolean }) {
  return <svg className={preview ? 'wall-view-preview' : 'wall-view-icon'} viewBox="0 0 40 28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <rect className="wall-view-preview__frame" x="1" y="1" width="38" height="26" rx="4" />
    {mode === 'focus' ? <rect className="wall-view-preview__pane" x="5" y="5" width="30" height="18" rx="2" /> : <>
      <rect className="wall-view-preview__pane" x="5" y="5" width="13" height="18" rx="2" />
      <rect className="wall-view-preview__pane" x="22" y="5" width="13" height="7" rx="2" />
      <rect className="wall-view-preview__pane" x="22" y="16" width="13" height="7" rx="2" />
    </>}
  </svg>;
}

export function WallViewOptions({ wall, setWall, onPickMultiAgent, onCustomize, tabs }: Props) {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const snapAvailable = wall.layout.mode === 'grid' && !wall.layout.fixedGrid;
  return <>
    <header className="wall-view-heading"><h2>Workspace view</h2><p>{tabs ? 'Open chats are tabs across the top.' : 'Choose how agents share this window.'}</p></header>
    {tabs && <button type="button" className="view-customize" data-view-show-board onClick={() => { onCustomize?.(); void setAgentsView('board'); }}>Show as a board</button>}
    {!tabs && <fieldset className="wall-view-layout">
      <legend className="sr-only">Agent view</legend>
      <div className="wall-view-choices">
        {(['focus', 'grid'] as const).map((mode, i) => <label key={mode} className="wall-view-choice">
          <input type="radio" name="wall-view-mode" data-view-mode={mode} checked={wall.layout.mode === mode}
            onChange={() => setWall(w => ({ ...w, layout: { ...w.layout, mode } }))}
            onClick={mode === 'grid' ? onPickMultiAgent : undefined} />
          <AgentLayoutIcon mode={mode} preview />
          {/* The illustration already says one pane or several; the shortcut rides the label's line (#2355). */}
          <span className="wall-view-choice__label"><strong>{LAYOUT_LABEL[mode]}</strong><kbd>{mac ? '⌘' : 'Ctrl'}+Shift+{i + 1}</kbd></span>
        </label>)}
      </div>
    </fieldset>}
    {!tabs && <label className="wall-view-snap" aria-disabled={!snapAvailable}>
      <span><strong>Snap to grid</strong><span>{wall.layout.mode === 'focus' ? 'Use Multi-agent to align windows.' : wall.layout.fixedGrid ? 'Fixed grid already aligns windows.' : 'Align dividers as you resize windows.'}</span></span>
      <input type="checkbox" role="switch" data-view-snap checked={!!wall.snap} disabled={!snapAvailable}
        onChange={() => setWall(w => ({ ...w, snap: !w.snap }))} />
    </label>}
    <WallProfileView wall={wall} setWall={setWall} />
    <ScreensControl mode={wall.layout.mode} embedded />
    <div className="view-experience">
      <p className="view-experience__example">Choose which parts of a chat show in <button type="button" className="text-accent hover:underline" data-view-what-shows onClick={() => { onCustomize?.(); openSettingsGroup('what-shows'); }}>What shows</button>.</p>
    </div>
    <button type="button" className="view-customize" onClick={() => { onCustomize?.(); openSettingsGroup('customize'); }}>Customize <span aria-hidden="true">↗</span></button>
  </>;
}

/**
 * Profiles, slice 2: which profiles' windows the wall shows. All profiles
 * (mixed, the default), Grouped (a section per profile) or one profile. Only
 * with profiles on and more than one of them; it never changes the active profile.
 */
export function WallProfileView({ wall, setWall }: Pick<Props, 'wall' | 'setWall'>) {
  const settings = useStore((s) => s.settings);
  const profiles = profilesEnabled(settings) ? profilesOf(settings) : [];
  if (profiles.length < 2) return null;
  const current = wall.profileView === 'grouped' || profiles.some((p) => p.id === wall.profileView) ? wall.profileView! : 'all';
  const one = profiles.find((p) => p.id === current);
  const hint = current === 'grouped' ? "Each profile's agents side by side, in a section of their own."
    : one ? `Only ${one.name}'s agents. New agents here go to ${one.name}.` : 'Agents from every profile, mixed.';
  const choice = (value: string, label: React.ReactNode, name: string) => (
    <label key={value} className="wall-view-profile-choice">
      <input type="radio" name="wall-profile-view" className="sr-only" data-profile-view={value} checked={current === value}
        onChange={() => setWall((w) => ({ ...w, profileView: value }))} aria-label={name} />
      {label}
    </label>
  );
  return <fieldset className="wall-view-profiles" data-wall-profile-view>
    <legend className="wall-view-profiles__legend"><strong>Profiles</strong><span>{hint}</span></legend>
    <div className="wall-view-profile-choices">
      {choice('all', 'All profiles', 'All profiles')}
      {choice('grouped', 'Grouped', 'Grouped by profile')}
      {profiles.map((p) => choice(p.id, <><ProfileMark profile={p} size={14} bare title="" /><span dir="auto">{p.name}</span></>, `Only ${p.name}`))}
    </div>
  </fieldset>;
}

/** One viewport-bounded popover, including screen controls rather than a nested menu. */
export function WallViewMenu(props: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect(), p = pop.current?.getBoundingClientRect();
      if (a && p) setPos({ left: Math.max(8, Math.min(a.right - p.width, innerWidth - p.width - 8)), top: Math.max(8, Math.min(a.bottom + 6, innerHeight - p.height - 8)) });
    };
    place();
    const observer = new ResizeObserver(place);
    if (pop.current) observer.observe(pop.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!anchor.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [open]);
  return <>
    <button ref={anchor} type="button" className="wall-view-trigger" data-wall-view-toggle aria-haspopup="dialog" aria-expanded={open} title={props.tabs ? 'View: Tabs' : `View: ${LAYOUT_LABEL[props.wall.layout.mode]}`}
      onClick={() => setOpen(v => !v)} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true); requestAnimationFrame(() => pop.current?.querySelector<HTMLInputElement>('input:checked')?.focus()); } }}>
      <AgentLayoutIcon mode={props.wall.layout.mode} />
      View <svg className="wall-view-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
    </button>
    {open && createPortal(<div ref={pop} role="dialog" aria-label="View" data-wall-view-menu className="wall-view-menu" style={pos}
      onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && !anchor.current?.contains(e.relatedTarget)) setOpen(false); }}>
      <WallViewOptions {...props} onCustomize={() => setOpen(false)} onPickMultiAgent={props.onPickMultiAgent && (() => {
        // The zones tour is about to open in the board: get the menu out of its way.
        if (props.wall.zones && !props.wall.zonesIntro) setOpen(false);
        props.onPickMultiAgent?.();
      })} />
    </div>, document.body)}
  </>;
}
