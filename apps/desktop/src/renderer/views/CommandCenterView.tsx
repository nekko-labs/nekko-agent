import { budgetAlerts } from '../budgetAlerts.js';
import { thresholdToast } from '../spendingText.js';
import { calmly } from '../typingNow.js';
import { useCalmSessions } from '../useCalmSessions.js';
import { CreateMenu, type PluginCreateRow } from '../components/CreateMenu.js';
import { AgentWindowDropdown, type AgentWindowSelection } from '../components/AgentWindowPicker.js';
import { AgentSidebar } from './WorkspacesView.js';
import { ChatPane } from '../components/ChatPane.js';
import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentEvent, AutomationTask, PendingInput, SessionSummary, UsageSummary } from '@nekko-agent/shared';
import { AUTO_MODEL_ID, SKILLS, defaultStartPatch } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { addCreatedSession, useStore } from '../store.js';
import { startWithSetup } from '../lastSetup.js';
import { createChatIn, newChatFolders, terminalFolder } from '../newChatFolders.js';
import { putCachedSession } from '../sessionCache.js';
import { newAgentSetup } from '../newAgentSetup.js';
import { retryUntilAnswered } from '../retryUntilAnswered.js';
import { runningSessionIds } from '../liveRuns.js';
import { AgentPanelControls } from '../components/AgentPanelControls.js';
import { CommandWall, workspaceCompanions } from '../components/CommandWall.js';
import { ContextMenu, ContextAction } from '../components/ContextMenu.js';
import { MonitorsDock } from '../components/MonitorsDock.js';
import { NextUpPanel } from '../components/NextUpPanel.js';
import { PanelToggles } from '../components/PanelToggles.js';
import { DEFAULT_NEXT_UP, nextUpCount } from '../nextUp.js';
import { usePanelPresence } from '../usePanelPresence.js';
import { hasAppChrome } from '../chrome.js';
import { claimAgent, displaysBridge, isScreenWindow, openerMode, useDisplays, wallStorageKey, windowKey } from '../displays.js';
import { WallViewMenu } from '../components/WallViewMenu.js';
import { ChatTabs } from '../components/ChatTabs.js';
import { setAgentsView, useAgentsView } from '../agentsView.js';
import { activeTabId, chatTabs, closeChatTab, moveChatTab, openChatTab, tabShortcut } from '../chatTabs.js';
export { LAYOUT_LABEL } from '../components/WallViewMenu.js';
import { newScreenLayout, reusableEmptyChat, shouldStartFromEmptyWall } from '../emptyWallStart.js';
import { followOpenings, immersed, immersiveOpenings, settleImmersed, type Immersion } from '../immersiveView.js';
import { WALL_PUSH_MS } from '../wallMotion.js';

import { allPanes, type PaneKind } from '../layout.js';
import {
  addZone,
  applySnap,
  DEFAULT_ASPECT,
  openWallPane,
  replaceWallChat,
  agentZoneTints,
  loadWallState,
  nextAgent,
  reconcileWall,
  zoneOf,
  readAgentPanel,
  wallAgents,
  saveWallState,
  toWallSetting,
  type CommandWallState,
} from '../commandWall.js';
import { tx, useTexts } from '../texts.js';

// Remotion is only needed for the one-time intro, so it loads with it.
const ZonesIntro = lazy(() => import('../components/ZonesIntro.js'));

/**
 * The wall's storage as this window should see it: the main window reads and
 * writes the original keys; a second screen's window keeps its own copy, so
 * two walls never overwrite each other.
 */
function screenStorage(storage: Storage | undefined): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (!storage || !isScreenWindow) return storage;
  return {
    getItem: (key) => storage.getItem(wallStorageKey(key)),
    setItem: (key, value) => storage.setItem(wallStorageKey(key), value),
  };
}

/**
 * The immersion in force and the immersive windows seen open, kept across the
 * view unmounting (another tab, then back): a design opened from Library while
 * the wall was away still takes the screen, and one open all along does not.
 * Never saved, so a restart shows the wall as it was saved.
 */
const immersion: { im: Immersion | null; followed: { key: string; seen: Set<string> | null } } = { im: null, followed: { key: '(not yet)', seen: null } };

/** Physical digits also work when Shift produces !, @, or #. */
export function wallLayoutShortcut(e: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing' | 'defaultPrevented'>) {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || !e.shiftKey || !(e.ctrlKey || e.metaKey) || (e.ctrlKey && e.metaKey)) return null;
  const digit = /^Digit[12]$/.test(e.code) ? e.code.slice(-1) : /^[12]$/.test(e.key) ? e.key : null;
  return digit === '1' ? 'focus' : digit === '2' ? 'grid' : null;
}

/** `prev` when `next` says the same thing. */
function keepSame<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * The Agent board: every agent and terminal as a live window on one wall,
 * arranged in the same split tree the Agent tab uses, with the automations
 * list and the insights box as windows among them. The windows are the same
 * chat and terminal panes the Agent tab shows, so work gets handled here, not
 * just watched; waiting windows draw attention with their own glowing ring.
 */
export function CommandCenterView() {
  useTexts();
  const sessions = useCalmSessions();
  const { terminals, providers, settings, setView, openChatPane, openTerminalPane, refreshSessions, refreshTerminals } = useStore(
    useShallow((s) => ({
      terminals: s.terminals,
      providers: s.providers,
      settings: s.settings,
      setView: s.setView,
      openChatPane: s.openChatPane,
      openTerminalPane: s.openTerminalPane,
      refreshSessions: s.refreshSessions,
      refreshTerminals: s.refreshTerminals,
    })),
  );
  const viewRef = useRef<HTMLDivElement>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const announce = useMemo(() => budgetAlerts(() => window.localStorage), []);
  useEffect(() => {
    const m = usage?.spending;
    if (!m) return;
    for (const row of [{ provider: 'All providers', alertPercent: m.alertPercent }, ...(m.providers ?? [])]) {
      const profile = useStore.getState().settings?.activeProfileId ?? 'p_personal';
      if (!announce(profile, m.month, row.provider, row.alertPercent)) continue;
      useStore.getState().pushToast('info', thresholdToast(row.provider === 'All providers' ? null : row.provider, row.alertPercent as number));
    }
  }, [usage, announce]);
  // Read after every tool result and turn of every agent, and usually unchanged:
  // an equal answer keeps its identity, so the board and the panel don't re-render.
  const showUsage = useCallback((next: UsageSummary) => calmly(() => setUsage((prev) => keepSame(prev, next))), []);
  useEffect(() => {
    const refresh = () => { void window.nekko.getUsageSummary().then(showUsage).catch(() => {}); };
    window.addEventListener('nekko:usage-refresh', refresh);
    return () => window.removeEventListener('nekko:usage-refresh', refresh);
  }, []);
  // Which chats are mid-turn. Seeded from the app-wide fold of agent events,
  // so a chat that was already working shows as working on the first frame
  // rather than idle until its next token; the host confirms the set on
  // mount, for runs that began before this window did.
  const [running, setRunning] = useState<Set<string>>(() => new Set(runningSessionIds()));
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  // What each chat is waiting on a person for, read from the host so a question
  // asked while this screen was closed shows on its window when it opens.
  const [pending, setPending] = useState<Record<string, PendingInput>>({});
  const showPending = useCallback((next: Record<string, PendingInput>) => calmly(() => setPending((prev) => keepSame(prev, next))), []);
  const [, setTick] = useState(0);
  const now = Date.now();

  // The wall itself: a setting, so the desktop, web and phone editions of one
  // install show the same wall, with the browser's copy as the fast first
  // paint. Kept honest against the chats and terminals that exist, and grown
  // by every new chat while auto-add is on.
  // A second screen's window (multi-monitor) keeps a wall of its own in this
  // browser's storage and leaves the shared wall setting to the main window.
  const storage = useMemo(() => screenStorage(typeof localStorage === 'undefined' ? undefined : localStorage), []);
  // The saved wall, and an immersion (#4004) shown over it: a design, artifact
  // or browser that just opened takes the screen as Single agent with both
  // panels away. One state, so a change and what it releases land together.
  const [board, setBoard] = useState<{ wall: CommandWallState; im: Immersion | null }>(() => {
    const loaded = loadWallState(storage, isScreenWindow ? null : useStore.getState().settings?.commandWall);
    // A new screen starts blank, not seeded with the recent chats the main
    // wall already shows, in the mode of the window that opened it.
    const wall = isScreenWindow && loaded.watermark === 0
      ? { ...loaded, root: null, watermark: Date.now(), layout: newScreenLayout(loaded.layout, openerMode()) }
      : loaded;
    return { wall, im: immersion.im };
  });
  const saved = board.wall;
  useEffect(() => { immersion.im = board.im; }, [board.im]);
  // What the screen shows. Everything below reads this; only saving reads `saved`.
  // Tabs (#4957) show the wall's Single agent view with a strip of its chats on top.
  // Only what is drawn changes: the saved wall keeps the board's own layout for when it comes back.
  const tabsView = useAgentsView() === 'tabs';
  const wall = useMemo(() => {
    const shown = immersed(board.wall, board.im);
    return tabsView && shown.layout.mode !== 'focus' ? { ...shown, layout: { ...shown.layout, mode: 'focus' as const } } : shown;
  }, [board.wall, board.im, tabsView]);
  /** Bookkeeping on the saved wall (reconciling with the chat list): no immersion involved. */
  const setWallState = useCallback((update: (s: CommandWallState) => CommandWallState) => setBoard((b) => {
    const next = update(b.wall);
    return next === b.wall ? b : { ...b, wall: next };
  }), []);
  // Whether the person has changed the wall since it mounted (not bookkeeping).
  const changedHere = useRef(false);
  // Every change goes through snap: while it is on, the wall stays evenly spaced.
  // A change made to the shown wall is written back under the immersion: what
  // it holds stays as saved, unless the change was to that (a layout picked, a
  // panel opened), which is then the person's choice and kept.
  const setWall = useCallback((update: (s: CommandWallState) => CommandWallState) => setBoard((b) => {
    changedHere.current = true;
    if (!b.im) {
      const next = applySnap(b.wall, update(b.wall));
      return next === b.wall ? b : { ...b, wall: next };
    }
    const settled = settleImmersed(b.wall, b.im, update(immersed(b.wall, b.im)));
    const next = settled.wall === b.wall ? b.wall : applySnap(b.wall, settled.wall);
    return next === b.wall && settled.im === b.im ? b : { wall: next, im: settled.im };
  }), []);
  const firstSave = useRef(true);
  // The wall waiting to reach the host. Leaving the page or closing the app
  // inside the settle delay used to drop it, and the next load preferred the
  // host's older copy: a composer resized just before switching tabs came
  // back at its old size.
  const unsaved = useRef<CommandWallState | null>(null);
  const flushWall = useCallback(() => {
    const pending = unsaved.current;
    // Not before settings have been read: the wall waits, and goes once they arrive.
    if (!pending || !useStore.getState().settingsLoaded) return;
    unsaved.current = null;
    if (isScreenWindow) return;
    const setting = toWallSetting(pending);
    useStore.setState((s) => (s.settings ? { settings: { ...s.settings, commandWall: setting } } : {}));
    window.nekko.updateSettings({ commandWall: setting }).catch(() => {});
  }, []);
  useEffect(() => {
    saveWallState(storage, saved);
    // The first run is the load itself; after that, every change goes to the
    // host a moment after it settles (a divider drag is many changes a second).
    if (firstSave.current) { firstSave.current = false; return; }
    unsaved.current = saved;
    const t = setTimeout(flushWall, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  useEffect(() => {
    window.addEventListener('beforeunload', flushWall);
    return () => { window.removeEventListener('beforeunload', flushWall); flushWall(); };
  }, [flushWall]);
  // The stage's shape, as the wall measures it, for placing windows nobody
  // pointed at a side for: beside the biggest window, along its longer side.
  const aspectRef = useRef(DEFAULT_ASPECT);
  const onAspect = useCallback((a: number) => { aspectRef.current = a; }, []);
  // Not before both lists have loaded once: seeding against the empty lists
  // the view mounts with would start two empty zones on a wall with chats.
  const [listsReady, setListsReady] = useState(false);
  // The page mounts before settings arrive, so its wall came from this
  // browser's copy. When they land, the shared wall wins, as it does on any
  // later mount, unless the person already changed this one; a change made
  // meanwhile is saved now.
  const settingsLoaded = useStore((s) => s.settingsLoaded);
  const wallFromBrowser = useRef(!isScreenWindow && !useStore.getState().settingsLoaded);
  useEffect(() => {
    if (!settingsLoaded || !wallFromBrowser.current) return;
    wallFromBrowser.current = false;
    const setting = useStore.getState().settings?.commandWall;
    if (changedHere.current || !setting) { flushWall(); return; }
    if (JSON.stringify(toWallSetting(board.wall)) === JSON.stringify(setting)) return;
    let shared = loadWallState(storage, setting);
    if (listsReady) { const { sessions: s, terminals: t } = useStore.getState(); shared = applySnap(shared, reconcileWall(shared, s, t, Date.now())); }
    // Read, not changed: nothing to send back.
    firstSave.current = true;
    setBoard((b) => ({ ...b, wall: shared }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded]);
  // Multi-monitor: which window owns each chat this window made, so a new
  // chat lands on exactly one screen's wall.
  const owners = useRef(new Map<string, string>());
  const [displays] = useDisplays();
  const multiScreen = (displays?.displays.filter((d) => d.enabled).length ?? 1) > 1;
  useEffect(() => {
    if (!listsReady) return;
    setWallState((w) => applySnap(w, reconcileWall(w, sessions, terminals, Date.now())));
  }, [listsReady, sessions, terminals]);
  // Main placed a chat made in another window here: open it on this wall.
  useEffect(() => displaysBridge?.onPlaced((id) => {
    owners.current.set(id, windowKey);
    setWallState((w) => applySnap(w, openWallPane(w, 'chat', id)));
  }), []);
  // Tell main how full this wall is, for "prioritize empty windows".
  const paneCount = useMemo(() => allPanes(wall.root).length, [wall.root]);
  // An untouched new chat does not count, so a fresh screen still reads as empty for placement.
  const usedPaneCount = useMemo(() => allPanes(wall.root).filter((p) => p.kind !== 'chat' || sessions.some((s) => s.id === p.refId && s.messageCount > 0)).length, [wall.root, sessions]);
  useEffect(() => { displaysBridge?.report(usedPaneCount); }, [usedPaneCount]);
  // Follow the immersive windows: one opening takes the screen, the one
  // followed closing gives it back. Compared by key so unrelated workspace
  // changes do nothing.
  const companionPanes = useStore((s) => s.workspaces);
  const openings = useMemo(() => immersiveOpenings(saved.root, (id) => workspaceCompanions(companionPanes, id)), [saved.root, companionPanes]);
  const openingsKey = openings.map((o) => `${o.key}>${o.hero}`).join('|');
  // Settled while rendering, not in an effect: the wall goes from as it was
  // straight to immersed in one frame. An effect let one frame through with
  // the companion squeezed into a Multi-agent window, which reflowed the wall
  // twice and raised the narrow-companion notice.
  const [followed, setFollowed] = useState(immersion.followed);
  if (followed.key !== openingsKey) {
    const seen = followed.seen;
    setFollowed({ key: openingsKey, seen: new Set(openings.map((o) => o.key)) });
    setBoard((b) => {
      const im = followOpenings(seen, openings, b.im);
      return im === b.im ? b : { ...b, im };
    });
  }
  useEffect(() => { immersion.followed = followed; }, [followed]);
  // A side window taking the screen or giving it back (#4928): for one push,
  // the panels move on transforms only and the wall takes its new size in one
  // frame (commandWallLayouts.css, [data-takeover]). Their width transitions
  // laid the agent's window out again on every frame of the slide. Set while
  // rendering, so the change and the takeover style land in the same frame.
  const heldKey = board.im ? `${board.im.mode}/${board.im.agents}/${board.im.monitors}` : '';
  const [takeover, setTakeover] = useState({ key: heldKey, on: false });
  if (takeover.key !== heldKey) setTakeover({ key: heldKey, on: true });
  useEffect(() => {
    if (!takeover.on) return;
    // Past a closing panel's own stay (usePanelPresence), so it has gone before the takeover style does.
    const t = setTimeout(() => setTakeover((s) => (s.on ? { ...s, on: false } : s)), WALL_PUSH_MS + 80);
    return () => clearTimeout(t);
  }, [takeover]);

  useEffect(() => {
    window.nekko.getUsageSummary().then(showUsage);
    // Only lists that really loaded count: reconciling the wall against the empty
    // ones a failed load leaves would close every window on it.
    const stopLists = retryUntilAnswered(() => Promise.all([refreshSessions(), refreshTerminals()]).then(() => setListsReady(true)));
    window.nekko.listTasks().then(setTasks).catch(() => setTasks([]));
    window.nekko.pendingInput().then(showPending).catch(() => {});
    window.nekko.runningSessions().then((ids) => setRunning((r) => (ids.every((id) => r.has(id)) ? r : new Set([...r, ...ids])))).catch(() => {});
    const off = window.nekko.onTasksUpdated(setTasks);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (disposed) return;
      await refreshTerminals();
      if (!disposed) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => { disposed = true; clearTimeout(timer); stopLists(); off(); };
  }, [refreshSessions, refreshTerminals]);

  const refreshPending = () => { window.nekko.pendingInput().then(showPending).catch(() => {}); };

  const eventVersions = useRef(new Map<string, number>());

  // Track running sessions live; a freshly spawned sub-agent re-lists sessions,
  // which is how it reaches the wall.
  useEffect(() => {
    const known = new Set(useStore.getState().sessions.map((s) => s.id));
    let live = true;
    const off = window.nekko.onAgentEvent((e: AgentEvent) => {
      const version = (eventVersions.current.get(e.sessionId) ?? 0) + 1;
      eventVersions.current.set(e.sessionId, version);
      if (e.type === 'done' && (!e.stop || e.stop === 'complete')) {
        // Recheck the host: a question can still be pending when a turn ends.
        // Ignore stale answers if another event/turn arrived or the view left.
        // The pane stays in its zone when the agent finishes; the Agents panel's
        // "Done" group lists it on the left (additive), as of 2026-11-03.
        void window.nekko.pendingInput().then((inputs) => {
          if (!live || eventVersions.current.get(e.sessionId) !== version) return;
          showPending(inputs);
        }).catch(() => {}); // An unavailable input state must not hide a window.
      }
      if (e.type === 'question' || e.type === 'tool_approval_required' || e.type === 'question_resolved' || e.type === 'approval_resolved' || e.type === 'secret_request' || e.type === 'secret_resolved' || e.type === 'tool_result') refreshPending();
      if (e.type === 'done' || e.type === 'error') {
        calmly(() => setRunning((r) => { const n = new Set(r); n.delete(e.sessionId); return n; }));
        window.nekko.getUsageSummary().then(showUsage);
        refreshPending();
        // The chat list itself follows from sessionSummaryRefresh, once for the whole app.
      } else {
        calmly(() => setRunning((r) => (r.has(e.sessionId) ? r : new Set(r).add(e.sessionId))));
      }
      if (!known.has(e.sessionId)) { known.add(e.sessionId); refreshSessions(); }
    });
    return () => { live = false; off(); };
  }, [refreshSessions]);

  // The automation countdowns tick every 30s.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const childrenOf = useMemo(() => {
    const m = new Map<string, SessionSummary[]>();
    for (const s of sessions) if (s.parentSessionId) m.set(s.parentSessionId, [...(m.get(s.parentSessionId) ?? []), s]);
    return m;
  }, [sessions]);

  const openChat = (id: string) => openChatPane(id);
  const openTerminal = (id: string) => openTerminalPane(id);

  // Starting work from the wall keeps you on the wall: the new chat or shell
  // becomes a window here rather than switching to the Agent tab.
  // Retain an unconfigured session when host cleanup fails, so retrying does
  // not create a second orphan. Clear it only after configuration or deletion.
  const unfinishedChat = useRef<Awaited<ReturnType<typeof window.nekko.createSession>> | null>(null);
  const newChat = async (selection?: AgentWindowSelection, projectId?: string): Promise<string> => {
    if (!unfinishedChat.current && !projectId && (!selection || (selection.chatType === 'multimodal' && !selection.workspaceIds && !selection.computerId && !selection.providerId && !selection.modelId))) {
      const chat = await startWithSetup(useStore.getState());
      putCachedSession(chat);
      addCreatedSession(chat);
      return chat.id;
    }
    // A chat started with no folder choice (the toolbar, the agent list, a
    // window's split, an image chat) gets the starred folders and repositories.
    if (!selection?.workspaceIds && !selection?.computerId) {
      const workspaceIds = newChatFolders(useStore.getState(), projectId);
      if (workspaceIds.length) selection = { kind: 'chat', chatType: 'multimodal', ...selection, workspaceIds };
    }
    // Folders picked in Add window override the project default: the first is
    // the chat's working folder, any others are supporting folders.
    const [primaryFolder, ...supportingFolders] = selection?.workspaceIds ?? [];
    let s = unfinishedChat.current ?? (selection?.computerId
      ? await window.nekko.createSessionOn(selection.computerId, primaryFolder)
      : await createChatIn(useStore.getState(), primaryFolder ? [primaryFolder] : []));
    if (unfinishedChat.current && !selection) selection = { kind: 'chat', chatType: 'multimodal' };
    if (selection) {
      try {
        if (unfinishedChat.current && selection.workspaceIds && !selection.computerId) {
          const relocated = await window.nekko.setSessionWorkspace(s.id, primaryFolder);
          if (!relocated) throw new Error('Could not configure the new agent working folder.');
          s = relocated;
        }
        // Each call is a host round trip before the window can open, so skip
        // the ones that would change nothing on a just-created chat.
        const needs = newAgentSetup(s, selection);
        const chatType = selection.chatType ?? 'multimodal';
        if (needs.options) {
          const updated = await window.nekko.setSessionOptions(s.id, { chatType, ...defaultStartPatch(useStore.getState().settings, chatType, s), ...(selection.providerId ? { providerId: selection.providerId } : {}), ...(selection.modelId ? { modelId: selection.modelId, autoModel: selection.modelId === AUTO_MODEL_ID } : {}) });
          if (!updated) throw new Error('Could not configure the new agent window.');
          s = updated;
        }
        if (needs.supporting && !selection.computerId) {
          const configured = await window.nekko.setSessionSupportingWorkspaces(s.id, supportingFolders);
          if (!configured) throw new Error('Could not configure the new agent folders.');
          s = configured;
        }
      } catch (error) {
        unfinishedChat.current = s;
        try {
          await window.nekko.deleteSession(s.id);
          unfinishedChat.current = null;
        } catch (cleanupError) {
          throw new Error(`${error instanceof Error ? error.message : String(error)} Cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}. Retry will reuse this session.`);
        }
        throw error;
      }
    }
    unfinishedChat.current = null;
    // The host returned the full record: cached, the window's first frame is
    // the finished chat, not a placeholder swapped out mid-reveal.
    putCachedSession(s);
    addCreatedSession(s);
    return s.id;
  };
  const newTerminal = async (projectId?: string, shell?: string): Promise<string> => {
    const t = await window.nekko.createTerminal({ workspaceId: terminalFolder(useStore.getState(), projectId), shell });
    useStore.setState((state) => ({ terminals: [t, ...state.terminals.filter((existing) => existing.id !== t.id)] }));
    return t.id;
  };
  /**
   * Multi-monitor: where a chat this window just made goes. A screen window
   * keeps what it makes; the main window follows the placement preference
   * (an empty screen first, or itself first). True when it stays here.
   */
  const keepNewChat = async (id: string): Promise<boolean> => {
    if (!multiScreen) return true;
    const owner = await claimAgent(id, isScreenWindow ? 'self' : 'place');
    owners.current.set(id, owner);
    return owner === windowKey;
  };
  /** A window from the toolbar, with no side pointed at: beside the biggest window. */
  // Plugins' panels that may sit on the wall (#4333), from the surface registry.
  const pluginSurfaces = useStore((s) => s.pluginSurfaces);
  const pluginPanels = useMemo(() => (pluginSurfaces ?? [])
    .filter((p) => p.kind === 'panel' && p.slots.includes('board.pane') && p.from)
    .map((p) => ({ id: p.id, label: p.label, plugin: p.from!.name })), [pluginSurfaces]);
  const addFromToolbar = async (kind: PaneKind, refId?: string, created = false) => {
    const fresh = kind === 'chat' && (created || !refId);
    const ref = refId ?? (kind === 'chat' ? await newChat() : kind === 'terminal' ? await newTerminal() : kind);
    // Placed on another screen: that window opens it; nothing to add here.
    if (fresh && !(await keepNewChat(ref))) return;
    setWall((w) => (tabsView && kind === 'chat' ? openChatTab(w, ref) : openWallPane(w, kind, ref)));
    if (kind === 'chat' || kind === 'terminal') setSelected(ref);
  };
  /** A one-click add that failed says so, instead of silently opening nothing. */
  const reportAddFailure = (e: unknown) => useStore.getState().pushToast('error', `Could not add the window: ${e instanceof Error ? e.message : String(e)}`);

  // The selected window, whose composer is open: the window clicked last, or
  // the first on the wall. Ctrl+Tab / Ctrl+Shift+Tab walk the windows in
  // reading order; Ctrl+1…9 (or Alt+1…9) pick one by its number.
  const [addOpen, setAddOpen] = useState(false);
  const [archivedId, setArchivedId] = useState<string | null>(null);
  const openWallChat = (id: string) => {
    if (sessions.find((session) => session.id === id)?.archivedAt) setArchivedId(id);
    else {
      setArchivedId(null);
      // Focus shows the chosen chat. Every other layout keeps its windows
      // and marks the chat's window active, adding one when it has none.
      // One guarded wall update, so reselecting the active chat changes nothing.
      void addFromToolbar('chat', id);
    }
  };
  // The reader shows an archived chat only while it stays archived: restoring
  // or deleting it (from its bar or the agent list's menu) closes the reader.
  useEffect(() => {
    if (archivedId && listsReady && !sessions.some((s) => s.id === archivedId && s.archivedAt)) setArchivedId(null);
  }, [archivedId, listsReady, sessions]);
  const [selected, setSelected] = useState<string | null>(() => wall.hero);
  useEffect(() => {
    if (wall.hero) setSelected(wall.hero);
  }, [wall.hero]);
  const selectAgent = useCallback((id: string | null) => {
    setArchivedId(null);
    setSelected(id);
    // The agent's zone becomes the active one too.
    setWall((w) => {
      const activeZone = id ? zoneOf(w.root, 'chat', id) ?? zoneOf(w.root, 'terminal', id) ?? w.activeZone : w.activeZone;
      return w.hero === id && w.activeZone === activeZone ? w : { ...w, hero: id, activeZone };
    });
  }, [setWall]);
  // Another tab (Artifacts) asked to show a chat here, Focused. Waits for the
  // lists so the chat is known; an archived chat opens read-only, as the
  // agent panel opens one.
  const focusRequest = useStore((s) => s.focusRequest);
  useEffect(() => {
    if (!focusRequest || !listsReady) return;
    useStore.setState({ focusRequest: null });
    const { sessionId, keepLayout, replaces } = focusRequest;
    const chat = sessions.find((s) => s.id === sessionId);
    if (!chat) { useStore.getState().pushToast('error', 'That chat no longer exists.'); return; }
    if (chat.archivedAt) { setArchivedId(chat.id); return; }
    setArchivedId(null);
    setWall((was) => {
      const w = replaces ? replaceWallChat(was, replaces, chat.id) : was;
      const opened = tabsView ? openChatTab(w, chat.id) : openWallPane(w, 'chat', chat.id);
      return keepLayout || opened.layout.mode === 'focus' ? opened : { ...opened, layout: { ...opened.layout, mode: 'focus' } };
    });
    setSelected(chat.id);
  }, [focusRequest, listsReady, sessions, setWall, tabsView]);
  const agentsOnWall = useMemo(() => wallAgents(wall.root), [wall.root]);
  const nextUp = wall.nextUp ?? DEFAULT_NEXT_UP;
  // A reminder's notification asked for To-dos: show Next up there, once.
  const nextUpRequest = useStore((s) => s.nextUpRequest);
  useEffect(() => {
    if (!nextUpRequest) return;
    useStore.setState({ nextUpRequest: null });
    setWall((w) => ({ ...w, nextUp: { ...(w.nextUp ?? DEFAULT_NEXT_UP), show: true, tab: nextUpRequest.tab } }));
  }, [nextUpRequest, setWall]);
  const waitingOnYou = useMemo(() => nextUpCount(pending, sessions), [pending, sessions]);
  /** A ticket handed to an agent: a new chat on the wall with the ticket in its message box, nothing sent until Send. */
  const handToAgent = (prompt: string) => {
    void newChat({ kind: 'chat', chatType: 'multimodal' }).then(async (id) => {
      await addFromToolbar('chat', id, true);
      selectAgent(id);
      useStore.getState().seedComposer(id, prompt, []);
    }).catch(reportAddFailure);
  };
  /** A new agent with `/unfinished` attached; the list of chats joins it when it is sent. */
  const reviewUnfinished = () => {
    const skill = SKILLS.find((s) => s.name === 'unfinished');
    if (!skill) return;
    void newChat({ kind: 'chat', chatType: 'multimodal' }).then(async (id) => {
      await addFromToolbar('chat', id, true);
      selectAgent(id);
      useStore.getState().setActiveSkills(id, [skill]);
    }).catch(reportAddFailure);
  };
  // The tabs are the wall's chat windows (see chatTabs.ts): same status the windows show.
  const tabs = useMemo(() => {
    if (!tabsView) return [];
    const isRunning = (s: SessionSummary): boolean => running.has(s.id) || (childrenOf.get(s.id) ?? []).some(isRunning);
    return chatTabs(wall, sessions, isRunning, pending);
  }, [tabsView, wall, sessions, running, childrenOf, pending]);
  const activeTab = tabsView ? activeTabId(wall) : null;
  const selectTab = useCallback((id: string) => selectAgent(id), [selectAgent]);
  const closeTab = useCallback((id: string) => setWall((w) => closeChatTab(w, id)), [setWall]);
  const moveTab = useCallback((from: string, to: string) => setWall((w) => {
    const root = moveChatTab(w.root, from, to);
    return root === w.root ? w : { ...w, root };
  }), [setWall]);
  // Zones are drawn everywhere but Focus, so only there do the cards carry no zone colour.
  const agentTints = useMemo(() => (wall.layout.mode === 'focus' ? undefined : agentZoneTints(wall.root)), [wall.root, wall.layout.mode]);
  const panel = readAgentPanel(wall.agentPanel);
  const agentsPresent = usePanelPresence(panel.show);
  // The collapsed panel's show control stays for its own exit, so it can shrink away as the panel slides back.
  const agentsControlPresent = usePanelPresence(!panel.show);
  useEffect(() => {
    if (selected && allPanes(wall.root).some((p) => p.kind === 'terminal' && p.refId === selected)) return;
    if (agentsOnWall.length === 0) { if (selected) setSelected(null); return; }
    if (!selected || !agentsOnWall.some((p) => p.refId === selected)) setSelected(agentsOnWall.find((p) => p.refId === wall.hero)?.refId ?? agentsOnWall[0].refId);
  }, [agentsOnWall, selected, wall.hero, wall.root]);
  // An empty wall is the new-chat screen: Focused on an untouched chat (reused
  // when one exists, so emptying the wall again never piles up blank chats).
  // One attempt at a time; a failure is reported once and not retried until
  // the wall has had a window again.
  const startingEmpty = useRef(false);
  const emptyStartFailed = useRef(false);
  if (paneCount > 0) emptyStartFailed.current = false;
  useEffect(() => {
    if (startingEmpty.current || emptyStartFailed.current) return;
    if (!shouldStartFromEmptyWall({ listsReady, hasWindows: paneCount > 0, readingArchived: !!archivedId })) return;
    startingEmpty.current = true;
    void (async () => {
      // A screen window cannot see which blank chat another window shows, so it makes its own.
      const reuse = isScreenWindow ? null : reusableEmptyChat(sessions);
      const id = reuse ?? await newChat();
      // Placed on another screen by the placement preference: that window shows it.
      // Do not try again here, or every session refresh would make another chat.
      if (!reuse && !(await keepNewChat(id))) { emptyStartFailed.current = true; return; }
      setWall((w) => {
        const opened = openWallPane(w, 'chat', id);
        // A screen window keeps the mode it opened in, Focused or Dynamic.
        return { ...opened, hero: id, layout: isScreenWindow ? opened.layout : { ...opened.layout, mode: 'focus' } };
      });
      setSelected(id);
    })().catch((e) => { emptyStartFailed.current = true; reportAddFailure(e); }).finally(() => { startingEmpty.current = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listsReady, paneCount, archivedId, sessions]);
  // A window picked from the keyboard is ready to type into: its composer opens and takes the caret.
  const typeInto = useCallback((id: string | null) => {
    selectAgent(id);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-grid-cell="chat:${CSS.escape(id)}"] .composer [contenteditable]`)?.focus({ preventScroll: true }));
  }, [selectAgent]);
  const [multiAgentPicked, setMultiAgentPicked] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useStore.getState().view !== 'command' || document.visibilityState === 'hidden' || !viewRef.current?.getClientRects().length || e.defaultPrevented || e.repeat || e.isComposing) return;
      const tab = tabsView ? tabShortcut(e) : null;
      if (tab !== null) {
        const pick = wallAgents(wall.root)[tab];
        if (!pick) return;
        e.preventDefault();
        typeInto(pick.refId);
        return;
      }
      const mode = tabsView ? null : wallLayoutShortcut(e);
      if (mode) {
        e.preventDefault();
        setWall((w) => ({ ...w, layout: { ...w.layout, mode } }));
        if (mode === 'grid') setMultiAgentPicked(true);
        return;
      }
      if (e.key === 'Tab' && e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        typeInto(nextAgent(wall.root, selected, e.shiftKey ? -1 : 1));
        return;
      }
      if ((e.ctrlKey || e.altKey) && !e.shiftKey && !e.metaKey && !(e.ctrlKey && e.altKey) && /^[1-9]$/.test(e.key)) {
        const agents = wallAgents(wall.root);
        const pick = agents[Number(e.key) - 1];
        if (!pick) return;
        e.preventDefault();
        typeInto(pick.refId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wall.root, selected, typeInto, setWall, tabsView]);
  const chatFinderOpen = useStore((s) => s.chatFinderOpen);
  const onAgentsView = useStore((s) => s.view) === 'command';
  // Waits for first-run setup to close: it would otherwise open on top of the wizard.
  const setupOpen = useStore((s) => s.onboardingOpen);
  // The zones tour opens once, the first time someone picks Multi-agent (View
  // menu or Ctrl/Cmd+Shift+2), never on its own at launch.
  const showZonesIntro = multiAgentPicked && listsReady && onAgentsView && !isScreenWindow && !!wall.zones && !wall.zonesIntro && !setupOpen;
  useEffect(() => {
    if (chatFinderOpen) setWall((w) => ({ ...w, agentPanel: { ...readAgentPanel(w.agentPanel), show: true } }));
  }, [chatFinderOpen, setWall]);
  // The vertical agent panel spans exactly the wall's windows: from the top of
  // their panels (below the wall's inset and a zone's name bar) to their
  // bottom (above a composer docked below and the add-zone rail).
  const agentWorkspaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const workspace = agentWorkspaceRef.current;
    const column = workspace?.querySelector<HTMLElement>(':scope > .wall-column');
    if (!workspace || !column) return;
    const measure = () => {
      const layout = column.querySelector<HTMLElement>(':scope > .command-wall-layout');
      if (!layout) { workspace.style.removeProperty('--wall-panes-top'); workspace.style.removeProperty('--wall-panes-bottom'); return; }
      const style = getComputedStyle(layout);
      const panel = layout.querySelector<HTMLElement>('.command-wall-window:not([data-wall-parked]) > .panel');
      const box = workspace.getBoundingClientRect(), wall = layout.getBoundingClientRect();
      const top = wall.top - box.top + parseFloat(style.paddingTop) + (panel?.offsetTop ?? 0);
      const bottom = box.bottom - wall.bottom + parseFloat(style.paddingBottom);
      workspace.style.setProperty('--wall-panes-top', `${Math.max(0, Math.round(top))}px`);
      workspace.style.setProperty('--wall-panes-bottom', `${Math.max(0, Math.round(bottom))}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    for (const child of column.children) observer.observe(child);
    return () => observer.disconnect();
  }, [wall.layout.mode, archivedId, agentsPresent]);

  return (
    <div ref={viewRef} className="flex h-full min-h-0 flex-col -mt-px gap-2 pb-0 pl-1 pr-px pt-0">
      {showZonesIntro && <Suspense fallback={null}><ZonesIntro onClose={() => setWall((w) => ({ ...w, zonesIntro: true }))} /></Suspense>}
      <WallToolbar tabs={tabsView} wall={wall} setWall={setWall} waiting={waitingOnYou} addOpen={addOpen} setAddOpen={setAddOpen} onPickMultiAgent={() => setMultiAgentPicked(true)} pluginPanels={pluginPanels}
        onAdd={(kind) => {
          setArchivedId(null);
          const add = (kind === 'image' || kind === 'video') ? newChat({ kind: 'chat', chatType: kind }).then((id) => addFromToolbar('chat', id, true)) : addFromToolbar(kind);
          void add.catch(reportAddFailure);
        }}
        onPick={async (selection) => {
          const ref = selection.refId ?? (selection.kind === 'chat' ? await newChat(selection) : await newTerminal());
          await addFromToolbar(selection.kind, ref, !selection.refId);
          // Unless placement sent the new agent to another screen.
          if (selection.kind === 'chat' && (owners.current.get(ref) ?? windowKey) === windowKey) selectAgent(ref);
          setArchivedId(null);
          setAddOpen(false);
        }} />
      <div className="next-up-host" data-next-up-side={nextUp.side}>
      <NextUpPanel prefs={nextUp} setPrefs={(update) => setWall((w) => ({ ...w, nextUp: update(w.nextUp ?? DEFAULT_NEXT_UP) }))} pending={pending} sessions={sessions} running={running}
        onRefresh={async () => {
          const [inputs, ids] = await Promise.all([window.nekko.pendingInput(), window.nekko.runningSessions(), refreshSessions()]);
          // Do not overwrite a more recent live event during the read.
          setPending((current) => current === pending ? inputs : current);
          setRunning((current) => current === running ? new Set(ids) : current);
        }}
        onOpenChat={openWallChat} onHandToAgent={handToAgent} onReviewUnfinished={reviewUnfinished} />
      <div className="wall-workspace" data-dock-side={wall.dock.side} data-takeover={takeover.on || undefined}>
        <MonitorsDock state={wall} setState={setWall} tasks={tasks} running={running} now={now} sessions={sessions} providers={providers} usage={usage} onOpenChat={openWallChat} onOpenModels={() => setView('models')} />
        <div ref={agentWorkspaceRef} className="wall-agent-workspace" data-tabs="left">
      {agentsControlPresent && <div className="agent-panel-collapsed" data-panel-open={!panel.show} inert={panel.show} aria-hidden={panel.show || undefined}>
        <AgentPanelControls show={false}
          onToggle={() => setWall((w) => ({ ...w, agentPanel: { ...readAgentPanel(w.agentPanel), show: true } }))} />
      </div>}
      {agentsPresent && <div className="wall-agents-presence" data-panel-open={panel.show} inert={!panel.show} aria-hidden={!panel.show}><AgentSidebar onCreate={async (kind, projectId, shell) => {
        const id = kind === 'terminal' ? await newTerminal(projectId, shell) : await newChat({ kind: 'chat', chatType: kind === 'image' || kind === 'video' ? kind : 'multimodal' }, projectId);
        await addFromToolbar(kind === 'terminal' ? 'terminal' : 'chat', id, true);
        setArchivedId(null);
      }} selectedId={archivedId ?? selected} onOpenChat={openWallChat} onOpenTerminal={(id) => { setArchivedId(null); void addFromToolbar('terminal', id); }}
        zoneTints={agentTints}
        onClosePanel={() => setWall((w) => ({ ...w, agentPanel: { ...readAgentPanel(w.agentPanel), show: false } }))} /></div>}
      <div className="wall-column">
      {tabsView && <ChatTabs tabs={tabs} activeId={archivedId ? null : activeTab} onSelect={selectTab} onClose={closeTab} onMove={moveTab}
        onNew={() => { setArchivedId(null); void addFromToolbar('chat').catch(reportAddFailure); }} />}
      {archivedId ? <div className="panel panel-ring flex min-h-0 flex-1 flex-col overflow-hidden"><button className="btn btn-ghost self-start" onClick={() => setArchivedId(null)}>{tx('Back to active agents')}</button><ChatPane key={archivedId} sessionId={archivedId} readOnly /></div> : <CommandWall
        loading={!listsReady}
        state={wall}
        setState={setWall}
        sessions={sessions}
        terminals={terminals}
        running={running}
        pending={pending}
        childrenOf={childrenOf}
        projects={settings?.workspaces ?? []}
        flash={null}
        selectedId={selected}
        onSelect={selectAgent}
        onAspect={onAspect}
        onOpenChat={openChat}
        onOpenTerminal={openTerminal}
        onNewChat={newChat}
        onNewTerminal={newTerminal}
        onAddWindow={() => setAddOpen((open) => !open)}
        takeover={takeover.on}
      />}
        </div>
      </div>
      </div>
      </div>
    </div>
  );
}

/* ---------- toolbar ---------- */

export function WallToolbar({
  wall,
  setWall,
  addOpen,
  setAddOpen,
  onAdd,
  pluginPanels = [],
  onPick,
  onPickMultiAgent,
  tabs,
  waiting = 0,
}: {
  wall: CommandWallState;
  /** How many agents are waiting on you: the Next up toggle's badge while that panel is closed. */
  waiting?: number;
  /** The Agents page shows chats as tabs (#4957). */
  tabs?: boolean;
  setWall: (update: (s: CommandWallState) => CommandWallState) => void;
  addOpen: boolean;
  setAddOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** A new agent, image session or terminal window on the wall. */
  onAdd: (kind: 'chat' | 'image' | 'video' | 'terminal') => void;
  /** Plugins' panels that may sit on the wall, for the + menu (#4333). */
  pluginPanels?: PluginCreateRow[];
  onPick?: (selection: AgentWindowSelection) => Promise<void>;
  /** Multi-agent picked in the View menu: opens the zones tour the first time. */
  onPickMultiAgent?: () => void;
}) {
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // In the desktop shell the controls share the title bar's row with the
  // Agents heading instead of costing a row of their own.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!hasAppChrome) return;
    // The native title bar is one row; narrow windows keep controls in-view.
    const wide = window.matchMedia('(min-width: 1100px)');
    // Recover if chrome remounts or replaces the portal host during navigation.
    // Watch only the host's direct ancestors (childList, no subtree): a whole-body
    // subtree observer also saw every streamed transcript node on the wall.
    const observer = new MutationObserver(() => update());
    const update = () => {
      const host = document.getElementById('command-titlebar-slot');
      setSlot(wide.matches ? host : null);
      observer.disconnect();
      let ancestor: HTMLElement | null = host?.parentElement ?? document.body;
      while (ancestor) {
        observer.observe(ancestor, { childList: true });
        ancestor = ancestor.parentElement;
      }
    };
    update();
    wide.addEventListener('change', update);
    return () => { wide.removeEventListener('change', update); observer.disconnect(); };
  }, []);

  const controls = (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${slot ? 'wall-toolbar-titlebar' : ''}`} data-wall-toolbar>
      {!hasAppChrome && <h1 className="view-title">{tx('Agents')}</h1>}
      <div className={`ml-auto flex flex-wrap items-center ${slot ? 'gap-2' : 'gap-3'}`}>

        {/* Adding to the wall, first in the row: an agent, an image session or a
            terminal of its own. An agent's Changes, Files and Browser live in that agent's own
            header beside Logs. The empty wall can still open the full picker. */}
        <div className="wall-add-bar" role="group" aria-label={tx('Add to the wall')}>
          <CreateMenu anchorRef={addButtonRef} onCreate={onAdd} onAddZone={() => setWall((w) => {
            const { root, id } = addZone(w.root, { edge: 'right' });
            return id ? { ...w, root, activeZone: id } : w;
          })} plugins={pluginPanels} onAddPlugin={(id) => setWall((w) => openWallPane(w, id as PaneKind, id))} />
        </div>
        {addOpen && onPick && <AgentWindowDropdown anchorRef={addButtonRef} onClose={() => setAddOpen(false)} onAdd={onPick} />}
        <PanelToggles wall={wall} setWall={setWall} waiting={waiting} />
        <WallViewMenu wall={wall} setWall={setWall} onPickMultiAgent={onPickMultiAgent} tabs={tabs} />
      </div>
    </div>
  );
  return slot ? createPortal(controls, slot) : controls;
}
