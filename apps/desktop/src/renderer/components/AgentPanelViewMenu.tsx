import './agentPanelViewMenu.css';
import { useStore } from '../store.js';
import { useShown } from '../simpleMode.js';
import { syncedHomes } from '../syncedComputers.js';
import { profilesEnabled, profilesOf } from '../profiles.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BranchIcon, CheckIcon, ChevronIcon, RobotIcon } from '../icons.js';
import { StatusIcon } from './WorkspaceCard.js';
import { PrStatusIcon } from './SessionPrChip.js';
import { ProviderMark } from './providers/ProviderMark.js';
import { fillTone } from './contextTone.js';
import {
  DEFAULT_AGENT_PANEL_VIEW, GROUP_BY_LABELS, SORT_BY_LABELS, isDefaultView, withSort,
  type AgentGroupBy, type AgentPanelView, type AgentSortBy,
} from '../views/agentPanelView.js';

type Sub = 'group' | 'sort' | 'show';

const MENU_W = 236;
const SUB_W = 210;

/**
 * The Agents panel's view menu: what the cards are grouped by, the order they
 * are in, and what is shown. Each top row names its current choice and opens a
 * submenu beside it on hover, a click or the right arrow, so the whole panel
 * can be rearranged without the menu closing between choices.
 *
 * Opened from the panel's sliders button, or by right-clicking a group header.
 */
export function AgentPanelViewMenu({ x, y, view, onChange, onClose }: {
  x: number;
  y: number;
  view: AgentPanelView;
  onChange: (next: AgentPanelView) => void;
  onClose: () => void;
}) {
  // A connected computer, or a chat here that is another computer's through Nekko Cloud (#3143).
  const hasComputers = useShown('computers', { computers: useStore((s) => s.computers.length > 0 || syncedHomes(s.sessions).length > 0) });
  // Profiles, slice 2: group the cards by profile once there is more than one.
  const hasProfiles = useStore((s) => profilesEnabled(s.settings) && profilesOf(s.settings).length > 1);
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Partial<Record<Sub, HTMLButtonElement | null>>>({});
  const [sub, setSub] = useState<Sub | null>(null);
  const [subPos, setSubPos] = useState<{ top: number; left: number } | null>(null);
  const closeTimer = useRef(0);

  useEffect(() => {
    ref.current?.focus();
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !subRef.current?.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      // Escape backs out of a submenu first, then closes the menu.
      if (subRef.current) setSub(null);
      else onClose();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      window.clearTimeout(closeTimer.current);
    };
  }, [onClose]);

  // A submenu opens to the right of its row, or to the left when the window
  // has no room there, and never runs off the bottom.
  useLayoutEffect(() => {
    const row = sub ? rowRefs.current[sub] : null;
    if (!row) { setSubPos(null); return; }
    const r = row.getBoundingClientRect();
    const h = subRef.current?.offsetHeight ?? 180;
    const width = Math.min(sub === 'show' ? 470 : SUB_W, window.innerWidth - 16);
    const right = r.right + 6;
    const left = right + width > window.innerWidth - 8 ? Math.max(8, r.left - width - 6) : right;
    setSubPos({ left, top: Math.max(8, Math.min(r.top - 6, window.innerHeight - h - 8)) });
  }, [sub]);

  const openSub = (next: Sub) => { window.clearTimeout(closeTimer.current); setSub(next); };
  // Leaving a row starts a short grace period, so the diagonal to the submenu
  // is crossable without it closing under the pointer.
  const closeSubSoon = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setSub(null), 240);
  };
  const keepSub = () => window.clearTimeout(closeTimer.current);
  const focusSub = () => requestAnimationFrame(() => subRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus());

  const left = Math.max(8, Math.min(x, window.innerWidth - MENU_W - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - 220));

  const topRow = (id: Sub, label: string, value?: string) => (
    <button
      ref={(el) => { rowRefs.current[id] = el; }}
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={sub === id}
      data-view-menu-row={id}
      className={`flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-sm ${sub === id ? 'bg-surface-2 text-ink' : 'text-ink-soft hover:bg-surface-2 hover:text-ink'}`}
      onMouseEnter={() => openSub(id)}
      onMouseLeave={closeSubSoon}
      onClick={() => { openSub(id); focusSub(); }}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); openSub(id); focusSub(); } }}
    >
      <span className="flex-1">{label}</span>
      {value && <span className="truncate text-xs text-ink-faint">{value}</span>}
      <ChevronIcon className="h-3 w-3 shrink-0 text-ink-faint" />
    </button>
  );

  const set = (patch: Partial<AgentPanelView>) => onChange({ ...view, ...patch });

  return createPortal(
    <>
      <div
        ref={ref}
        role="menu"
        aria-label="Agent panel view"
        tabIndex={-1}
        data-agent-view-menu
        className="context-menu card fixed z-[1000] p-2 shadow-(--shadow-float) outline-hidden"
        style={{ left, top, width: MENU_W }}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
          const i = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
        }}
      >
        {topRow('group', 'Group by', GROUP_BY_LABELS[view.groupBy])}
        {topRow('sort', 'Sort by', SORT_BY_LABELS[view.sortBy])}
        {topRow('show', 'Show')}
        <div className="mx-2 my-1 h-px bg-line" role="separator" />
        <button
          role="menuitem"
          disabled={isDefaultView(view)}
          className="block w-full rounded-lg px-3 py-1 text-left text-sm text-ink-soft hover:bg-surface-2 hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          onMouseEnter={() => setSub(null)}
          onClick={() => onChange(DEFAULT_AGENT_PANEL_VIEW)}
        >
          Reset to defaults
        </button>
      </div>
      {sub && (
        <div
          ref={subRef}
          role="menu"
          aria-label={sub === 'group' ? 'Group by' : sub === 'sort' ? 'Sort by' : 'Show'}
          data-agent-view-submenu={sub}
          className="context-menu card fixed z-[1001] max-h-[calc(100vh-16px)] overflow-y-auto p-2 shadow-(--shadow-float)"
          style={{ width: Math.min(sub === 'show' ? 470 : SUB_W, window.innerWidth - 16), left: subPos?.left ?? -9999, top: subPos?.top ?? -9999 }}
          onMouseEnter={keepSub}
          onMouseLeave={closeSubSoon}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); setSub(null); rowRefs.current[sub]?.focus(); return; }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const items = [...(subRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
            const i = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
          }}
        >
          {sub === 'group' && <>
            {(['status', 'project', 'date', ...(hasComputers ? ['computer'] : []), ...(hasProfiles ? ['profile'] : [])] as AgentGroupBy[]).map((g) => (
              <Choice key={g} checked={view.groupBy === g} onClick={() => set({ groupBy: g })}>{GROUP_BY_LABELS[g]}</Choice>
            ))}
            <Divider />
            <Choice checked={view.groupBy === 'none'} onClick={() => set({ groupBy: 'none' })}>None</Choice>
          </>}
          {sub === 'sort' && <>
            {(['manual', 'updated', 'created', 'name'] as AgentSortBy[]).map((s) => (
              <Choice key={s} checked={view.sortBy === s} onClick={() => onChange(withSort(view, s))}
                title={s === 'manual' ? 'The order you dragged cards into, newest first for the rest' : undefined}>
                {SORT_BY_LABELS[s]}
              </Choice>
            ))}
            <Divider />
            {/* Manual order has no direction: it is whatever you dragged. */}
            <Choice checked={view.sortBy !== 'manual' && view.direction === 'desc'} disabled={view.sortBy === 'manual'} onClick={() => set({ direction: 'desc' })}>Descending</Choice>
            <Choice checked={view.sortBy !== 'manual' && view.direction === 'asc'} disabled={view.sortBy === 'manual'} onClick={() => set({ direction: 'asc' })}>Ascending</Choice>
          </>}
          {sub === 'show' && <div className="agent-show-columns"><section aria-label="Show in the panel"><h3 className="agent-show-heading">Show</h3>
            <Choice toggle checked={view.showMetadata} onClick={() => set({ showMetadata: !view.showMetadata })}
              title="The model, context, git and sub-agent lines under each card">Metadata</Choice>
            {hasComputers && <Choice toggle checked={view.showComputer} onClick={() => set({ showComputer: !view.showComputer })}
              title="Which computer a card's agent runs on, or a synced chat belongs to">Computer</Choice>}
            {hasComputers && <Choice toggle checked={view.showComputerIcons} onClick={() => set({ showComputerIcons: !view.showComputerIcons })}
              title="A computer's icon, when it has one">Computer icons</Choice>}
            <Divider />
            <Choice toggle checked={view.clusterChatGroups} onClick={() => set({ clusterChatGroups: !view.clusterChatGroups })}
              title="Keep chats of the same chat group together under a heading">Cluster by chat group</Choice>
             <Choice toggle checked={view.collapseDoneSubagents} onClick={() => set({ collapseDoneSubagents: !view.collapseDoneSubagents })}
               title="Show only the subagent count for Done chats you aren't viewing">Collapse Done subagents</Choice>
            <Choice toggle checked={view.showAutomations} onClick={() => set({ showAutomations: !view.showAutomations })}
              title="Chats an automation started">Automations</Choice>
            <Choice toggle checked={view.showEmptyGroups} onClick={() => set({ showEmptyGroups: !view.showEmptyGroups })}
              title="Groups with no active agents">Empty groups</Choice>
            </section><section aria-label="Card details"><h3 className="agent-show-heading">Card details</h3>
              <p className="agent-show-hint">Click a dotted area to show or hide it.</p>
              <AgentCardPreview view={view} onChange={onChange} />
            </section></div>}
        </div>
      )}
    </>,
    document.body,
  );
}

function Divider() {
  return <div className="mx-2 my-1 h-px bg-line" role="separator" />;
}

/** A submenu row with its check on the right, as a radio choice or a toggle. */
function Choice({ checked, toggle = false, disabled = false, title, onClick, children }: {
  checked: boolean;
  toggle?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      role={toggle ? 'menuitemcheckbox' : 'menuitemradio'}
      aria-checked={checked}
      disabled={disabled}
      title={title}
      className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-sm text-ink-soft hover:bg-surface-2 hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
      onClick={onClick}
    >
      <span className="flex-1">{children}</span>
      <CheckIcon className={`h-3.5 w-3.5 shrink-0 text-accent ${checked ? '' : 'invisible'}`} />
    </button>
  );
}

type CardDetailKey = 'showModel' | 'showContext' | 'showPullRequests' | 'showGit' | 'showSubagents' | 'showWindows' | 'showUpdated';

export const CARD_DETAIL_OPTIONS = [
  ['showModel', 'Model', 'Opus 5.5'],
  ['showContext', 'Context window', '24k/128k'],
  ['showPullRequests', 'Pull requests', '#42'],
  ['showGit', 'Git branch', 'feature/new-design'],
  ['showSubagents', 'Sub-agent count', '2 sub-agents'],
  ['showWindows', 'Window count', '3 windows'],
  ['showUpdated', 'Last reply time', '2 mins ago'],
] as const satisfies readonly (readonly [CardDetailKey, string, string])[];

/**
 * A synthetic agent card, laid out like a real one in the panel (`WorkspaceCard`):
 * title and reply time, then the model and context line, the branch, and the
 * sub-agent line with the PR chip at its end. Each detail sits in its own dotted
 * box that toggles it. A hidden detail keeps its box, named, so it can come back.
 * Never a user's chat or repository.
 */
export function AgentCardPreview({ view, onChange }: { view: AgentPanelView; onChange: (next: AgentPanelView) => void }) {
  const detail = (key: CardDetailKey, shown: React.ReactNode, opts: { tone?: string; grow?: boolean; end?: boolean } = {}) => {
    const [, label] = CARD_DETAIL_OPTIONS.find(([k]) => k === key)!;
    const metadata = key !== 'showUpdated' && key !== 'showPullRequests';
    const checked = view[key] && (!metadata || view.showMetadata);
    return <button type="button" role="menuitemcheckbox" aria-label={label} aria-checked={checked}
      title={checked ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
      className={`agent-card-preview__detail${opts.grow ? ' agent-card-preview__detail--grow' : ''}${opts.end ? ' agent-card-preview__detail--end' : ''}`} data-detail={key}
      style={checked && opts.tone ? { color: opts.tone } : undefined}
      onClick={() => onChange({ ...view, [key]: !checked, ...(!checked && metadata ? { showMetadata: true } : {}) })}>
      {checked ? shown : <><span aria-hidden="true">+</span><span className="truncate">{label}</span></>}
    </button>;
  };
  const sample = (key: CardDetailKey) => CARD_DETAIL_OPTIONS.find(([k]) => k === key)![2];
  return <div className="agent-card-preview" aria-label="Sample card">
    <div className="agent-card-preview__line agent-card-preview__heading">
      <StatusIcon status="idle" />
      <span className="agent-card-preview__title">Polish the app layout</span>
      {detail('showUpdated', <time className="tabular-nums">{sample('showUpdated')}</time>)}
    </div>
    <div className="agent-card-preview__line">
      {detail('showModel', <><ProviderMark kind="anthropic" inline /><span className="truncate">{sample('showModel')}</span></>, { tone: 'var(--accent-2)', grow: true })}
      {detail('showContext', <span className="tabular-nums">{sample('showContext')}</span>, { tone: fillTone(19) })}
    </div>
    <div className="agent-card-preview__line">
      {detail('showGit', <><BranchIcon className="h-2.5 w-2.5 shrink-0" /><span className="truncate">{sample('showGit')}</span></>, { tone: 'var(--accent)', grow: true })}
    </div>
    <div className="agent-card-preview__line">
      {detail('showSubagents', <><RobotIcon className="h-2.5 w-2.5 shrink-0" /><span>{sample('showSubagents')}</span></>, { tone: 'var(--accent-2)' })}
      {detail('showWindows', <span>{sample('showWindows')}</span>)}
      {detail('showPullRequests', <span className="agent-card-preview__pr"><PrStatusIcon status="open" className="h-3 w-3" />{sample('showPullRequests')}</span>, { tone: 'var(--success)', end: true })}
    </div>
  </div>;
}
