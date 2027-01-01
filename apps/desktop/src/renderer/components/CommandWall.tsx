import { terminalPresentation } from './terminalActivity.js';
import { computerIdOf, isPluginSurfaceId, officialSurface } from '@nekko-agent/shared';
import { MissingSurface } from './MissingSurface.js';
import { ModFrame } from '../mods/ModFrame.js';
import { ComputerChip } from './ComputerChip.js';
import { syncedComputer } from '../syncedComputers.js';
import { terminalExcerpt } from './terminalExcerpt.js';
import { startExcerptPoll } from './terminalExcerptPoll.js';
import { HOME, applyWallDrop, heldSize, sameTarget, wallDropTargetAt, type Rect, type WallDropTarget } from '../wallDrag.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { PendingInput, SessionSummary, TerminalInfo, WorkspaceFolder } from '@nekko-agent/shared';
import { windowKey } from '../windowKeys.js';
import { BLOCKED_META, LANE_META, sessionLane } from '@nekko-agent/shared';
import {
  allPanes,
  canSplit,
  isSplit,
  removePane,
  resizeSplit,
  splitPane,
  type Direction,
  type PaneKind,
  type WbNode,
  type WbPane,
} from '../layout.js';
import {
  DEFAULT_ASPECT,
  NARROW_ROW_H,
  NARROW_WIDTH,
  addPane,
  addZone,
  clearZone,
  evenTree,
  fillZone,
  openWallPane,
  filterTree,
  leafRects,
  snapFraction,
  splitBoundary,
  wallAgents,
  wallArrangement,
  nextZoneName,
  renameZone,
  setZoneTint,
  wallPane,
  zoneTints,
  ZONE_TINTS,
  profileViewTree,
  type CommandWallState,
  type ZoneSpot,
  autoShape,
} from '../commandWall.js';
import { ProfileMark, profileColor } from './profiles/ProfileMark.js';
import { moveChatsToProfile, profileOfChat, profilesEnabled, profilesOf } from '../profiles.js';
import type { Profile } from '@nekko-agent/shared';
import { AGENT_DRAG_TYPE, isAgentDrag, useAgentDrag, type AgentDrag } from '../agentDrag.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { useStore, type Workspace } from '../store.js';
import { filePanePath } from '../remoteArtifact.js';
import { foldWindow, growWindow, mostOverlapping, outerSide, slideWindow, type Box } from '../wallMotion.js';
import { ChatPane } from './ChatPane.js';
import { WallZoneNewChat } from './WallZoneNewChat.js';
import { saveDraft } from '../composerDrafts.js';
import { FilePane } from './FilePane.js';
import { ExplorerPane } from './ExplorerPane.js';
import { FocusIcon } from '../gentleface-icons.js';
import { agentStatusOfLane, type AgentStatus } from './WorkspaceCard.js';
import { wakeSourcesOf } from '../views/agentPanelView.js';
import { WallMascot, WallNumber } from './WallMascot.js';
import { BrowserPane } from './BrowserPane.js';
import { DiffPane } from './DiffPane.js';


/** Read the owning workspace, never synthesize or persist a second layout. */
export function workspaceCompanions(workspaces: Workspace[], sessionId: string): WbPane[] {
  const workspace = workspaces.find((w) => w.anchor.kind === 'chat' && w.anchor.refId === sessionId)
    ?? workspaces.find((w) => {
      const chats = allPanes(w.root).filter((p) => p.kind === 'chat');
      return w.anchor.kind !== 'chat' && chats.length === 1 && chats[0].refId === sessionId;
    });
  return allPanes(workspace?.root ?? null).filter((p) =>
    p.kind === 'file' || p.kind === 'files' || p.kind === 'browser' || (p.kind === 'diff' && p.refId === sessionId));
}

/** A Files window's title: the folder's own name. */
export function folderLabel(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path || 'Files';
}

/** A Browser window's title: the page's host and port, or Browser before it has one. */
export function browserLabel(url: string): string {
  try { const u = new URL(url); return u.host || 'Browser'; } catch { return 'Browser'; }
}

/** A card shows two lines: the last 8 KB of output holds them. */
const EXCERPT_BYTES = 8 * 1024;

/**
 * A card's last lines of a terminal. Reads only the tail of the output
 * (`EXCERPT_BYTES`, not the whole scrollback), and only while the card is on
 * screen, the window is shown and the terminal runs: a card scrolled away or
 * hidden, or a terminal that exited, makes no request at all.
 */
export function TerminalExcerpt({ terminalId }: { terminalId: string }) {
  const [text, setText] = useState('Reading terminal output…');
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let disposed = false;
    return (() => {
      const stop = startExcerptPoll({
        element: ref.current,
        read: () => window.nekko.terminalSnapshot(terminalId, { maxBytes: EXCERPT_BYTES }).then((snap) => {
          if (!disposed) setText(terminalExcerpt(snap?.buffer ?? ''));
          return !snap || snap.info.running === false;
        }, () => { if (!disposed) setText(tx('Terminal output unavailable')); return false; }),
        onExit: (exited) => window.nekko.onTerminalEvent((e) => { if (e.type === 'exit' && e.terminalId === terminalId) exited(); }),
      });
      return () => { disposed = true; stop(); };
    })();
  }, [terminalId]);
  return <span ref={ref} className="font-mono whitespace-pre-wrap">{text}</span>;
}

/**
 * The drag handle between an agent and its companions. Sets a CSS variable on
 * the companions column while dragging (no React render per pointer move),
 * then saves the share for that chat. Arrow keys nudge it; double-click resets.
 */
function CompanionResizer({ sessionId }: { sessionId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Set on the companions column itself, not the content box: a custom
  // property on the box is inherited by the whole chat beside it, so every
  // drag frame restyled the transcript too.
  const apply = (share: number) => ref.current?.parentElement?.querySelector<HTMLElement>(':scope > .command-wall-companions')?.style.setProperty('--companion-share', `${(share * 100).toFixed(1)}%`);
  useLayoutEffect(() => { apply(readCompanionWidth(sessionId)); }, [sessionId]);
  const [share, setShare] = useState(() => readCompanionWidth(sessionId));
  const commit = (next: number) => { apply(next); setShare(next); saveCompanionWidth(sessionId, next); };
  const onPointerDown = (e: React.PointerEvent) => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    let last = share;
    const move = (ev: PointerEvent) => { last = shareFromPointer(ev.clientX, box.left, box.width); apply(last); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('wall-resizing'); commit(last); };
    document.body.classList.add('wall-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div
      ref={ref}
      className="command-wall-companion-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={tx('Resize companions')}
      aria-valuemin={20}
      aria-valuemax={75}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      title={tx('Drag to resize · double-click to reset')}
      onPointerDown={onPointerDown}
      onDoubleClick={() => commit(COMPANION_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); commit(clampCompanion(share + 0.04)); }
        if (e.key === 'ArrowRight') { e.preventDefault(); commit(clampCompanion(share - 0.04)); }
      }}
    />
  );
}

/** A plugin's panel on the wall: its sandboxed frame while the plugin is on, else the placeholder (#4333). */
function PluginPane({ id }: { id: string }) {
  const surface = useStore((s) => s.pluginSurfaces.find((p) => p.id === id && p.slots.includes('board.pane')));
  return surface ? <ModFrame surface={surface} /> : <MissingSurface id={id} compact />;
}

function CompanionBody({ pane }: { pane: WbPane }) {
  switch (pane.kind) {
    case 'file': return <FilePane path={pane.refId} onMoved={(to) => useStore.getState().retargetPane(pane.id, to)} />;
    case 'files': return <ExplorerPane paneId={pane.id} root={pane.refId} />;
    case 'browser': return <BrowserPane url={pane.refId} />;
    case 'diff': return <DiffPane sessionId={pane.refId} />;
    default: return null;
  }
}
import { COMPACT_HEIGHT, COMPACT_WIDTH, PaneDensityHint } from './agent-console/useElementWidth.js';
import { TerminalPane } from './TerminalPane.js';
import { PANE_DRAG_TYPE, PaneActions, PaneFrame } from './PaneFrame.js';
import { Divider } from './Divider.js';
import { WallEmptyIllustration, ZoneEmptyIllustration } from './WallEmptyIllustration.js';
import { CREATE_OPTIONS } from './CreateMenu.js';
import type { AgentWindowSelection } from './AgentWindowPicker.js';
import { AgentLogsDrawer } from './AgentLogsDrawer.js';
import { layoutWithLogsDrawer, overlayLogsDrawer, useWallLogs } from '../wallLogs.js';
import { ChatIcon, CloseIcon, ExternalIcon, FileIcon, FolderIcon, GlobeIcon, LayoutIcon, PlusIcon, TerminalIcon } from '../icons.js';
import { AutomationsIcon } from '../automationsIcon.js';
import { COMPANION_DEFAULT, clampCompanion, readCompanionWidth, saveCompanionWidth, shareFromPointer } from './companionWidth.js';
import './commandWallLayouts.css';
import { PaneVisibleContext } from '../paneVisibility.js';
import { Shown } from './ModeViews.js';
import { reducedMotionQuery } from '../motion.js';
import { tx, useTexts } from '../texts.js';

/** Length of the span button at the end of each add-zone rail. */


/** The kinds the wall's compass offers, in order. */
/** What a window's split compass offers: the Browser and Files windows come from the Agents panel. */
const WALL_ADDABLE: PaneKind[] = ['chat', 'terminal'];

/** How many Focus heroes keep their composer mounted while parked. */
export const WARM_COMPOSERS = 4;

/** `ids` with `id` moved to the front, at most `max` long; `ids` itself when nothing moves. */
export function warmFront(ids: readonly string[], id: string, max = WARM_COMPOSERS): readonly string[] {
  if (ids[0] === id) return ids;
  return [id, ...ids.filter((x) => x !== id)].slice(0, max);
}

export const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/**
 * One wall window, rendered again only when something it shows changes. A
 * switch changes two windows (the one leaving and the one arriving); without
 * this every window on the wall, a dozen frames with their toolbars and
 * icons, re-rendered on every switch. `render` reads the latest values, and
 * every handler inside goes through the wall's `live` ref, so a window that
 * skipped a render never calls a stale callback.
 */
const WallLeaf = React.memo(
  function WallLeaf({ render }: { render: () => React.ReactNode; deps: readonly unknown[] }) { return <>{render()}</>; },
  (a, b) => sameDeps(a.deps, b.deps),
);

export interface WallGeometry {
  panes: Map<string, { x: number; y: number; width: number; height: number }>;
  deck: Set<string>;
  hero: string | null;
  height: number;
  add: { x: number; y: number; width: number; height: number };
  /** Display tree retaining real split identities; Add has its own geometry. */
  addGrid: WbNode | null;
  grid: WbNode | null;
  stageHeight: number;
  /** Grid (fixed) only: the cells no window fills, drawn as quiet placeholders. */
  empty: Array<{ x: number; y: number; width: number; height: number }>;
}

/** Expand companion-bearing leaves for display only; never write these ratios back. */
export function companionTree(root: WbNode | null, expanded: Set<string>, factor = 1.9): WbNode | null {
  if (!root || !isSplit(root)) return root;
  const weights = root.children.map((child, i) => root.sizes[i] * (root.dir === 'row' && allPanes(child).some(p => expanded.has(p.id)) ? factor : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  return { ...root, children: root.children.map(child => companionTree(child, expanded, factor)!), sizes: weights.map(w => w / total) };
}

export function resizeCompanionSplit(root: WbNode | null, expanded: Set<string>, id: string, index: number, fraction: number): WbNode | null {
  return companionTree(resizeSplit(companionTree(root, expanded), id, index, fraction), expanded, 1 / 1.9);
}

/** Pixel geometry only; the saved split tree is never re-tiled by a mode switch. */
export function commandWallGeometry(state: CommandWallState, width: number, height: number, expanded = new Set<string>(), preview = false): WallGeometry {
  const filtered = filterTree(state.root, state.filter);
  // Focus shows agents, never an empty zone.
  const tree = state.layout.mode === 'focus' ? allPanes(filtered).filter((p) => p.kind === 'zone').reduce<WbNode | null>((t, p) => removePane(t, p.id), filtered) : filtered;
  const visible = allPanes(tree);
  const hero = state.layout.mode === 'focus'
    ? (visible.find((p) => p.refId === state.hero) ?? visible[0])?.id ?? null : null;
  const deckPanes = visible.filter((p) => state.layout.mode === 'focus' && p.id !== hero);
  const deck = new Set(deckPanes.map((p) => p.id));
  const panes: WallGeometry['panes'] = new Map();
  const gap = 8;
  // Idle walls reserve nothing for Add: the button sits beside the composer.
  const rail = 0;
  const deckHeight = state.layout.mode === 'focus' ? 0 : Math.max(240, Math.min(440, width / 3));
  // A stacked Focus chat needs space for transcript, approval and composer
  // above its companion. The wall scrolls when the viewport cannot fit them.
  const minimum = state.layout.mode === 'focus' && width > 0 && width < 640 ? 960 : 240;
  let stageHeight = Math.max(minimum, height);
  const active = visible.filter((p) => !deck.has(p.id));
  const grid = deckPanes.reduce<WbNode | null>((root, p) => removePane(root, p.id), tree);
  // Idle geometry keeps saved ratios. Clicking uses display-only insertion;
  // never persist the preview tree or expose its synthetic dividers.
  const previewPane: WbPane = { id: '__wall_add__', kind: 'chat', refId: '__wall_add__' };
  const addGrid = companionTree(preview && wallArrangement(state.layout) === 'grid' ? addPane(grid, previewPane, width / Math.max(1, stageHeight)) : grid, expanded);
  // Use the measured space remaining beside/above the composer, not a
  // width-derived aspect floor that makes wide windows overflow the viewport.
  let contentHeight = stageHeight;
  if (state.layout.mode === 'focus') {
    if (hero) panes.set(hero, { x: 0, y: 0, width, height: stageHeight });
  } else if (wallArrangement(state.layout) === 'fixed' || width < NARROW_WIDTH) {
    const slots = active.length + (preview ? 1 : 0);
    // Chats read better in tall columns, so a landscape wall squeezed by its side
    // panels still counts as a wide one; only a portrait wall stacks two.
    const aspect = width / Math.max(1, stageHeight);
    const shape = autoShape(slots, aspect < 1 ? aspect : Math.max(aspect, DEFAULT_ASPECT));
    const cols = width < NARROW_WIDTH ? 1 : shape.cols;
    const rowHeight = width < NARROW_WIDTH ? NARROW_ROW_H : Math.max(160, (stageHeight - gap * (shape.rows - 1)) / shape.rows);
    const cellWidth = Math.max(0, (width - gap * (cols - 1)) / cols);
    // Rows too short to use scroll rather than hiding live windows.
    contentHeight = Math.max(stageHeight, Math.ceil(slots / cols) * (rowHeight + gap) - gap);
    active.forEach((p, i) => panes.set(p.id, { x: (i % cols) * (cellWidth + gap), y: Math.floor(i / cols) * (rowHeight + gap), width: cellWidth, height: rowHeight }));
    const i = active.length;
    const add = { x: (i % cols) * (cellWidth + gap), y: Math.floor(i / cols) * (rowHeight + gap), width: cellWidth, height: rowHeight };
    if (!preview) Object.assign(add, { x: width, y: contentHeight, width: 0, height: rail });
    deckPanes.forEach((p, i) => panes.set(p.id, { x: i * 248, y: contentHeight + gap, width: 240, height: 160 }));
    // The cells of the last row that no window or Add slot takes. A one-column
    // phone stack has no empty squares.
    const empty: WallGeometry['empty'] = [];
    if (width >= NARROW_WIDTH) {
      const cells = Math.ceil(slots / cols) * cols;
      for (let c = slots; c < cells; c++) empty.push({ x: (c % cols) * (cellWidth + gap), y: Math.floor(c / cols) * (rowHeight + gap), width: cellWidth, height: rowHeight });
    }
    return { panes, deck, hero, height: contentHeight + (deck.size ? 168 + gap : 0), add, addGrid: grid, grid, stageHeight, empty };
  } else {
    const rectOf = (r: { x: number; y: number; width: number; height: number }) => ({
      x: r.x * width + (r.x > 0 ? gap / 2 : 0),
      y: r.y * stageHeight + (r.y > 0 ? gap / 2 : 0),
      width: Math.max(0, r.width * width - (r.x > 0 ? gap / 2 : 0) - (r.x + r.width < 1 - 1e-6 ? gap / 2 : 0)),
      height: Math.max(0, r.height * stageHeight - (r.y > 0 ? gap / 2 : 0) - (r.y + r.height < 1 - 1e-6 ? gap / 2 : 0)),
    });
    for (const [id, r] of leafRects(addGrid)) panes.set(id, rectOf(r));
    const add = preview ? panes.get('__wall_add__') ?? { x: 0, y: stageHeight + gap, width, height: 240 } : { x: width, y: stageHeight, width: 0, height: rail };
    panes.delete('__wall_add__');
    return { panes, deck, hero, height: stageHeight, add, addGrid, grid, stageHeight, empty: [] };
  }
  // Focus keeps other bodies warm but selects them through the row above the hero.
  return { panes, deck, hero, height: state.layout.mode === 'focus' ? contentHeight : contentHeight + gap + deckHeight, add: { x: 0, y: contentHeight + gap, width: Math.min(width, Math.max(280, width / 3)), height: 240 }, addGrid, grid, stageHeight, empty: [] };
}

/** Stable keyed windows across layouts keep transcripts, terminals and drafts warm. */
/** A terminal's state as the wall mascot shows it: an open shell sleeps, an exit is done or failed. */
export function terminalStatus(terminal: Pick<TerminalInfo, 'running' | 'exitCode' | 'activity'>): AgentStatus {
  if (terminal.running) {
    if (terminal.activity?.state === 'attention') return 'input';
    if (terminal.activity?.state === 'running') return 'working';
    if (terminal.activity?.lastExitCode) return 'error';
    return 'idle';
  }
  return terminal.exitCode ? 'error' : 'done';
}

export function CommandWall({
  state,
  setState,
  sessions,
  terminals,
  running,
  pending,
  childrenOf,
  projects,
  flash,
  selectedId,
  onSelect,
  onAspect,
  onOpenChat,
  onOpenTerminal,
  onNewChat,
  onNewTerminal,
  onAddWindow,
  addContent,
  loading = false,
  takeover = false,
}: {
  /** The chat and terminal lists have not arrived yet: an empty wall is not known to be empty. */
  loading?: boolean;
  state: CommandWallState;
  setState: (update: (s: CommandWallState) => CommandWallState) => void;
  sessions: SessionSummary[];
  terminals: TerminalInfo[];
  running: Set<string>;
  pending: Record<string, PendingInput>;
  childrenOf: Map<string, SessionSummary[]>;
  projects: WorkspaceFolder[];
  /** The window the ribbon just jumped to, flashed once. */
  flash: { paneId: string; at: number } | null;
  /** The agent the wall's composer is speaking for. */
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  /** The stage's width over height as it is measured, for placing windows nobody pointed at a side for. */
  onAspect: (aspect: number) => void;
  onOpenChat: (id: string) => void;
  onOpenTerminal: (id: string) => void;
  /** Start a chat (an image chat when asked); resolves to its id once the session list knows it. */
  onNewChat: (selection?: AgentWindowSelection) => Promise<string>;
  onNewTerminal: () => Promise<string>;
  onAddWindow: () => void;
  addContent?: React.ReactNode;
  /**
   * A side window is taking the screen or giving it back (#4928): the panels
   * beside the stage moved out of, or into, the layout in one frame, so the
   * stage changed size once, not every frame. Windows slide on screen as usual.
   */
  takeover?: boolean;
}) {
  useTexts();
  const workspaces = useStore((s) => s.workspaces);
  const computers = useStore((s) => s.computers);
  const pluginSurfaces = useStore((s) => s.pluginSurfaces) ?? [];
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Where the wall was last seen on screen (measured with its size), for a takeover's slides.
  const wallOrigin = useRef<{ left: number; top: number } | null>(null);
  // The window picked up off the board, and where it would land right now.
  const [lift, setLift] = useState<{ paneId: string; target: WallDropTarget } | null>(null);
  const createRef = useRef<HTMLDivElement>(null);
  const [createHeight, setCreateHeight] = useState(0);
  useLayoutEffect(() => {
    const el = createRef.current;
    if (!el) { setCreateHeight(0); return; }
    const measure = () => setCreateHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    return () => observer.disconnect();
  }, [!!addContent]);




  // The wall fills the window from where it starts down to the bottom and
  // re-measures when its box changes (the ribbon appearing, a resize).
  const measure = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    // Geometry lives inside the padded stage. Including its padding feeds
    // intrinsic narrow-layout height back into ResizeObserver on every frame.
    const style = getComputedStyle(el);
    const width = Math.round(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const height = Math.round(el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    // Hidden behind another view the wall measures nothing; keep the last real
    // size so its windows stay mounted and warm until it is shown again.
    if (width === 0 || height === 0) return;
    const at = el.getBoundingClientRect();
    wallOrigin.current = { left: at.left, top: at.top };
    onAspect(Math.max(1, width) / Math.max(1, height));
    setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
  }, [onAspect]);
  useLayoutEffect(() => {
    measure();
    const el = wrapRef.current;
    // Rendered in the frame the stage changed size, not the next one: while a
    // panel beside the wall slides, the windows keep up with the stage every
    // frame instead of trailing it by one (#4004).
    const ro = el ? new ResizeObserver(() => flushSync(measure)) : null;
    if (el && ro) ro.observe(el);
    // A wall mounted while its window had no size (a hidden web tab, a
    // minimised window) gets a second chance when the window resizes or
    // comes back into view, in case the observer's first notice was lost.
    window.addEventListener('resize', measure);
    document.addEventListener('visibilitychange', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', measure);
    };
  }, [measure]);


  // A layout switch changes the stage's padding (Single agent has no zone
  // rail): measured before paint, so its first frame is not laid out for the
  // old stage.
  const arrangement = wallArrangement(state.layout);
  useLayoutEffect(() => { measure(); }, [arrangement, measure]);

  // The ribbon's jump: scroll the window into view, ring it once, and put the
  // caret in its composer so the answer can be typed straight away.
  useEffect(() => {
    if (!flash) return;
    const el = wrapRef.current?.querySelector<HTMLElement>(`[data-wall-pane="${flash.paneId}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', behavior: reducedMotionQuery().matches ? 'auto' : 'smooth' });
    const input = el.querySelector<HTMLElement>('[contenteditable]:not([contenteditable="false"]), textarea');
    input?.focus({ preventScroll: true });
  }, [flash]);

  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  // Profiles, slice 2: with more than one profile, each window says whose it
  // is, and the view mixes, groups or filters the windows by profile.
  const appSettings = useStore((s) => s.settings);
  const profiles = useMemo(() => (profilesEnabled(appSettings) ? profilesOf(appSettings) : []), [appSettings]);
  const multiProfile = profiles.length > 1;
  const profileView = multiProfile && (state.profileView === 'grouped' || profiles.some((p) => p.id === state.profileView)) ? state.profileView! : 'all';
  const profileOfPane = useCallback((p: WbPane): Profile | null => {
    if (!multiProfile || p.kind !== 'chat') return null;
    const s = sessionById.get(p.refId);
    return s ? profileOfChat(profiles, s.profileId) : null;
  }, [multiProfile, profiles, sessionById]);
  const showProfiles = useCallback(
    (root: WbNode | null) => profileViewTree(root, profileView, (p) => profileOfPane(p)?.id ?? null, profiles.map((p) => p.id)),
    [profileView, profileOfPane, profiles],
  );
  // The agent windows' numbers, in reading order of the whole wall (not the
  // filtered view), so a number means the same window whatever is shown.
  const numberOf = useMemo(() => new Map(wallAgents(state.root).map((p, i) => [p.refId, i + 1])), [state.root]);
  const terminalById = useMemo(() => new Map(terminals.map((t) => [t.id, t])), [terminals]);
  const aspect = size.width > 0 && size.height > 0 ? size.width / size.height : DEFAULT_ASPECT;
  // While a window is held the wall lays out as if it had been dropped, so the
  // others step aside and the held window's own box is the landing zone.
  const [railPreview, setRailPreview] = useState<ZoneSpot | null>(null);
  const zonePreview = useMemo(() => railPreview && !lift ? addZone(state.root, railPreview) : null, [state.root, railPreview, !!lift]);
  const view = useMemo(() => {
    let root = state.root;
    if (zonePreview?.id) root = zonePreview.root;
    else if (lift) root = applyWallDrop(state.root, lift.paneId, lift.target) ?? state.root;
    const shown = showProfiles(root);
    return shown === state.root ? state : { ...state, root: shown };
  }, [state, lift, zonePreview, showProfiles]);
  const { geometry, expanded } = useMemo(() => {
    const state = view;
    const base = commandWallGeometry(state, size.width, size.height, new Set(), !!addContent);
    if (wallArrangement(state.layout) !== 'grid') return { geometry: base, expanded: new Set<string>() };
    const expanded = new Set(wallAgents(state.root).filter(p => workspaceCompanions(workspaces, p.refId).length > 0 && !(state.folded[p.refId] ?? (numberOf.size > 4 || (base.panes.get(p.id)?.width ?? 0) < 700))).map(p => p.id));
    return { geometry: expanded.size ? commandWallGeometry(state, size.width, size.height, expanded, !!addContent) : base, expanded };
  }, [view, workspaces, numberOf, size, !!addContent]);
  // An agent's log drawer, out of its window's right edge: the wall moves the
  // windows beside it over. While it is being absorbed back the layout is
  // already the closed one, so the neighbours slide back in step.
  const logsFor = useWallLogs((s) => s.sessionId);
  const logsClosing = useWallLogs((s) => s.closing);
  const logsPane = logsFor ? allPanes(state.root).find((p) => p.kind === 'chat' && p.refId === logsFor && geometry.panes.has(p.id) && !geometry.deck.has(p.id)) : undefined;
  // A one-column wall has no room to make: the drawer sits over its window.
  const logsLayout = useMemo(() => !logsPane ? null : size.width >= NARROW_WIDTH ? layoutWithLogsDrawer(geometry.panes, logsPane.id, size.width) : overlayLogsDrawer(geometry.panes, logsPane.id), [geometry, logsPane?.id, size.width]);
  const logsOverlay = !!logsLayout && 'overlay' in logsLayout;
  const shownPanes = logsLayout && !logsClosing ? logsLayout.panes : geometry.panes;
  // A drawer whose window left the wall closes.
  useEffect(() => { if (logsFor && size.width > 0 && !logsLayout) { useWallLogs.setState({ sessionId: null, closing: false }); } }, [logsFor, logsLayout, size.width]);
  const densityOf = (paneId: string): boolean | null => {
    const r = geometry.panes.get(paneId);
    return !r || size.width === 0 ? null : r.width < COMPACT_WIDTH || r.height - 32 < COMPACT_HEIGHT;
  };
  /**
   * Pick a window up by its title strip. Nothing moves yet: the window's own
   * spot turns into the landing zone and a small card lifts into the hand.
   * Targets are read against the layout as it is now (`rects`), never the
   * previewed one, so a zone opening can't pull the target out from under
   * the pointer.
   */
  const held = useRef<{ paneId: string; rects: Map<string, Rect>; grab: { x: number; y: number }; target: WallDropTarget; grid: boolean; stage: { width: number; height: number }; at?: { x: number; y: number } } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [heldCard, setHeldCard] = useState<{ title: string; kind: PaneKind; from: DOMRect; card: { width: number; height: number }; at: { x: number; y: number } } | null>(null);
  // A press only arms pickup. Clicks must not lift the zone or flash its landing preview.
  const pendingPickup = useRef<{ pointerId: number; x: number; y: number; start: (x: number, y: number) => void } | null>(null);
  useEffect(() => {
    const cancel = () => { pendingPickup.current = null; };
    const release = (e: PointerEvent) => { if (pendingPickup.current?.pointerId === e.pointerId) cancel(); };
    const move = (e: PointerEvent) => {
      const p = pendingPickup.current;
      if (!p || e.pointerId !== p.pointerId || (e.clientX === p.x && e.clientY === p.y)) return;
      cancel();
      if (!(e.buttons & 1)) return;
      p.start(e.clientX, e.clientY);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return () => {
      cancel();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
  }, []);
  const pickUp = (e: React.PointerEvent, pane: WbPane, title: string) => {
    const win = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-wall-pane]');
    if (!win || held.current) return;
    const from = win.getBoundingClientRect();
    const card = heldSize(from.width, from.height);
    const k = card.width / (from.width || 1);
    const grab = { x: (e.clientX - from.left) * k, y: (e.clientY - from.top) * k };
    pendingPickup.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, start: (x, y) => {
      if (!win.isConnected) return;
      held.current = {
        paneId: pane.id, rects: new Map(shownPanes), grab, target: HOME,
        // A one-column wall is a list, not a tree: it swaps like the fixed grid.
        grid: wallArrangement(state.layout) === 'grid' && size.width >= NARROW_WIDTH,
        stage: { width: size.width, height: geometry.stageHeight },
      };
      setHeldCard({ title, kind: pane.kind, from, card, at: { x, y } });
      setLift({ paneId: pane.id, target: HOME });
    } };
  };
  // The card leaves from the window's own rectangle and settles, smaller, under the pointer.
  useLayoutEffect(() => {
    const el = cardRef.current;
    const h = held.current;
    if (!el || !heldCard || !h) return;
    const { from, card, at } = heldCard;
    Object.assign(el.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    el.getBoundingClientRect();
    el.dataset.picking = '';
    Object.assign(el.style, { left: `${at.x - h.grab.x}px`, top: `${at.y - h.grab.y}px`, width: `${card.width}px`, height: `${card.height}px` });
    const settled = setTimeout(() => { delete el.dataset.picking; }, 220);
    return () => clearTimeout(settled);
  }, [heldCard]);
  useEffect(() => {
    if (!lift) return;
    const aim = (x: number, y: number, span: boolean) => {
      const h = held.current;
      const stage = pushStageRef.current;
      if (!h || !stage) return;
      h.at = { x, y };
      const o = stage.getBoundingClientRect();
      // Shift at a board edge spans the whole side instead of fitting the row there.
      const target = wallDropTargetAt(h.rects, h.paneId, x - o.left, y - o.top, h.stage, h.grid, 8, span);
      if (sameTarget(target, h.target)) return;
      h.target = target;
      setLift({ paneId: h.paneId, target });
    };
    const move = (ev: PointerEvent) => {
      const h = held.current;
      if (!h) return;
      // Straight to the element: a React render per pointer move would re-run the whole wall.
      const card = cardRef.current;
      if (card) { card.style.left = `${ev.clientX - h.grab.x}px`; card.style.top = `${ev.clientY - h.grab.y}px`; }
      aim(ev.clientX, ev.clientY, ev.shiftKey);
    };
    const shift = (ev: KeyboardEvent) => { const at = held.current?.at; if (ev.key === 'Shift' && at) aim(at.x, at.y, ev.type === 'keydown'); };
    const end = (commit: boolean) => {
      const h = held.current;
      held.current = null;
      if (h && commit && h.target.kind !== 'home') live.current.update((root) => applyWallDrop(root, h.paneId, h.target));
      setLift(null);
      setHeldCard(null);
    };
    const drop = () => end(true);
    const cancel = () => end(false);
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancel(); } else shift(ev); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', shift, true);
    return () => {
      window.removeEventListener('keyup', shift, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
  }, [!!lift]);

  const focusWindow = (pane: WbPane) => {
    setState((s) => ({ ...s, layout: { ...s.layout, mode: 'focus' }, hero: pane.refId }));
    if (pane.kind === 'chat' || pane.kind === 'terminal') onSelect(pane.refId);
  };

  const update = useCallback((fn: (root: WbNode | null) => WbNode | null) => setState((s) => {
    const root = fn(s.root);
    return root === s.root ? s : { ...s, root };
  }), [setState]);

  const isRunning = useCallback(
    (s: SessionSummary): boolean => running.has(s.id) || (childrenOf.get(s.id) ?? []).some((k) => isRunning(k)),
    [running, childrenOf],
  );

  /**
   * Put a new window on the given side of `paneId`, or, with no side, beside
   * the biggest window there is. A chat or shell is created first and its id
   * comes back; the panels point at themselves and exist once at most, so
   * asking for one that is already up moves it rather than doubling it.
   */
  /**
   * A chat made on a wall that shows one profile goes to that profile, so it
   * stays in view; otherwise the engine already put it in the active one.
   */
  const intoViewedProfile = async (chatId: string): Promise<string> => {
    const target = profileView !== 'all' && profileView !== 'grouped' ? profileView : null;
    if (target && target !== appSettings?.activeProfileId && !(appSettings?.activeProfileId == null && target === profiles[0]?.id)) {
      // A new, empty chat: it has nothing of the active profile's to lose, so no Undo.
      await moveChatsToProfile([chatId], target);
    }
    return chatId;
  };

  const addWindow = async (kind: PaneKind, at?: { paneId: string; dir: Direction }, zoneId?: string, media?: 'image' | 'video') => {
    let refId: string = kind;
    if (kind === 'chat') refId = await intoViewedProfile(await onNewChat(media ? { kind: 'chat', chatType: media } : undefined));
    else if (kind === 'terminal') refId = await onNewTerminal();
    // A side pointed at makes a new zone there; otherwise the window fills a zone.
    setState((s) => at && allPanes(s.root).some((p) => p.id === at.paneId) && canSplit(s.root, at.paneId, at.dir)
      ? { ...s, root: splitPane(s.root, at.paneId, at.dir, { ...wallPane(kind, refId), zone: nextZoneName(s.root) }) }
      : openWallPane(zoneId ? { ...s, activeZone: zoneId } : s, kind, refId));
    // A chat just made is the one you mean to talk to next.
    if (kind === 'chat' || kind === 'terminal') onSelect(refId);
  };

  /**
   * The first keystroke in a zone freed by archiving (#2187): make the chat in
   * those folders (the saved defaults when there were none), hand it what has
   * been typed by then as its draft, open it in that zone and put the caret
   * at the end of its message box, so typing carries on there.
   */
  const startInZone = async (zoneId: string, workspaceIds: string[], latest: () => string) => {
    const refId = await intoViewedProfile(await onNewChat(workspaceIds.length ? { kind: 'chat', chatType: 'multimodal', workspaceIds } : undefined));
    saveDraft(refId, { text: latest(), images: [] });
    setState((s) => openWallPane({ ...s, activeZone: zoneId }, 'chat', refId));
    onSelect(refId);
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => requestAnimationFrame(r));
      const box = wrapRef.current?.querySelector<HTMLElement>(`[data-wall-pane="${CSS.escape(zoneId)}"] .composer [contenteditable="true"], [data-wall-pane="${CSS.escape(zoneId)}"] .composer textarea`);
      if (!box) continue;
      box.focus();
      const sel = window.getSelection();
      if (sel && box.isContentEditable) { sel.selectAllChildren(box); sel.collapseToEnd(); }
      return;
    }
  };

  // Clicking a zone, or anything in it, makes it the active zone.
  const activate = (paneId: string) => {
    setState((s) => (s.activeZone === paneId ? s : { ...s, activeZone: paneId }));
    const pane = allPanes(state.root).find((p) => p.id === paneId);
    if (pane?.kind === 'terminal') onSelect(pane.refId);
  };
  const [zoneMenu, setZoneMenu] = useState<{ x: number; y: number; paneId: string } | null>(null);
  const [renamingZone, setRenamingZone] = useState<string | null>(null);
  const renameZoneTo = (id: string, name: string) => { setRenamingZone(null); setState((s) => ({ ...s, root: renameZone(s.root, id, name) })); };
  useEffect(() => { if (renamingZone) wrapRef.current?.querySelector<HTMLInputElement>('.wall-zone-rename')?.select(); }, [renamingZone]);
  const tints = useMemo(() => zoneTints(state.root), [state.root]);

  /*
   * An agent row dragged in from the panel. Its chip follows the pointer;
   * dropped on a zone it flies there and grows to the window, and only then
   * does the zone take the agent, so the window appears under the chip.
   */
  const agentDrag = useAgentDrag((s) => s.drag);
  const [landing, setLanding] = useState<AgentDrag | null>(null);
  const [dropZone, setDropZone] = useState<string | null>(null);
  const chip = landing ?? agentDrag;
  const chipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = chipRef.current;
    if (!el || !chip || landing) return;
    el.replaceChildren(chip.ghost);
    Object.assign(el.style, { left: `${chip.from.left}px`, top: `${chip.from.top}px`, width: `${chip.from.width}px`, height: `${chip.from.height}px` });
  }, [chip?.ghost]);
  useEffect(() => {
    if (!agentDrag) { setDropZone(null); return; }
    const over = (e: DragEvent) => {
      const el = chipRef.current;
      if (el && !el.dataset.landing && (e.clientX || e.clientY)) { el.style.left = `${e.clientX - agentDrag.grab.x}px`; el.style.top = `${e.clientY - agentDrag.grab.y}px`; }
    };
    document.addEventListener('dragover', over);
    return () => document.removeEventListener('dragover', over);
  }, [agentDrag]);
  const dropAgent = (e: React.DragEvent<HTMLElement>, paneId: string) => {
    const d = useAgentDrag.getState().drag;
    if (!d || !isAgentDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDropZone(null);
    const commit = () => {
      setState((s) => ({ ...s, root: fillZone(s.root, paneId, d.kind, d.id), activeZone: paneId }));
      if (d.kind === 'chat') onSelect(d.id);
    };
    const el = chipRef.current;
    if (!el || reducedMotionQuery().matches) { commit(); return; }
    const to = e.currentTarget.getBoundingClientRect();
    setLanding(d);
    el.dataset.landing = '';
    Object.assign(el.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
    setTimeout(() => {
      commit();
      el.dataset.landed = '';
      setTimeout(() => { delete el.dataset.landing; delete el.dataset.landed; setLanding(null); }, 180);
    }, 320);
  };

  // The thin plus buttons along the right and bottom edges, and the zone a hovered one would add.
  const addZoneAt = (spot: ZoneSpot) => setState((s) => {
    const { root, id } = addZone(s.root, spot);
    return id ? { ...s, root, activeZone: id } : s;
  });

  // What the windows' handlers need, read when they run: a window that skipped
  // a render (WallLeaf) still acts on the current wall.
  const live = useRef({ state, aspect, setState, update, onSelect, onOpenChat, onOpenTerminal, focusWindow, addWindow, activate, dropAgent, renameZoneTo, startInZone });
  live.current = { state, aspect, setState, update, onSelect, onOpenChat, onOpenTerminal, focusWindow, addWindow, activate, dropAgent, renameZoneTo, startInZone };
  // The Focus heroes seen last keep their composer while parked, so going back
  // to one is a visibility flip; the rest park as transcripts.
  const warm = useRef<readonly string[]>([]);
  if (state.layout.mode === 'focus' && state.hero) warm.current = warmFront(warm.current, state.hero);
  // A pane added after the first render is new: in Focus it fades in as the
  // hero. Panes present at mount (a restored wall) never animate.
  const seenPanes = useRef<Set<string> | null>(null);
  const enteringPane = useRef<string | null>(null);
  // The hero it replaces collapses onto the new composer and dissolves into it.
  const leavingPane = useRef<string | null>(null);
  const leavingFor = useRef<string | null>(null);
  const lastFocusHero = useRef<string | null>(null);
  {
    const ids = allPanes(state.root).map((p) => p.id);
    if (state.layout.mode !== 'focus') enteringPane.current = leavingPane.current = null;
    else if (seenPanes.current) for (const id of ids) if (!seenPanes.current.has(id)) {
      enteringPane.current = id;
      leavingFor.current = id;
      leavingPane.current = lastFocusHero.current && lastFocusHero.current !== id && ids.includes(lastFocusHero.current) ? lastFocusHero.current : null;
    }
    seenPanes.current = new Set(ids);
  }
  // Aim the collapse at the new window's composer (both windows share the hero box).
  const aimedLeaving = useRef<string | null>(null);
  // Re-renders the parked window once its collapse ends, so it stops being drawn.
  const [, setLeft] = useState(0);
  useLayoutEffect(() => {
    const leaving = leavingPane.current;
    if (!leaving || aimedLeaving.current === leaving) return;
    aimedLeaving.current = leaving;
    const from = document.querySelector<HTMLElement>(`[data-wall-pane="${CSS.escape(leaving)}"]`);
    const composer = document.querySelector<HTMLElement>(`[data-wall-pane="${CSS.escape(enteringPane.current ?? '')}"] .composer`);
    if (!from || !composer) return; // the CSS fallback aims at a centred composer-sized box
    const a = from.getBoundingClientRect(), b = composer.getBoundingClientRect();
    from.style.setProperty('--collapse-inset', `${b.top - a.top}px ${a.right - b.right}px ${a.bottom - b.bottom}px ${b.left - a.left}px`);
  });
  // Leaving Focus, the parked windows jump to their places instead of sliding
  // there from under the hero: a dozen full-size windows animating down at
  // once rastered every one of them whole (hundreds of MB of tiles, kept).
  // Only the hero slides, as it did before windows were parked.
  const prevMode = useRef(wallArrangement(state.layout));
  const leavingFocus = prevMode.current === 'focus' && state.layout.mode !== 'focus';
  const [unparked, setUnparked] = useState<string | null | undefined>(undefined);
  const snapping = leavingFocus || unparked !== undefined;
  const snapHero = leavingFocus ? lastFocusHero.current : unparked;
  if (state.layout.mode === 'focus') lastFocusHero.current = geometry.hero;
  // Switching hero again mid-collapse drops it, so it never replays when parked later.
  if (leavingPane.current && geometry.hero !== leavingFor.current) leavingPane.current = aimedLeaving.current = null;
  useLayoutEffect(() => {
    const left = prevMode.current === 'focus' && state.layout.mode !== 'focus';
    prevMode.current = wallArrangement(state.layout);
    if (!left) return;
    setUnparked(lastFocusHero.current);
    // Two frames: the jump has been styled by then, so turning transitions
    // back on starts none.
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => setUnparked(undefined)); });
    return () => { cancelAnimationFrame(id); setUnparked(undefined); };
  }, [wallArrangement(state.layout)]);

  // Opening and closing a window is one push (wallMotion.ts): the windows
  // beside it slide on their transition while it opens out of, or folds into,
  // its outer edge in step. Only for windows that joined or left the wall
  // itself, never for a filter, a layout switch or the first paint.
  const pushStageRef = useRef<HTMLDivElement>(null);
  const leavingRef = useRef<HTMLDivElement>(null);
  const lastPush = useRef<{ ids: Set<string>; boxes: ReadonlyMap<string, Box>; els: Map<string, HTMLElement>; mode: string; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const stage = pushStageRef.current;
    if (!stage) return;
    const ids = new Set(allPanes(state.root).map((p) => p.id));
    const els = new Map<string, HTMLElement>();
    stage.querySelectorAll<HTMLElement>(':scope > [data-wall-pane]').forEach((el) => els.set(el.dataset.wallPane!, el));
    const before = lastPush.current;
    lastPush.current = size.width > 0 ? { ids, boxes: new Map(shownPanes), els, mode: wallArrangement(state.layout), width: size.width, height: size.height } : null;
    // Where the wall sits on screen: in a takeover it moves at once (a panel
    // left or joined the layout), and a slide starts from where the window was seen.
    let shift = { x: 0, y: 0 };
    const wrap = wrapRef.current;
    if (takeover && wrap) {
      const r = wrap.getBoundingClientRect();
      const was = wallOrigin.current;
      if (was) shift = { x: was.left - r.left, y: was.top - r.top };
      wallOrigin.current = { left: r.left, top: r.top };
    }
    // Windows that stayed but moved slide on a transform. Not while a window
    // is held (its own transition shows the zones opening), while a divider is
    // dragged (the preview already put them there), or when leaving Focus.
    // Nor when the stage itself changed size (a panel opening or closing
    // beside it, every frame of its transition): the windows already follow
    // the stage, and a slide started each frame made them lag, overshoot by
    // the panel's width and slide back (#4004). A slide already running plays on.
    const resized = !!before && (before.width !== size.width || before.height !== size.height);
    // A takeover resizes the stage once, so a slide is safe; leaving Single
    // agent then, the window that was in front slides back to its place while
    // the parked ones jump to theirs.
    if (before && (!resized || takeover) && (!snapping || takeover) && !lift && !document.body.classList.contains('wall-resizing') && !document.body.classList.contains('wall-dividing')) {
      for (const id of ids) {
        if (snapping && id !== snapHero) continue;
        const was = before.boxes.get(id);
        const box = shownPanes.get(id);
        const el = els.get(id);
        if (!was || !box || !el || el.hasAttribute('data-wall-parked')) continue;
        const from = { x: was.x + shift.x, y: was.y + shift.y };
        if (from.x === box.x && from.y === box.y) continue;
        slideWindow(el, from, box);
      }
    }
    if (!before || before.mode !== wallArrangement(state.layout) || state.layout.mode === 'focus' || snapping) return;
    for (const id of ids) {
      if (before.ids.has(id)) continue;
      const box = shownPanes.get(id);
      const el = els.get(id);
      if (!box || !el) continue;
      // The window whose room it took was pushed away from it.
      const from = mostOverlapping(box, [...before.boxes].filter(([other]) => ids.has(other)));
      void growWindow(el, outerSide(box, from ? shownPanes.get(from) : undefined));
    }
    const layer = leavingRef.current;
    if (!layer) return;
    for (const id of before.ids) {
      if (ids.has(id)) continue;
      const box = before.boxes.get(id);
      const el = before.els.get(id);
      if (!box || !el) continue;
      // The window that fills its room grows in from the other side.
      const into = mostOverlapping(box, [...shownPanes].filter(([other]) => before.ids.has(other)));
      foldWindow(el, layer, outerSide(box, into ? before.boxes.get(into) : undefined));
    }
  });

  const titleOf = (pane: WbPane): string => {
    if (pane.kind === 'chat') return sessionById.get(pane.refId)?.title ?? 'Chat';
    if (pane.kind === 'terminal') { const t = terminalById.get(pane.refId); return t ? terminalPresentation(t).title : 'Terminal'; }
    if (pane.kind === 'zone') return pane.zone ?? 'Zone';
    if (pane.kind === 'files') return folderLabel(pane.refId);
    if (pane.kind === 'file') return folderLabel(filePanePath(pane.refId));
    if (pane.kind === 'browser') return browserLabel(pane.refId);
    return officialSurface(`pane.${pane.kind}`)?.label ?? (isPluginSurfaceId(pane.kind) ? pluginSurfaces.find((p) => p.id === pane.kind)?.label ?? 'Plugin panel' : pane.kind);
  };
  const iconOf = (kind: PaneKind) => {
    const cls = 'h-3.5 w-3.5 shrink-0 text-ink-faint';
    if (kind === 'terminal') return <TerminalIcon className={cls} />;
    if (kind === 'automations') return <AutomationsIcon className={cls} />;
    if (kind === 'insights' || isPluginSurfaceId(kind)) return <LayoutIcon className={cls} />;
    if (kind === 'files') return <FolderIcon className={cls} />;
    if (kind === 'file') return <FileIcon className={cls} />;
    if (kind === 'browser') return <GlobeIcon className={cls} />;
    return <ChatIcon className={cls} />;
  };

  const renderLeaf = (pane: WbPane) => {
    const session = pane.kind === 'chat' ? sessionById.get(pane.refId) : undefined;
    const terminal = pane.kind === 'terminal' ? terminalById.get(pane.refId) : undefined;
    const project = projects.find((p) => p.id === (session?.workspaceId ?? terminal?.workspaceId));
    const computer = computers.find((c) => c.id === computerIdOf(session?.id));
    // Another computer's chat synced here names that computer too (#3143).
    const synced = !computer && session?.home ? syncedComputer(session.home, computers) : null;
    let status: { label: string; tone: string; live?: boolean } | null = null;
    let needsYou = false;
    let agentStatus: AgentStatus | undefined;
    if (session) {
      const { lane, blocked } = sessionLane({ running: isRunning(session), pending: pending[session.id], stalled: session.stalled });
      needsYou = lane === 'needs-you';
      agentStatus = agentStatusOfLane(lane, blocked, wakeSourcesOf(session));
      status = needsYou && blocked ? { label: BLOCKED_META[blocked].label, tone: LANE_META[lane].tone, live: true } : { label: LANE_META[lane].title, tone: LANE_META[lane].tone, live: lane === 'working' };
    } else if (terminal) {
      const p = terminalPresentation(terminal);
      status = { label: p.status, tone: p.tone };
    }
    const title = titleOf(pane);
    const owner = profileOfPane(pane);
    const flashing = flash?.paneId === pane.id;
    const openable = pane.kind === 'chat' || pane.kind === 'terminal';
    const selected = (pane.kind === 'chat' || pane.kind === 'terminal') && pane.refId === selectedId;
    const n = pane.kind === 'chat' ? numberOf.get(pane.refId) : undefined;

    const rect = shownPanes.get(pane.id);
    const hero = geometry.hero === pane.id;
    const focusedChat = pane.kind === 'chat' && state.layout.mode === 'focus' && hero;
    const folded = state.folded[pane.refId] ?? (!focusedChat && (numberOf.size > 4 || (wallArrangement(state.layout) === 'grid' && (rect?.width ?? 0) < 700)));
    const showCompanions = focusedChat ? !(state.folded[pane.refId] ?? false) : !folded && wallArrangement(state.layout) === 'grid';
    const inDeck = geometry.deck.has(pane.id);
    // Focus shows one window. The others are parked under it at its size but
    // not rendered (content-visibility: hidden), so returning to one reuses
    // its styles and layout instead of rebuilding them from display: none.
    const heroRect = !rect && inDeck && state.layout.mode === 'focus' && geometry.hero ? shownPanes.get(geometry.hero) : undefined;
    const parked = !!heroRect;
    const box = rect ?? heroRect;
    // A parked window keeps what the hero has (no deck styling, not inert, the
    // Focus attribute): flipping any of them on a switch restyles its whole
    // transcript, and content-visibility: hidden already keeps it out of
    // sight, focus and the accessibility tree.
    const deckCard = inDeck && !parked;
    // Every window outside Focus has its own composer. In Focus a recent hero
    // keeps its composer while parked; the others park as transcripts.
    const tiled = state.layout.mode !== 'focus';
    const fullSurface = tiled || focusedChat || (parked && warm.current.includes(pane.refId));
    // Parked at the hero's size, so at its density too: nothing in the window changes when it comes back.
    const density = densityOf(parked && geometry.hero ? geometry.hero : pane.id);
    const logsOpen = logsPane?.id === pane.id && !logsClosing && !logsOverlay;
    const snap = snapping && pane.id !== snapHero;
    const entering = enteringPane.current === pane.id;
    const lifted = lift?.paneId === pane.id;
    const pickable = !!box && !parked && !inDeck && state.layout.mode !== 'focus';
    const leaving = leavingPane.current === pane.id && parked;
    const zoned = state.layout.mode !== 'focus';
    const activeZone = zoned && state.activeZone === pane.id;
    const dropping = dropZone === pane.id;
    // Only grid split controls depend on the rest of the tree. Replacing a
    // Focus zone should not re-render every parked window and its toolbar.
    const splitRoot = arrangement === 'grid' && !inDeck ? state.root : null;
    const deps = [
      zoned, activeZone, dropping, zoneMenu?.paneId === pane.id, renamingZone === pane.id,
      entering, leaving,
      pane, title, session, terminal, project?.name, projects.length > 1, status?.label, status?.live, needsYou, agentStatus,
      flashing, selected, n, box?.x, box?.y, box?.width, box?.height, parked, hero, focusedChat, folded, showCompanions,
      inDeck, fullSurface, density, logsOpen, snap, workspaces, lifted, pickable, arrangement, splitRoot, owner,
    ];
    return <WallLeaf key={pane.id} deps={deps} render={() => {
      const companions = pane.kind === 'chat' ? workspaceCompanions(workspaces, pane.refId) : [];
      return (
      <div
        className={`command-wall-window ${deckCard ? 'command-wall-deck-window' : ''} ${flashing ? 'pane-flash' : ''}`}
        style={box ? { left: box.x, top: box.y, width: box.width, height: box.height } : { display: 'none' }}
        data-wall-parked={parked || undefined}
        data-wall-snap={snap || undefined}
        data-wall-deck={inDeck || undefined}
        data-wall-hero={hero || undefined}
        data-wall-entering={(entering && state.layout.mode === 'focus' && hero) || undefined}
        data-wall-leaving={leaving || undefined}
        onAnimationEnd={entering || leaving ? (e) => {
          if (e.animationName === 'focus-new-agent-in' && enteringPane.current === pane.id) enteringPane.current = null;
          if (e.animationName === 'focus-collapse-into-composer' && leavingPane.current === pane.id) { leavingPane.current = aimedLeaving.current = null; e.currentTarget.style.removeProperty('--collapse-inset'); setLeft((n) => n + 1); }
        } : undefined}
        data-wall-pane={pane.id}
        data-grid-cell={`${pane.kind}:${pane.refId}`}
        data-wall-selected={selected || undefined}
        data-wall-lifted={lifted || undefined}
        data-wall-working={agentStatus === 'working' || undefined}
        data-wall-needs-you={needsYou || undefined}
        data-wall-logs-open={logsOpen || undefined}
        data-zone={zoned ? pane.zone ?? '' : undefined}
        data-zone-active={activeZone || undefined}
        data-zone-drop={dropping || undefined}
        data-wall-profile={owner?.id}
        onPointerDownCapture={zoned ? () => live.current.activate(pane.id) : undefined}
        // Capture: a composer inside would otherwise take the drop as a file.
        onDragOverCapture={zoned ? (e) => { if (!isAgentDrag(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setDropZone(pane.id); } : undefined}
        onDropCapture={zoned ? (e) => live.current.dropAgent(e, pane.id) : undefined}
      >
        {zoned && <div className="wall-zone-header" title={tx('Drag to move this zone. Right-click to rename, recolour or close it.')}
          onPointerDown={pickable ? (e) => { if (e.button === 0) pickUp(e, pane, title); } : undefined}
          onContextMenu={(e) => { e.preventDefault(); setZoneMenu({ x: e.clientX, y: e.clientY, paneId: pane.id }); }}>
          <span className="wall-zone-swatch" style={{ background: `var(--zone-tint-${tints.get(pane.id) ?? 0})` }} aria-hidden />
          {renamingZone === pane.id
            ? <input className="wall-zone-rename" aria-label={tx('Zone name')} defaultValue={pane.zone ?? tx('Zone')} maxLength={40}
              // Keep the name bar's pick-up from starting a drag out of the field.
              onPointerDown={(e) => e.stopPropagation()}
              // Escape puts the old name back first, so a blur as the field goes keeps it.
              onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.value = pane.zone ?? 'Zone'; if (e.key === 'Enter' || e.key === 'Escape') live.current.renameZoneTo(pane.id, e.currentTarget.value); }}
              onBlur={(e) => live.current.renameZoneTo(pane.id, e.currentTarget.value)} />
            : <span className="wall-zone-name">{pane.zone ?? tx('Zone')}</span>}
        </div>}
        {pane.kind === 'zone' ? <div className="wall-zone-empty" data-zone-empty data-zone-vacated={pane.vacatedBy ? '' : undefined}>
          {pane.vacatedBy
            ? <WallZoneNewChat key={pane.vacatedBy.chatId} workspaceIds={pane.vacatedBy.workspaceIds} onStart={(latest) => live.current.startInZone(pane.id, pane.vacatedBy!.workspaceIds, latest)} />
            : <>
              <ZoneEmptyIllustration />
              <p className="wall-zone-empty-title">{tx('Empty zone')}</p>
              <p>{tx('Drag in an agent chat or start a new one below.')}</p>
            </>}
          <div className="wall-zone-create">
            {CREATE_OPTIONS.map(([kind, label, icon, shortcut]) => <button key={kind} type="button" className={`btn btn-ghost wall-zone-option${kind === 'chat' ? ' text-accent' : ''}`} data-zone-create={kind} aria-label={label} title={shortcut ? `${label} (${shortcut.label})` : label}
              onClick={() => { void live.current.addWindow(kind === 'terminal' ? 'terminal' : 'chat', undefined, pane.id, kind === 'image' || kind === 'video' ? kind : undefined); }}><PlusIcon className="wall-zone-plus h-3.5 w-3.5" />{icon}<span className="wall-zone-label">{label}</span>{shortcut && <kbd className="kbd wall-zone-kbd">{shortcut.label}</kbd>}</button>)}
          </div>
        </div> : <>
        {/* The composer's beam, quieter: a working agent window says so at a glance. */}
        <PaneFrame
          pane={pane}
          title={title}
          // The window's number (it tells tiled windows apart, so not in Focus), then Nekko (the agent's own icon) wearing its status badge; a terminal shows its prompt icon first.
          icon={pane.kind === 'chat' ? <>{owner && <ProfileMark profile={owner} size={14} title={tx('Profile: {name}', { name: owner.name })} />}{tiled && <WallNumber n={n} />}<span data-agent-status><WallMascot status={agentStatus} /></span></>
            : terminal ? <>{iconOf(pane.kind)}<span data-agent-status><WallMascot status={terminalStatus(terminal)} label={status?.label} /></span></> : iconOf(pane.kind)}
          badge={
            <>
              {/* The project only when there is more than one to tell apart:
                  on a one-project wall it is the same word on every strip. */}
              {computer && <ComputerChip computer={computer} dim={computer.state !== 'online'} />}
              {synced && <ComputerChip computer={synced} />}
              {project && projects.length > 1 && !density && <span className="chip hidden shrink-0 text-2xs sm:inline">{project.name}</span>}
            </>
          }
          isActive={false}
          ringColor={flashing ? 'color-mix(in srgb, var(--accent) 60%, var(--line))' : undefined}
          // Whose window it is: the profile's colour along the frame's top edge.
          stripStyle={needsYou || owner ? { ...(needsYou ? { background: 'color-mix(in srgb, var(--warning) 10%, transparent)' } : {}), ...(owner ? { boxShadow: `inset 0 2px 0 ${profileColor(owner)}` } : {}) } : undefined}
          addable={WALL_ADDABLE}
          closeTitle={pane.kind === 'chat' ? 'Close this agent (stops it; the chat stays in the Agents panel, not archived)' : 'Remove from the wall'}
          // Focus shows one window, so there is nowhere to move it to.
          locked={!tiled}
          onPickUp={pickable ? (e) => pickUp(e, pane, title) : undefined}
          canSplit={(dir) => !!splitRoot && canSplit(splitRoot, pane.id, dir)}
          onAddWindow={() => live.current.setState((s) => s.layout.mode === 'focus' ? { ...s, layout: { ...s.layout, mode: 'grid' } } : s)}
          onSplit={(dir, kind) => { void live.current.addWindow(kind, { paneId: pane.id, dir }); }}
          onClose={() => { void closeWallAgent(pane, () => live.current.update((root) => clearZone(root, pane.id))); }}
          focusAction={tiled && openable && <button type="button" className="command-wall-action agent-zen-action" title={tx('Zen: focus this window (Ctrl+Shift+1)')} aria-label={tx('Focus {title}', { title })} onClick={() => live.current.focusWindow(pane)}><FocusIcon className="h-5 w-5" /></button>}
          onMinimize={() => live.current.update((root) => clearZone(root, pane.id))}
          onFocus={() => { if (pane.kind === 'chat') live.current.onSelect(pane.refId); }}
        >
          {/* What it is waiting on is said inside the window (ChatPane pins the
              question or approval at the top). A banner here sat under the
              absolutely positioned content and could not be seen. */}
          {deckCard && <button className="command-wall-card" onClick={() => live.current.focusWindow(pane)} aria-label={tx('Focus {title}', { title })}>{terminal ? <TerminalExcerpt terminalId={terminal.id} /> : <span>{session?.lastReplyText || tx('No reply yet')}</span>}{session ? <Shown id="cardmeta"><small>{`${session.modelId || tx('Default model')} · ${session.transcriptTokens.toLocaleString()} context tokens`}</small></Shown> : <small>{status?.label}</small>}</button>}
          <div className="command-wall-content" inert={!box || deckCard} aria-hidden={!box || deckCard || undefined} data-companions-visible={showCompanions && companions.length > 0 || undefined} data-focus-chat={(focusedChat || parked) || undefined}>

            <div className="command-wall-primary">
           {pane.kind === 'chat' ? <PaneVisibleContext.Provider value={!parked}><PaneDensityHint.Provider value={density}><ChatPane key={windowKey(pane.refId)} sessionId={pane.refId} commandCenter surface={fullSurface ? 'full' : 'transcript'} cleanStart={focusedChat || tiled} status={agentStatus ?? 'idle'} selected={selected} /></PaneDensityHint.Provider></PaneVisibleContext.Provider>
            : pane.kind === 'terminal' ? <TerminalPane key={pane.refId} terminalId={pane.refId} />
            : pane.kind === 'files' ? <ExplorerPane key={pane.refId} paneId={pane.id} root={pane.refId} named />
            : pane.kind === 'browser' ? <BrowserPane key={pane.refId} url={pane.refId} />
            : pane.kind === 'file' ? <FilePane key={pane.refId} path={pane.refId} onMoved={(to) => useStore.getState().retargetPane(pane.id, to)} />
            : isPluginSurfaceId(pane.kind) ? <PluginPane id={pane.kind} />
            : <MissingSurface id={officialSurface(`pane.${pane.kind}`) ? `pane.${pane.kind}` : pane.kind} compact />}
           </div>
            {pane.kind === 'chat' && showCompanions && companions.length > 0 && <CompanionResizer sessionId={pane.refId} />}
            <div className="command-wall-companions" inert={!showCompanions || !rect} aria-hidden={!showCompanions || !rect || undefined}>
              {/* Kept mounted while folded so a browser keeps its page; see the stable-bodies test. */}
              {companions.map((companion) => {
                const label = companion.kind === 'file' ? filePanePath(companion.refId) : officialSurface(`pane.${companion.kind}`)?.label ?? companion.refId;
                return <section key={companion.id} className="command-wall-companion" data-companion-kind={companion.kind}>
                  <header><span title={companion.kind === 'file' ? label : companion.refId}>{label}</span><button type="button" className="command-wall-companion-close" aria-label={tx('Close {name}', { name: label })} title={tx('Close {name}', { name: label })} onClick={() => useStore.getState().closePane(companion.id)}><CloseIcon className="h-4 w-4" /></button></header>
                  <div className="command-wall-companion-body"><CompanionBody pane={companion} /></div>
                </section>;
              })}
            </div>
          </div>
        </PaneFrame></>}
      </div>
      );
    }} />;
  };

  // A divider drag draws its result straight onto the windows (and the
  // divider), with no React render per pointer move: re-rendering the wall at
  // pointer rate was the cost. Divider commits once, on release. Not while a
  // window is held, a log drawer has moved the windows, or in Focus.
  const previewSplit = (id: string, index: number, value: number, handle: HTMLElement): boolean => {
    const stage = pushStageRef.current;
    if (!stage || lift || logsLayout || state.layout.mode === 'focus' || size.width <= 0) return false;
    const target = state.snap ? splitBoundary(companionTree(evenTree(state.root), expanded), id, index) : null;
    const fraction = snapFraction(value, target);
    const root = resizeCompanionSplit(state.root, expanded, id, index, fraction);
    const panes = commandWallGeometry({ ...state, root: showProfiles(root) }, size.width, size.height, expanded, !!addContent).panes;
    document.body.classList.add('wall-dividing');
    stage.querySelectorAll<HTMLElement>(':scope > [data-wall-pane]').forEach((el) => {
      const b = panes.get(el.dataset.wallPane!);
      if (!b || el.hasAttribute('data-wall-parked')) return;
      el.style.left = `${b.x}px`; el.style.top = `${b.y}px`; el.style.width = `${b.width}px`; el.style.height = `${b.height}px`;
    });
    const box = handle.parentElement;
    if (box) {
      const row = handle.getAttribute('aria-orientation') === 'vertical';
      box.style.setProperty(row ? '--wall-divider-left' : '--wall-divider-top', `${fraction * (row ? box.offsetWidth : box.offsetHeight) - 4}px`);
    }
    return true;
  };

  // The commit renders the same boxes the preview drew; keep slides off until
  // it has painted, so the windows don't replay the drag from where it began.
  const endPreviewSoon = () => requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('wall-dividing')));

  // Each divider retains its original split box as its parent so pointer and
  // keyboard resize fractions still address the saved tree, not the whole wall.
  // A split the profile view took windows out of is drawn, not saved: it has no dividers.
  const sourceSplits = new Map<string, number>();
  const collectSplits = (node: WbNode | null): void => { if (node && isSplit(node)) { sourceSplits.set(node.id, node.children.length); node.children.forEach(collectSplits); } };
  collectSplits(state.root);
  const sourceSplitIds = { has: (node: WbNode) => isSplit(node) && sourceSplits.get(node.id) === node.children.length };
  const renderDividers = (node: WbNode, r = { x: 0, y: 0, width: size.width, height: geometry.stageHeight }): React.ReactNode => {
    if (!isSplit(node)) return null;
    let at = 0;
    return node.children.map((child, i) => {
      const share = node.sizes[i];
      const fraction = at;
      const childRect = node.dir === 'row' ? { ...r, x: r.x + at * r.width, width: share * r.width } : { ...r, y: r.y + at * r.height, height: share * r.height };
      at += share;
      // Grouped by profile, each section is a copy of the saved tree, so two can share a split id.
      return <React.Fragment key={`${i}:${child.id}`}>
        {i > 0 && sourceSplitIds.has(node) &&<div className="command-wall-divider-box" style={{ left: r.x, top: r.y, width: r.width, height: r.height,
          '--wall-divider-left': `${node.dir === 'row' ? fraction * r.width - 4 : 0}px`,
          '--wall-divider-top': `${node.dir === 'col' ? fraction * r.height - 4 : 0}px`,
          '--wall-divider-width': `${node.dir === 'row' ? 8 : r.width}px`,
          '--wall-divider-height': `${node.dir === 'col' ? 8 : r.height}px`,
        } as React.CSSProperties}>
          <Divider splitId={node.id} index={i - 1} dir={node.dir} onPreview={previewSplit} snapped={!!state.snap && Math.abs((splitBoundary(companionTree(state.root, expanded), node.id, i - 1) ?? -1) - (splitBoundary(companionTree(evenTree(state.root), expanded), node.id, i - 1) ?? -2)) < 1e-6} onResize={(id, index, value) => { endPreviewSoon(); update((root) => {
            // Snap to grid: even spacing is a snap point the divider pulls onto when near it.
            const target = state.snap ? splitBoundary(companionTree(evenTree(root), expanded), id, index) : null;
            return resizeCompanionSplit(root, expanded, id, index, snapFraction(value, target));
          }); }} />
        </div>}
        {renderDividers(child, childRect)}
      </React.Fragment>;
    });
  };

  // One stable header-level plus previews a full-height column. Existing zones
  // use that same tree while hovering, so preview and commit have equal boxes.
  const zoneRails = state.layout.mode !== 'focus' && wallArrangement(state.layout) === 'grid' && size.width >= NARROW_WIDTH && !addContent && !!state.root;
  const railGhost = zonePreview?.id ? geometry.panes.get(zonePreview.id) : null;
  const spanWord = (side: Direction) => (side === 'left' || side === 'right' ? { span: 'full height', fit: 'row' } : { span: 'full width', fit: 'column' });
  const heldBox = lift ? shownPanes.get(lift.paneId) : undefined;
  const spanHint = lift && heldBox && (lift.target.kind === 'edge' || (lift.target.kind === 'beside' && lift.target.atEdge))
    ? lift.target.kind === 'edge' ? `Spans the ${spanWord(lift.target.side).span}. Let go of Shift to fit the ${spanWord(lift.target.side).fit}.` : `Hold Shift to span the ${spanWord(lift.target.side).span}`
    : null;

  return (
    <div ref={wrapRef} className="command-wall-layout" data-command-wall="windows" data-wall-layout={wallArrangement(state.layout)} data-wall-lifting={lift ? '' : undefined} data-zone-rails={zoneRails || undefined}>
      {chip && createPortal(<div ref={chipRef} className="wall-agent-chip" aria-hidden />, document.body)}
      {zoneMenu && <ContextMenu x={zoneMenu.x} y={zoneMenu.y} onClose={() => setZoneMenu(null)}>
        <div className="wall-zone-tints" role="group" aria-label={tx('Zone colour')}>
          {Array.from({ length: ZONE_TINTS }, (_, i) => <button key={i} type="button" role="menuitemradio" aria-checked={tints.get(zoneMenu.paneId) === i} aria-label={tx('Colour {n}', { n: i + 1 })}
            className="wall-zone-tint" style={{ background: `var(--zone-tint-${i})` }}
            onClick={() => { const id = zoneMenu.paneId; setZoneMenu(null); setState((s) => ({ ...s, root: setZoneTint(s.root, id, i) })); }} />)}
        </div>
        <ContextAction onClick={() => { setRenamingZone(zoneMenu.paneId); setZoneMenu(null); }}>{tx('Rename zone')}</ContextAction>
        <ContextAction disabled={allPanes(state.root).length < 2} onClick={() => {
          const id = zoneMenu.paneId;
          setZoneMenu(null);
          // The agent in it is minimized, not stopped or archived.
          setState((s) => {
            const root = removePane(s.root, id);
            return { ...s, root, activeZone: s.activeZone === id ? allPanes(root)[0]?.id ?? null : s.activeZone };
          });
        }}>{tx('Close zone')}</ContextAction>
      </ContextMenu>}
      {/* The shield keeps a browser or terminal under the pointer from swallowing the drag. */}
      {heldCard && createPortal(<>
        <div className="wall-drag-shield" aria-hidden />
        <div ref={cardRef} className="wall-held-card" aria-hidden><div className="wall-held-card-strip">{iconOf(heldCard.kind)}<span>{heldCard.title}</span></div></div>
      </>, document.body)}
      <div className="command-wall-stage" data-wall-vacant={!addContent && !state.root || undefined} style={{ height: Math.max(geometry.height, addContent ? geometry.add.y + createHeight + 64 : 0), width: size.width }}>
        <div ref={pushStageRef} className="command-wall-pane-stage" style={{ position: 'absolute', inset: 0, top: 0 }}>
        {/* Closing windows fold away here, under the live ones; React never renders into it. */}
        <div ref={leavingRef} className="command-wall-leaving" aria-hidden />
        {/* Grid's unfilled squares, drawn under the windows as quiet hatching. */}
        {wallArrangement(state.layout) === 'fixed' && geometry.panes.size > 0 && geometry.empty.map((r, i) => (
          <div key={`empty-${i}`} className="command-wall-empty-cell" aria-hidden data-wall-empty-cell style={{ left: r.x, top: r.y, width: r.width, height: r.height }} />
        ))}
        {allPanes(state.root).map(renderLeaf)}
        {logsPane && logsLayout?.drawer && <AgentLogsDrawer key={logsPane.refId} sessionId={logsPane.refId} title={titleOf(logsPane)} rect={logsLayout.drawer} overlay={logsOverlay} selected={logsPane.refId === selectedId} />}
        {!addContent && wallArrangement(state.layout) === 'grid' && size.width >= NARROW_WIDTH && geometry.addGrid && renderDividers(geometry.addGrid)}
        {railGhost && <div className="wall-zone-ghost" aria-hidden style={{ left: railGhost.x, top: railGhost.y, width: railGhost.width, height: railGhost.height }}><span>{tx('New zone')}</span></div>}
        {spanHint && heldBox && <div className="wall-span-hint" role="status" style={{ left: heldBox.x + heldBox.width / 2, top: heldBox.y + heldBox.height / 2 }}>{spanHint}</div>}
        </div>
        {zoneRails && <button type="button" className="wall-zone-add" style={{ left: size.width + 2, top: 0 }}
          aria-label={tx('Add zone')} title={tx('Add zone as a column, then drag its header to move it')}
          onPointerEnter={() => setRailPreview({ edge: 'right' })} onFocus={() => setRailPreview({ edge: 'right' })}
          onPointerLeave={() => setRailPreview(null)} onBlur={() => setRailPreview(null)}
          onClick={() => { addZoneAt({ edge: 'right' }); setRailPreview(null); }}><PlusIcon className="h-3.5 w-3.5" /></button>}
        {/* Add window lives beside the composer; the wall only shows the slot it opens. */}
        {addContent && <div className="command-wall-add-zone">
          {<section className={`command-wall-add${addContent ? ' command-wall-add-tile' : ''}`} data-preview={!!addContent || undefined} data-solid={!!addContent || undefined} style={{ left: geometry.add.x, top: geometry.add.y, width: geometry.add.width, height: addContent ? Math.max(createHeight + 64, geometry.add.height) : geometry.add.height, position: 'absolute' }}>
            <div className="command-wall-add-heading">{tx('Add to the wall')}</div><div ref={createRef} id="wall-window-picker" className="command-wall-create">{addContent}</div>
          </section>}
        </div>}
        {!addContent && !loading && !showProfiles(filterTree(state.root, state.filter)) && <div className="command-wall-empty">{state.root ? (profileView !== 'all' ? tx('No {profile} windows on the wall. Choose All profiles in View to see the rest.', { profile: profiles.find((p) => p.id === profileView)?.name ?? '' }) : tx('No windows match this filter.')) :<div className="command-wall-empty-state" data-wall-empty><WallEmptyIllustration /><p className="command-wall-empty-title">{tx('The wall is empty')}</p><p>{tx('Agents, terminals and panels you add show up here as windows.')} <button type="button" className="text-accent hover:underline" onClick={onAddWindow} aria-label={tx('Add window')}>{tx('Add a window')}</button></p></div>}</div>}
      </div>
    </div>
  );
}

/**
 * Closing stops work before removing its view; minimizing only hides it.
 * A chat waiting on you (a question, an approval or a secret) is not working,
 * and stopping it would throw the request away, so Close only removes its
 * window and the request stays open in the Agents panel.
 */
export async function closeWallAgent(pane: WbPane, remove: () => void): Promise<void> {
  try {
    if (pane.kind === 'chat') {
      const pending = await window.nekko.pendingInput();
      if (!pending[pane.refId]) await window.nekko.abortChat(pane.refId);
    }
    remove();
  } catch (error) {
    useStore.getState().pushToast('error', tx('Could not stop agent and watchers: {error}', { error: String(error) }));
  }
}
