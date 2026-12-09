import { SubagentList } from '../components/SubagentList.js';
import { terminalPresentation } from '../components/terminalActivity.js';
import { HoverTip } from '../components/HoverTip.js';
import { CreateMenuRows, CreateRow } from '../components/CreateMenu.js';
import { NewChatGroupForm } from '../components/NewChatGroupForm.js';
import { ChatGroupTagPickerFor } from '../components/ChatGroupTagControls.js';
import { useChatGroupPrefs } from './useChatGroupPrefs.js';
import { ChatGroupDot } from '../components/ChatGroupDot.js';
import './chatGroups.css';
import { confirmDeletion } from '../components/DeleteConfirmation.js';
import { AgentPanelControls } from '../components/AgentPanelControls.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentEvent, ComputerStatus, Profile, SessionSummary, TerminalInfo, WorkspaceFolder } from '@nekko-agent/shared';
import { AUTO_MODEL_ID, computerIdOf } from '@nekko-agent/shared';
import { SidebarFileBrowser } from './SidebarFileBrowser.js';
import { ComputerGlyph, thisComputerName } from '../components/ComputerChip.js';
import { connectedTwin, syncedComputer, syncedHomes, withoutShadowedCopies } from '../syncedComputers.js';
import { useShallow } from 'zustand/react/shallow';
import { isDraftChat, useStore, type Workspace } from '../store.js';
import { runningSessionIds } from '../liveRuns.js';
import { localAgentStarts, onLocalAgentWorking } from '../workingAgents.js';
import { StatusIcon, WorkspaceCard, agentStatusOfLane, chatRenameTitle, type AgentStatus } from '../components/WorkspaceCard.js';
import { GroupActivity } from '../components/GroupActivity.js';
import { ChatFinder } from '../components/ChatFinder.js';
import { ArchiveIcon, CheckIcon, CopyIcon, PinIcon, PlusIcon, SearchIcon, SlidersIcon, TerminalIcon } from '../icons.js';
import { FolderOpenIcon, GfBotsIcon, GfImageIcon, GfRefreshIcon, GfTerminalIcon } from '../gentleface-icons.js';
import { SlideToggle, type SlideOption } from '../components/library/SlideToggle.js';
import { SHORTCUTS } from '../shortcuts.js';
import { ARCHIVE_ROW_ATTR, LEAVES_WHEN_EMPTY_ATTR, archiveWithExit, findArchiveRow } from '../archiveExit.js';
import { ContextMenu, ContextAction } from '../components/ContextMenu.js';
import { ModelPicker } from '../components/agent-console/ModelPicker.js';
import { selectWorkspaceRows } from './workspaceSelection.js';
import { sidebarWorkspaces, unopenedChats } from './unopenedChats.js';
import { archivedDate, archivedInGroup } from './archivedChats.js';
import { claimDragOver, dragOverClaimed, leftGroup, moveGroupBefore } from './groupDrag.js';
import { byPanelOrder, placeBeside, placeInPanelOrder, readPanelOrder, savePanelOrder, type DropSide } from './panelOrder.js';
import { dropAtY, dropSpace, type CardSlot, type DropAt } from './cardDragPreview.js';
import { AgentPanelViewMenu } from '../components/AgentPanelViewMenu.js';
import { refreshAgentData } from './refreshAgentData.js';
import { AGENT_DRAG_TYPE, endAgentDrag, isAgentDrag, startAgentDrag, useAgentDrag } from '../agentDrag.js';
import { assignChatGroupPlan, buildChatGroupIndex, chatGroupColorValue, chatGroupLabel, chatGroupSequence, clusterByChatGroup, createChatGroup, deleteChatGroupPlan, emptyChatGroups, moveChatGroup, pageChatGroupClusters, readChatGroupOrder, renameChatGroupPlan, saveChatGroupOrder, saveChatGroups, sortByChatGroupOrder, type ChatGroup, type ChatGroupCluster, type ChatGroupColor } from './chatGroups.js';
import { freshSessionPrs, prefetchSessionPrs } from './prefetchSessionPrs.js';
import { isLiveState, onLiveStateTick } from '../liveStateTicker.js';
import { CARD_ATTR, flyMovedCards, measureCards, type CardSpot } from './agentCardMotion.js';
import { useShown } from '../simpleMode.js';
import { moveChatsToProfile, profileOfChat, profilesEnabled, profilesOf } from '../profiles.js';
import { ProfileMark } from '../components/profiles/ProfileMark.js';
import { ProjectGlyph } from '../components/ProjectAvatar.js';
import { RowsSkeleton } from '../components/Skeleton.js';
import {
  AGENT_PANEL_SHOWS, DATE_GROUPS, activityAt, DRAFT_GROUP, NEEDS_INPUT_GROUP, STATUS_GROUPS, canReorder, compareCards, dateGroupOf, groupActivityOf, readAgentPanelShows, readAgentPanelView, saveAgentPanelShows, saveAgentPanelView, statusGroupOf, statusWithSubagents, wakeSourcesOf,
  type AgentPanelShows, type AgentPanelView, type SortableCard,
} from './agentPanelView.js';

/** A chat group's thin border, in its colour: the one place the panel draws a border, at the user's request. */
function groupBorder(color: string): React.CSSProperties {
  // Only a bar down the left edge.
  return { borderLeft: `2.25px solid color-mix(in srgb, ${color} 55%, transparent)` };
}

/** Something being dragged in the sidebar (a project or a workspace). */
/** `group` is the panel group a card was picked up in. */
type DragItem = { kind: 'project' | 'workspace'; id: string; ws: string | undefined; group?: string };

/**
 * One active agent in a sidebar group: an open workspace, or a chat that is
 * active but has no window open (`w` null). `key` is the workspace id, or
 * `CHAT_KEY` + the chat id for the latter.
 */
type Entry = { key: string; w: Workspace | null; s: SessionSummary | null; t: TerminalInfo | null };
const CHAT_KEY = 'chat:';
/** Where archived chats gather when the panel is not grouped by project. */
const ARCHIVED_GROUP = '__archived';
const PINNED_GROUP = '__pinned';

/** What a card sorts by: its chat, or its shell when it is a terminal. */
function sortable(e: Entry, status?: string): SortableCard {
  const at = e.s ? activityAt(e.s, status) : e.t?.createdAt ?? 0;
  return { title: e.s?.title ?? (e.t ? terminalPresentation(e.t).title : ''), updatedAt: at, createdAt: e.s?.createdAt ?? e.t?.createdAt ?? at, order: e.s?.order ?? e.t?.order };
}

/**
 * A card's key in the panel's manual order: its chat or terminal, which stays the
 * same when a window opens or closes on it (the entry key does not).
 */
function panelKey(e: Entry): string {
  return e.s ? 's:' + e.s.id : e.t ? 't:' + e.t.id : e.key;
}

/** One group the panel shows: a project, a status, a date range, or all of it. */
/** Beside a computer's group heading, which already names it. */
const COMPUTER_STATE_WORD: Record<ComputerStatus['state'], string> = { online: '', connecting: 'connecting', offline: 'offline', denied: 'removed', stale: 'needs pairing again', update: 'needs an update' };


type PanelGroup = {
  key: string;
  name: string;
  /** The project folder, when grouped by project. */
  ws?: WorkspaceFolder;
  /** The computer, when grouped by computer. */
  computer?: ComputerStatus;
  /** The profile, when grouped by profile. */
  profile?: Profile;
  items: Entry[];
  /** Archived chats folded under the group. */
  archived: SessionSummary[];
  /** No header: the "None" grouping is one plain list. */
  bare?: boolean;
};

/**
 * The workspace list's width, drag-resizable between a card's minimum and the
 * point where the list would crowd the windows it sits beside. Remembered like
 * the plan rail's open state: a per-window preference, not a setting.
 */
const SIDEBAR_MIN_W = 200;
const SIDEBAR_MAX_W = 480;
const SIDEBAR_DEFAULT_W = 256;
const SIDEBAR_W_KEY = 'nekko.wsSidebarWidth';

function clampSidebarWidth(px: number): number {
  return Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, Math.round(px)));
}

/** Manual sub-agent tree choices, kept across restarts. */
export const HIDDEN_SUBAGENTS_KEY = 'nekko.hiddenSubagents';
export const SHOWN_SUBAGENTS_KEY = 'nekko.shownSubagents';

// The panel's disclosure state outlives the panel: leaving it (Models, Settings,
// another view) and coming back, or restarting, leaves everything as it was left.
/** Panel groups folded away. */
export const COLLAPSED_GROUPS_KEY = 'nekko.agentPanelCollapsed';
/** Chat group sub-headings folded away, per panel group. */
export const COLLAPSED_CLUSTERS_KEY = 'nekko.agentPanelCollapsedClusters';
/** Groups whose archived chats are shown (a project's Show archived, the Archived fold). */
export const SHOW_ARCHIVED_KEY = 'nekko.agentPanelShowArchived';
/** Groups past their Show more, and archived lists past theirs. */
export const EXPANDED_GROUPS_KEY = 'nekko.agentPanelExpanded';
export const EXPANDED_ARCHIVED_KEY = 'nekko.agentPanelExpandedArchived';

function readStringSet(key: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return new Set(saved.filter((id): id is string => typeof id === 'string'));
  } catch { /* private mode or bad JSON */ }
  return new Set();
}

function saveStringSet(key: string, set: Set<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* private mode */ }
}

/** A set of keys held in state and saved to `localStorage` on every change. */
function usePersistedSet(key: string) {
  const [set, setState] = useState<Set<string>>(() => readStringSet(key));
  const update = useCallback((next: Set<string> | ((previous: Set<string>) => Set<string>)) => setState((previous) => {
    const value = typeof next === 'function' ? next(previous) : next;
    if (value !== previous) saveStringSet(key, value);
    return value;
  }), [key]);
  return [set, update] as const;
}

/** Where each list (Agents, Terminals, Files…) was scrolled to, so coming back to the panel lands there (this run only). */
const savedListScroll = new Map<string, number>();
/** For tests: forget the remembered scroll positions. */
export function resetAgentListScroll() { savedListScroll.clear(); }

function readSidebarWidth(): number {
  try {
    const saved = Number(localStorage.getItem(SIDEBAR_W_KEY));
    if (Number.isFinite(saved) && saved > 0) return clampSidebarWidth(saved);
  } catch { /* private mode */ }
  return SIDEBAR_DEFAULT_W;
}

/**
 * Sort by manual drag order when set, else by a fallback (recency for chats,
 * age for terminals). Manually-ordered items sort above never-dragged ones.
 */
function bySidebarOrder<T extends { order?: number }>(fallback: (x: T) => number) {
  return (a: T, b: T) => {
    if (a.order != null && b.order != null) return a.order - b.order;
    if (a.order != null) return -1;
    if (b.order != null) return 1;
    return fallback(a) - fallback(b);
  };
}

/** The project folder a workspace files under, read off whatever it is about. */
function projectOfWorkspace(w: Workspace, sessions: SessionSummary[], terminals: TerminalInfo[]): string | undefined {
  if (w.anchor.kind === 'chat') return sessions.find((s) => s.id === w.anchor.refId)?.workspaceId;
  if (w.anchor.kind === 'terminal') return terminals.find((t) => t.id === w.anchor.refId)?.workspaceId;
  return undefined;
}

/**
 * Fold an agent event into the per-session status (undefined = idle).
 *
 * A question or an approval parks the turn on you, so it reads as "needs your
 * input" until it is answered. While parked the run keeps streaming nothing, but
 * a stray token or step must not quietly flip the card back to "working" and
 * hide the ?, so only the events that end the wait (an answer, a tool result,
 * done, error) move it on. `undefined` keeps whatever the card showed.
 */
export function statusFromEvent(type: AgentEvent['type'], prev?: AgentStatus, turnStarted = false): AgentStatus | null | undefined {
  switch (type) {
    // News about the chat, not a turn: it can come after `done`, and nothing
    // would then clear a "working" it set (hub.rs files these as Kind::Meta).
    case 'session_meta': return turnStarted && prev !== 'input' ? 'working' : undefined;
    case 'compaction':
    case 'claude_code_background':
    case 'limit_reset': return undefined;
    case 'tool_approval_required':
    case 'question':
    case 'secret_request': return 'input';
    case 'question_resolved':
    case 'secret_resolved':
    case 'approval_resolved':
    case 'tool_result': return 'working';
    case 'error': return 'error';
    case 'done': return null;
    default: return prev === 'input' ? undefined : 'working';
  }
}

/** The switcher's segments: one Gentleface icon per kind of window. */
const SHOWS_ICON: Record<AgentPanelShows, (p: { className?: string }) => React.ReactElement> = {
  agents: GfBotsIcon,
  terminals: GfTerminalIcon,
  media: GfImageIcon,
  files: FolderOpenIcon,
};
const SHOWS_OPTIONS: ReadonlyArray<SlideOption<AgentPanelShows>> = AGENT_PANEL_SHOWS.map(({ id, label }) => {
  const Icon = SHOWS_ICON[id];
  return { id, label, content: <Icon className="h-4 w-4" /> };
});
/** What each window kind's empty panel says. */
const SHOWS_EMPTY: Record<AgentPanelShows, string> = {
  agents: 'No active agents',
  terminals: 'No terminals open',
  media: 'No photo or video chats',
  files: 'No folders connected',
};

type SidebarActions = {
  onOpenChat: (id: string) => void;
  onOpenTerminal: (id: string) => void;
  selectedId: string | null;
  onCreate: (kind: 'chat' | 'image' | 'video' | 'terminal', projectId?: string, shell?: string) => Promise<void>;
  /** Open a file, editable, in a window of its own (the Files view). */
  onOpenFile?: (path: string) => void;
  /** Files open in the agent windows, listed at the top of the Files view. */
  openFiles?: readonly string[];
  /** The file whose window is the active one. */
  activeFile?: string | null;
  /** Hide the panel; the Agents toolbar offers it back. */
  onClosePanel?: () => void;
  /** The colour of the zone showing each agent on the board, by chat or terminal id. */
  zoneTints?: Map<string, number>;
};

/**
 * The Agent board's panel beside the wall. A switcher at its top picks which
 * kind of window it lists: the agent cards (grouped), terminals, photo and
 * video chats, or a browser of the files in the connected folders.
 */
export function AgentSidebar({ onOpenChat, onOpenTerminal, selectedId, onCreate, onOpenFile, openFiles = [], activeFile, onClosePanel, zoneTints }: SidebarActions) {
  const [shows, setShowsState] = useState<AgentPanelShows>(readAgentPanelShows);
  const setShows = (next: AgentPanelShows) => { setShowsState(next); saveAgentPanelShows(next); };
  const {
    sessions: listedSessions, terminals, workspaces, settings,
    refreshSessions, refreshTerminals,
    reorderWorkspaces, layoutChats, layoutTerminals,
    archiveWorkspace, archiveChat,
  } = useStore(
    useShallow((s) => ({
      sessions: s.sessions,
      terminals: s.terminals,
      workspaces: s.workspaces,
      settings: s.settings,
      refreshSessions: s.refreshSessions,
      refreshTerminals: s.refreshTerminals,
      reorderWorkspaces: s.reorderWorkspaces,
      layoutChats: s.layoutChats,
      layoutTerminals: s.layoutTerminals,
      archiveWorkspace: s.archiveWorkspace,
      archiveChat: s.archiveChat,
    })),
  );
  // A chat a connected computer shows live and Nekko Cloud also synced here is listed once, live (#3143).
  const sessions = withoutShadowedCopies(listedSessions);
  const newChat = (projectId?: string) => onCreate('chat', projectId ?? activeProjectId());
  const activeProjectId = () => useStore.getState().activeProjectId ?? undefined;
  const newTerminal = (projectId?: string) => onCreate('terminal', projectId);
  const newTerminalWorkspace = (projectId?: string, shell?: string) => onCreate('terminal', projectId ?? activeProjectId(), shell);
  const newImageChat = () => onCreate('image', activeProjectId());
  const pendingProjectActions = useRef(new Set<string>());
  // Set while a group header's + or terminal button is pressed, so the row's
  // project drag does not start under it and eat the click.
  const pressingGroupAction = useRef(false);
  useEffect(() => {
    const release = () => { pressingGroupAction.current = false; };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('dragend', release, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('dragend', release, true);
    };
  }, []);
  const [pendingProjects, setPendingProjects] = useState<string[]>([]);
  const createInProject = async (kind: 'chat' | 'terminal', projectId: string | undefined, name: string) => {
    const key = projectId ?? '__none';
    if (pendingProjectActions.current.has(key)) return;
    pendingProjectActions.current.add(key);
    setPendingProjects([...pendingProjectActions.current]);
    try {
      if (kind === 'chat') await newChat(projectId);
      else await newTerminal(projectId);
      setMobileNav(false);
    } catch (error) {
      useStore.getState().pushToast('error', `Could not ${kind === 'chat' ? 'create an agent' : 'open a terminal'} in ${name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      pendingProjectActions.current.delete(key);
      setPendingProjects([...pendingProjectActions.current]);
    }
  };
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{x: number; y: number; ids: string[]; model?: boolean; group?: boolean; profile?: boolean} | null>(null);
  const profileSettings = useStore((s) => s.settings);
  const sessionsLoaded = useStore((s) => s.sessionsLoaded);
  const profileChoices = profilesEnabled(profileSettings) ? profilesOf(profileSettings) : [];
  // Archived rows select on their own: their menu (Restore, Delete forever) is
  // not the active rows' menu, so the two selections never mix.
  const [selectedArchivedIds, setSelectedArchivedIds] = useState<string[]>([]);
  const archivedAnchor = useRef<string | null>(null);
  const [archivedMenu, setArchivedMenu] = useState<{ x: number; y: number; ids: string[]; group?: boolean } | null>(null);
  // Chat groups the user made, which can have no chats yet; the known groups also include every chat's own.
  const { defined: definedGroups, updateDefined: updateDefinedGroups } = useChatGroupPrefs();
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; group: ChatGroup } | null>(null);
  const [namingGroup, setNamingGroup] = useState(false);
  const [copiedChatId, setCopiedChatId] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The chat whose card title is a text field, from the pencil or the menu's Rename.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renameChat = async (id: string, typed: string | null) => {
    setRenamingId(null);
    const title = chatRenameTitle(typed, sessions.find((s) => s.id === id)?.title);
    if (!title) return;
    try {
      const saved = await window.nekko.setSessionOptions(id, { title });
      if (!saved) throw new Error('Chat no longer exists');
      // An open pane's header shows its own copy of the chat.
      window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id, session: saved } }));
      await refreshSessions();
    } catch (e) { useStore.getState().pushToast('error', `Could not rename the chat: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const selectRow = (e: React.MouseEvent, id: string) => {
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) { setSelected([]); anchor.current = id; return false; }
    e.preventDefault(); e.stopPropagation();
    const rows = groups.filter(g => !collapsed.has(g.key)).flatMap(g => openRows(g).flatMap(e => e.s ? [e.s.id] : []));
    setSelectedArchivedIds([]);
    setSelected(prev => selectWorkspaceRows(prev, rows, id, anchor.current, e.shiftKey));
    if (!e.shiftKey) anchor.current = id;
    return true;
  };
  const contextRow = (e: React.MouseEvent, id: string) => { e.preventDefault(); e.stopPropagation(); const ids = selected.includes(id) ? selected.filter(x => sessions.some(s => s.id === x)) : [id]; setSelectedArchivedIds([]); setArchivedMenu(null); setSelected(ids); setMenu({x:e.clientX,y:e.clientY,ids}); };
  const setChatsPinned = async (ids: string[], pinned: boolean) => {
    setMenu(null);
    setSelected([]);
    await Promise.all(ids.map(async (id) => {
      try {
        const saved = await window.nekko.setSessionOptions(id, { pinned });
        if (!saved) throw new Error('Chat no longer exists');
        window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id, session: saved } }));
      } catch (e) { useStore.getState().pushToast('error', `Could not ${pinned ? 'pin' : 'unpin'} the chat: ${e instanceof Error ? e.message : String(e)}`); }
    }));
    await refreshSessions().catch((e) => useStore.getState().pushToast('error', `Could not refresh chats: ${String(e)}`));
  };
  const unpinSelection = menu?.ids.every((id) => sessions.some((s) => s.id === id && s.pinned));
  /** Ctrl/Cmd-click toggles an archived row, Shift-click takes the range of archived rows on show. */
  const selectArchivedRow = (e: React.MouseEvent, id: string) => {
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) { setSelectedArchivedIds([]); archivedAnchor.current = id; return false; }
    e.preventDefault(); e.stopPropagation();
    const rows = groups.flatMap((g) => archivedRowsShown(g) ? openArchivedRows(g).map((s) => s.id) : []);
    setSelected([]);
    setSelectedArchivedIds((prev) => selectWorkspaceRows(prev, rows, id, archivedAnchor.current, e.shiftKey));
    if (!e.shiftKey) archivedAnchor.current = id;
    return true;
  };
  const contextArchivedRow = (e: React.MouseEvent, id: string) => {
    e.preventDefault(); e.stopPropagation();
    const ids = selectedArchivedIds.includes(id) ? selectedArchivedIds.filter((x) => sessions.some((s) => s.id === x && s.archivedAt)) : [id];
    setMenu(null); setSelected([]); setSelectedArchivedIds(ids);
    setArchivedMenu({ x: e.clientX, y: e.clientY, ids });
  };
  const restoreArchived = async (ids: string[]) => {
    setArchivedMenu(null);
    // One chat opens as it comes back, as from the reader; a batch only returns to the list.
    await Promise.all(ids.map((id) => useStore.getState().restoreChat(id, ids.length === 1)));
    setSelectedArchivedIds([]);
  };
  const deleteArchived = async (ids: string[]) => {
    setArchivedMenu(null);
    if (ids.length > 1 && !await confirmDeletion(`Delete ${ids.length} chats forever? They cannot be recovered.`)) return;
    await Promise.all(ids.map((id) => useStore.getState().deleteChatForever(id, ids.length > 1)));
    setSelectedArchivedIds([]);
  };
  const doCopyId = (id: string) => {
    void navigator.clipboard?.writeText(id).then(() => {
      if (copiedTimerRef.current != null) clearTimeout(copiedTimerRef.current);
      setCopiedChatId(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedChatId(false);
        copiedTimerRef.current = null;
      }, 1500);
    });
  };
  const runAction = async (action: 'archive' | 'delete' | 'stop' | 'continue', ids: string[]) => {
    setMenu(null);
    if (action === 'delete' && !await confirmDeletion('Permanently delete ' + ids.length + ' chat(s)? This cannot be undone.')) return;
    await Promise.all(ids.map(async (id) => {
      try {
        if (action === 'archive') await archiveWithExit(findArchiveRow(id), async () => { await archiveChat(id); return !useStore.getState().sessions.some((s) => s.id === id && !s.archivedAt); });
        if (action === 'delete') await useStore.getState().deleteChatForever(id, true);
        if (action === 'stop' && statuses.has(id)) await window.nekko.abortChat(id);
        if (action === 'continue' && !statuses.has(id)) { const s = await window.nekko.getSession(id); if (!s?.providerId || !s.modelId || s.autoModel) throw new Error('Choose a specific model before continuing this chat.'); if (!s.messages.some(m => m.role === 'user')) throw new Error('This chat has no prompt to continue.'); await window.nekko.sendChat({sessionId:id,providerId:s.providerId,modelId:s.modelId,text:'',resume:true}); }
      } catch(e) { useStore.getState().pushToast('error', id + ': ' + String(e)); }
    }));
    await refreshSessions(); setSelected([]);
  };
  // Put chats in a chat group (stored by its id), or take them out of theirs (null). One failure does not stop the rest.
  const assignChatGroup = (ids: string[], group: ChatGroup | null) => {
    const plan = assignChatGroupPlan(definedGroups, group);
    if (plan.defined.length !== definedGroups.length) updateDefinedGroups(plan.defined);
    setMenu(null); setArchivedMenu(null);
    saveGroupOn(ids, plan.value);
  };
  const saveGroupOn = (ids: string[], chatGroup: string | null) => {
    void saveChatGroups(ids, chatGroup, (id, patch) => window.nekko.setSessionOptions(id, patch),
      (id, session) => window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id, session } }))).then((failed) => {
      failed.forEach(({ id, reason }) => useStore.getState().pushToast('error', id + ': ' + String(reason)));
      void refreshSessions();
    });
  };
  const createGroup = (name: string | null, color: ChatGroupColor) => { const made = createChatGroup(definedGroups, { name, color }); if (made) updateDefinedGroups(made.defined); };
  /** A group's colour as CSS. */
  const groupColorOf = (group: ChatGroup) => chatGroupColorValue(group.color);
  /** Edit group: the name and the colour are saved together, in one write of the prefs. */
  const editGroup = (from: ChatGroup, typed: string | null, color: ChatGroupColor) => {
    setGroupMenu(null);
    const plan = renameChatGroupPlan(definedGroups, sessions, from, typed, undefined, color);
    updateDefinedGroups(plan.defined);
    if (plan.ids.length > 0) saveGroupOn(plan.ids, plan.value);
  };
  const deleteGroup = async (group: ChatGroup) => {
    setGroupMenu(null);
    const plan = deleteChatGroupPlan(definedGroups, sessions, group);
    if (plan.ids.length > 0 && !await confirmDeletion(`Delete the group "${group.name ?? 'Untitled group'}"? Its ${plan.ids.length} chat${plan.ids.length === 1 ? '' : 's'} stay where they are.`)) return;
    updateDefinedGroups(plan.defined);
    if (plan.ids.length > 0) saveGroupOn(plan.ids, null);
  };
  /** The chats a drop of the dragged chat moves: the whole selection when the dragged chat is part of it. */
  const droppedChats = (draggedId: string) =>
    (selected.includes(draggedId) ? selected : [draggedId]).flatMap((id) => sessions.filter((s) => s.id === id));
  /** Dropping a dragged chat (or its whole selection) on a chat group puts it there. */
  const chatGroupDrop = (group: ChatGroup) => {
    const target = 'chatgroup:' + group.key;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!isAgentDrag(e)) return;
        // No stopPropagation: the dragged chip follows the pointer from a
        // document-level dragover listener (CommandWall), and stopping the event
        // here froze the chip over the group. Claim it instead, so the project
        // bucket around the group does not light up as well.
        e.preventDefault();
        claimDragOver(e);
        e.dataTransfer.dropEffect = 'move';
        if (dropTarget !== target) setDropTarget(target);
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => { if (leftGroup(e.currentTarget, e.relatedTarget) && dropTarget === target) setDropTarget(null); },
      onDrop: (e: React.DragEvent) => {
        if (!isAgentDrag(e)) return;
        e.preventDefault(); e.stopPropagation();
        let dragged: { kind?: string; id?: string } = {};
        try { dragged = JSON.parse(e.dataTransfer.getData(AGENT_DRAG_TYPE)); } catch { /* not ours */ }
        endDrag(); endAgentDrag();
        if (dragged.kind !== 'chat' || !dragged.id) return;
        // A chat already stored in this group is left alone: rewriting the same value
        // would bump its update time and move it in the list.
        const ids = droppedChats(dragged.id).filter((s) => s.chatGroup !== group.value).map((s) => s.id);
        if (ids.length > 0) assignChatGroup(ids, group);
      },
      active: dropTarget === target,
    };
  };

  /**
   * Dropping a dragged chat on a status group (or on its ungrouped rows) takes it
   * out of its chat group. The status itself is derived from the chat's state, so
   * the drop cannot move it between status groups.
   */
  const ungroupDrop = (bucketKey: string) => {
    const target = 'ungroup:' + bucketKey;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!isAgentDrag(e) || dragOverClaimed(e)) return;
        // Only a chat in a chat group (or a selection holding one) has anything to drop
        // here; anything else gets no highlight and passes to the list.
        const carried = useAgentDrag.getState().drag;
        if (!carried || carried.kind !== 'chat' || !droppedChats(carried.id).some((s) => s.chatGroup)) return;
        e.preventDefault();
        claimDragOver(e);
        e.dataTransfer.dropEffect = 'move';
        if (dropTarget !== target) setDropTarget(target);
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => { if (leftGroup(e.currentTarget, e.relatedTarget) && dropTarget === target) setDropTarget(null); },
      onDrop: (e: React.DragEvent) => {
        if (!isAgentDrag(e)) return;
        e.preventDefault(); e.stopPropagation();
        let dragged: { kind?: string; id?: string } = {};
        try { dragged = JSON.parse(e.dataTransfer.getData(AGENT_DRAG_TYPE)); } catch { /* not ours */ }
        endDrag(); endAgentDrag();
        if (dragged.kind !== 'chat' || !dragged.id) return;
        const ids = droppedChats(dragged.id).filter((s) => s.chatGroup).map((s) => s.id);
        if (ids.length > 0) assignChatGroup(ids, null);
      },
      active: dropTarget === target,
    };
  };

  // Seeded from the app-wide fold of agent events, so a chat already working
  // is marked so on the first frame; the host confirms on mount for runs that
  // began before this window did.
  // A send from a chat pane counts too: the engine says nothing until the
  // model's first token, which for Claude Code can be many seconds, and a sent
  // chat with no status would sit in Done meanwhile.
  const [statuses, setStatuses] = useState<Map<string, AgentStatus>>(() => new Map([...runningSessionIds(), ...localAgentStarts()].map((id) => [id, 'working' as AgentStatus])));
  useEffect(() => onLocalAgentWorking((id, working) => setStatuses((prev) => {
    if (working ? prev.has(id) : prev.get(id) !== 'working') return prev;
    const m = new Map(prev);
    if (working) m.set(id, 'working'); else m.delete(id);
    return m;
  })), []);
  useEffect(() => {
    window.nekko.runningSessions().then((ids) => setStatuses((prev) => {
      const missing = ids.filter((id) => !prev.has(id));
      if (missing.length === 0) return prev;
      const m = new Map(prev);
      for (const id of missing) m.set(id, 'working');
      return m;
    })).catch(() => {});
    // A question or approval asked before this view mounted (a view switch, a
    // reload) has already sent its event; the host still holds it, so ask.
    window.nekko.pendingInput().then((pending) => setStatuses((prev) => {
      const waiting = Object.keys(pending ?? {}).filter((id) => prev.get(id) !== 'input');
      if (waiting.length === 0) return prev;
      const m = new Map(prev);
      for (const id of waiting) m.set(id, 'input');
      return m;
    })).catch(() => {});
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlight = useRef(false);
  const refresh = async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    const { refreshSessions, pushToast } = useStore.getState();
    try {
      const { warnings, running, pending, synced } = await refreshAgentData(window.nekko, refreshSessions);
      setStatuses((prev) => {
        const next = new Map(prev);
        for (const id of running) if (!next.has(id)) next.set(id, 'working');
        for (const id of pending) next.set(id, 'input');
        return next;
      });
      pushToast(warnings.length ? 'error' : 'success', warnings.join(' ') || (synced ? 'Sync checked. Agent activity refreshed.' : 'Agent activity refreshed. Cloud sync is not active.'));
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  };
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // Folds and expansions outlive the panel: going to Models and back leaves each as it was left.
  const [collapsed, setCollapsed] = usePersistedSet(COLLAPSED_GROUPS_KEY);
  const [collapsedClusters, setCollapsedClusters] = usePersistedSet(COLLAPSED_CLUSTERS_KEY);
  const [hiddenSubagents, setHiddenSubagents] = usePersistedSet(HIDDEN_SUBAGENTS_KEY);
  const [shownSubagents, setShownSubagents] = usePersistedSet(SHOWN_SUBAGENTS_KEY);
  const setSubagentsHidden = (id: string, hidden: boolean, hiddenByDefault: boolean) => {
    const setOverride = (previous: Set<string>, enabled: boolean) => {
      if (previous.has(id) === enabled) return previous;
      const next = new Set(previous);
      if (enabled) next.add(id); else next.delete(id);
      return next;
    };
    setHiddenSubagents((previous) => setOverride(previous, hidden && !hiddenByDefault));
    setShownSubagents((previous) => setOverride(previous, !hidden && hiddenByDefault));
  };
  /** Groups whose archived chats are expanded under their active ones. */
  const archiveTipSessionId = useStore((s) => s.archiveTipSessionId);
  const computers = useStore((s) => s.computers);
  const homes = syncedHomes(sessions);
  const computersShown = useShown('computers', { computers: computers.length > 0 || homes.length > 0 });
  const computerCatalogs = useStore((s) => s.computerCatalogs);
  const showTips = useStore((s) => s.settings?.showTips !== false);
  const [showArchived, setShowArchived] = usePersistedSet(SHOW_ARCHIVED_KEY);
  /** Expansion is per grouping and list; changing the grouping starts it over. */
  const [expandedGroups, setExpandedGroups] = usePersistedSet(EXPANDED_GROUPS_KEY);
  const [expandedArchived, setExpandedArchived] = usePersistedSet(EXPANDED_ARCHIVED_KEY);
  const [sidebarW, setSidebarW] = useState(readSidebarWidth);
  const saveSidebarW = (px: number) => {
    const w = clampSidebarWidth(px);
    setSidebarW(w);
    try { localStorage.setItem(SIDEBAR_W_KEY, String(w)); } catch { /* private mode */ }
  };
  // What the panel groups by, its order, and what it shows (the sliders menu).
  const [view, setViewState] = useState<AgentPanelView>(readAgentPanelView);
  const setView = (next: AgentPanelView) => {
    if (next.groupBy !== view.groupBy) { setExpandedGroups(new Set()); setExpandedArchived(new Set()); }
    setViewState(next); saveAgentPanelView(next);
  };
  const [viewMenu, setViewMenu] = useState<{ x: number; y: number } | null>(null);
  const closeViewMenu = React.useCallback(() => setViewMenu(null), []);
  const viewButtonRef = useRef<HTMLButtonElement>(null);
  const openViewMenuFromButton = () => {
    const r = viewButtonRef.current?.getBoundingClientRect();
    if (r) setViewMenu((open) => (open ? null : { x: r.left, y: r.bottom + 6 }));
  };
  const reorderable = canReorder(view);
  // Manual order outside project grouping (and in the Terminals and media lists).
  const [panelOrder, setPanelOrderState] = useState<string[]>(readPanelOrder);
  const setPanelOrder = (next: string[]) => { setPanelOrderState(next); savePanelOrder(next); };
  // The chat groups' own order: always manual, whatever the sort (see chatGroupSequence).
  const [chatGroupOrder, setChatGroupOrderState] = useState<string[]>(readChatGroupOrder);
  const setChatGroupOrder = (next: string[]) => { setChatGroupOrderState(next); saveChatGroupOrder(next); };
  /** The chat group whose heading is being dragged, and where it would land. */
  const [groupDrag, setGroupDrag] = useState<string | null>(null);
  const [groupDropAt, setGroupDropAt] = useState<{ key: string; side: DropSide } | null>(null);
  const [mobileNav, setMobileNav] = useState(false);
  const archiveDestinationRef = useRef<HTMLButtonElement>(null);
  // Reveal the existing destination without expanding archived chats or taking focus.
  useEffect(() => {
    if (!showTips || !archiveTipSessionId) return;
    const chat = sessions.find((s) => s.id === archiveTipSessionId && s.archivedAt);
    if (!chat) return;
    const group = view.groupBy === 'project' ? chatGroupOf(chat) : ARCHIVED_GROUP;
    setCollapsed((previous) => {
      if (!previous.has(group)) return previous;
      const next = new Set(previous); next.delete(group); return next;
    });
    if (window.innerWidth < 768) setMobileNav(true);
  }, [archiveTipSessionId, showTips, sessions, view.groupBy]);
  useLayoutEffect(() => {
    if (!showTips || !archiveTipSessionId) return;
    const frame = requestAnimationFrame(() => {
      archiveDestinationRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [archiveTipSessionId, showTips, mobileNav, collapsed]);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [drag, setDrag] = useState<DragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // A card carried into order: where it will land, and each group's card places as
  // they were before anything moved (measured as the pointer first enters the group).
  const [dropAt, setDropAt] = useState<(DropAt & { group: string }) | null>(null);
  const cardSlots = useRef(new Map<string, CardSlot[]>());
  // By project the order is saved by the host; until it answers, each group it
  // changes shows its new order, so the dropped card does not hop back for a moment.
  const [pendingBuckets, setPendingBuckets] = useState<Map<string, string[]> | null>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const newMenuPopRef = useRef<HTMLDivElement>(null);
  const newMenuButtonRef = useRef<HTMLButtonElement>(null);
  const newMenuTimer = useRef<number>(0);
  // Typing a group's name keeps the menu open, whatever the pointer does.
  const namingGroupRef = useRef(false);
  namingGroupRef.current = namingGroup;
  useEffect(() => { if (!newMenuOpen) setNamingGroup(false); }, [newMenuOpen]);
  const finderOpen = useStore((s) => s.chatFinderOpen);
  const finderButtonRef = useRef<HTMLButtonElement>(null);
  const closeFinder = useCallback(() => useStore.setState({ chatFinderOpen: false }), []);
  useEffect(() => {
    if (finderOpen && window.matchMedia('(max-width: 767px)').matches) setMobileNav(true);
  }, [finderOpen]);

  // The menu renders in a portal at the document root, positioned under the +.
  // The panel clips its overflow and the wall's windows stack above it, so a
  // menu drawn inside the panel was cut off or hidden behind them.
  const [newMenuPos, setNewMenuPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!newMenuOpen) return;
    const place = () => {
      const r = newMenuButtonRef.current?.getBoundingClientRect();
      if (!r) return;
      const width = newMenuPopRef.current?.getBoundingClientRect().width ?? 256;
      setNewMenuPos({ top: r.bottom + 6, left: Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [newMenuOpen, namingGroup]);

  useEffect(() => { refreshTerminals(); }, [refreshTerminals]);

  // Close the "+" create menu on an outside click.
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node;
      if (newMenuRef.current && !newMenuRef.current.contains(target) && !newMenuPopRef.current?.contains(target)) setNewMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  useEffect(() => () => window.clearTimeout(newMenuTimer.current), []);

  /**
   * The create menu opens on hover, like the split compass does: starting a new
   * agent is the most common thing anyone does here, and it should not cost a
   * click to find out what the "+" offers. Leaving starts a short grace period
   * instead of closing outright, so the gap between the button and the menu is
   * crossable with an ordinary hand.
   */
  const openNewMenu = () => {
    window.clearTimeout(newMenuTimer.current);
    setNewMenuOpen(true);
  };
  const closeNewMenuSoon = () => {
    window.clearTimeout(newMenuTimer.current);
    newMenuTimer.current = window.setTimeout(() => { if (!namingGroupRef.current) setNewMenuOpen(false); }, 220);
  };
  const closeNewMenu = () => {
    window.clearTimeout(newMenuTimer.current);
    setNewMenuOpen(false);
  };

  // Derive each session's status (working / needs-input / error / idle) from its
  // agent events for the sidebar cards + window strips, and surface freshly
  // spawned sub-agents by refreshing the list when an unknown id appears.
  useEffect(() => {
    const known = new Set(sessions.map((s) => s.id));
    const off = window.nekko.onAgentEvent((e: AgentEvent) => {
      setStatuses((prev) => {
        const next = statusFromEvent(e.type, prev.get(e.sessionId), e.type === 'session_meta' && e.turnStarted);
        // Most events (every token) leave the status as it was; keeping the
        // same Map then means the view, and every pane in it, does not re-render.
        if (next === undefined || (next === null ? !prev.has(e.sessionId) : prev.get(e.sessionId) === next)) return prev;
        const m = new Map(prev);
        if (next === null) m.delete(e.sessionId);
        else m.set(e.sessionId, next);
        return m;
      });
      if (!known.has(e.sessionId)) { known.add(e.sessionId); refreshSessions(); }
    });
    return off;
  }, [sessions, refreshSessions]);

  const childrenOf = useMemo(() => {
    const m = new Map<string, SessionSummary[]>();
    for (const s of sessions) if (s.parentSessionId && !s.archivedAt) {
      const arr = m.get(s.parentSessionId) ?? [];
      arr.push(s);
      m.set(s.parentSessionId, arr);
    }
    for (const kids of m.values()) kids.sort((a, b) => a.createdAt - b.createdAt);
    return m;
  }, [sessions]);
  // A sub-agent has no card of its own: its question, or its work, lifts the parent's.
  const ownStatus = (s: SessionSummary): AgentStatus | undefined => statuses.get(s.id) ?? (s.queue?.length ? 'working' : undefined);
  const chatStatus = (s: SessionSummary): AgentStatus | undefined =>
    statusWithSubagents(ownStatus(s), (childrenOf.get(s.id) ?? []).map(ownStatus));

  // Closing a workspace only closes its windows, not the saved conversation.
  // Keep those chats reachable without reopening every transcript at startup.
  // A sub-agent of an archived chat stays with it, not a card of its own: chats
  // archived before the engine archived their sub-agents too left them live.
  const visibleChildIds = useMemo(() => new Set(sessions
    .filter((s) => !s.parentSessionId)
    .flatMap((s) => (childrenOf.get(s.id) ?? []).map((kid) => kid.id))), [sessions, childrenOf]);
  const savedChats = useMemo(() => unopenedChats(sessions, workspaces, visibleChildIds), [sessions, workspaces, visibleChildIds]);
  const listedWorkspaces = useMemo(() => sidebarWorkspaces(workspaces, visibleChildIds), [workspaces, visibleChildIds]);

  const toggleCollapse = (id: string) =>
    setCollapsed((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const sessionOf = (w: Workspace) =>
    (w.anchor.kind === 'chat' ? sessions.find((s) => s.id === w.anchor.refId) : undefined) ?? null;
  const terminalOf = (w: Workspace) =>
    (w.anchor.kind === 'terminal' ? terminals.find((t) => t.id === w.anchor.refId) : undefined) ?? null;

  const projectOf = (w: Workspace): string => projectOfWorkspace(w, sessions, terminals) ?? '__none';

  // Project buckets: a "General" bucket for project-less work (kept at the top,
  // hidden when empty), then one bucket per project folder.
  const remoteFolders = useMemo(() => computers.flatMap((c) => computerCatalogs[c.id]?.workspaces ?? []), [computers, computerCatalogs]);
  const buckets: Array<{ ws?: WorkspaceFolder; key: string; name: string }> = [
    { key: '__none', name: 'General' },
    ...(settings?.workspaces ?? []).map((w) => ({ ws: w, key: w.id, name: w.name })),
    // Same-named projects on two computers are two checkouts: two groups.
    ...remoteFolders.map((w) => ({ ws: w, key: w.id, name: `${w.name} · ${computers.find((c) => c.id === computerIdOf(w.id))?.name ?? ''}` })),
  ];

  const chatGroupOf = (s: SessionSummary): string =>
    settings?.workspaces.some((p) => p.id === s.workspaceId) || remoteFolders.some((p) => p.id === s.workspaceId) ? (s.workspaceId as string) : '__none';

  /**
   * Every active agent in a bucket: open workspaces and chats that are not
   * open in one alike, in the order their chats or terminals were dragged
   * into. A chat stays in this list until it is archived; closing its
   * windows does not demote it to a second-class list.
   */
  const bucketEntries = (key: string): Entry[] =>
    [
      ...listedWorkspaces.filter((w) => w.anchor.kind !== 'terminal' && projectOf(w) === key).map((w): Entry => ({ key: w.id, w, s: sessionOf(w), t: terminalOf(w) })),
      ...terminals.filter((t) => !t.id.startsWith('agent_') && !t.agentSessionId && (buckets.some((b) => b.key === t.workspaceId) ? t.workspaceId : '__none') === key).map((t): Entry => ({ key: 'terminal:' + t.id, w: null, s: null, t })),
      ...savedChats.filter((s) => chatGroupOf(s) === key).map((s): Entry => ({ key: CHAT_KEY + s.id, w: null, s, t: null })),
    ]
      // Recency is the time the card shows (last reply), never the save time: filing a chat saves it.
      .map((e) => ({ e, order: e.s?.order ?? e.t?.order, at: e.s ? -activityAt(e.s, chatStatus(e.s)) : e.t?.createdAt ?? 0 }))
      .sort(bySidebarOrder<{ order?: number; at: number }>((x) => x.at))
      .map((x) => x.e);
  const findEntry = (key: string): Entry | null =>
    buckets.flatMap((b) => bucketEntries(b.key)).find((e) => e.key === key) ?? null;

  /**
   * The groups on screen, as the view menu arranges them. Grouped by project
   * in manual order this is exactly the bucket list drag-and-drop writes to;
   * every other arrangement is a read-only view of the same cards.
   */
  const utilityKind = (e: Entry) => e.t ? 'terminal' : (e.s?.chatType === 'image' || e.s?.chatType === 'video') ? 'media' : null;
  const shown = (e: Entry) => !utilityKind(e) && (view.showAutomations || !e.s?.taskId);
  const shownArchived = (s: SessionSummary) => view.showAutomations || !s.taskId;
  // Manual order: by project the buckets are already in their saved order; everywhere
  // else the panel's own order, newest first (by the time the card shows) for cards never dragged.
  const byProjectOrder = view.groupBy === 'project' && shows === 'agents';
  const sortCards = (items: Entry[]) => {
    const byTime = compareCards(view.sortBy === 'manual' ? { sortBy: 'updated', direction: 'desc' } : view);
    const cmp = (a: Entry, b: Entry) => byTime(sortable(a, a.s ? chatStatus(a.s) : undefined), sortable(b, b.s ? chatStatus(b.s) : undefined));
    return [...items].sort(view.sortBy === 'manual' ? byPanelOrder(panelOrder, panelKey, cmp) : cmp);
  };
  const order = (items: Entry[]) => (view.sortBy === 'manual' && byProjectOrder ? items : sortCards(items));
  const utilityEntries = buckets.flatMap((b) => bucketEntries(b.key));
  // Terminals and photo and video chats each have their own view in the switcher.
  const utilityGroup = (kind: 'terminal' | 'media', key: string, name: string): PanelGroup[] => {
    const own = utilityEntries.filter((e) => utilityKind(e) === kind);
    const items = order(own);
    return items.length > 0 ? [{ key, name, items, archived: [], bare: true }] : [];
  };
  const isPinned = (e: Entry) => !!e.s?.pinned && !e.s.archivedAt;
  const agentGroups = (): PanelGroup[] => {
    if (view.groupBy === 'project') {
      const entryByKey = new Map(utilityEntries.map((e) => [e.key, e]));
      return buckets.flatMap((b): PanelGroup[] => {
        const pending = pendingBuckets?.get(b.key);
        const items = pending
          ? pending.flatMap((k) => { const e = entryByKey.get(k); return e && shown(e) && !isPinned(e) ? [e] : []; })
          : order(bucketEntries(b.key).filter((e) => shown(e) && !isPinned(e)));
        const archived = archivedInGroup(sessions, b.key, chatGroupOf).filter(shownArchived);
        const empty = items.length === 0 && archived.length === 0;
        // While a chat is dragged, every group shows, empty ones too, so there is
        // somewhere to drop it out of its project (General included).
        const chatDragging = drag?.kind === 'workspace';
        if (empty && !chatDragging && (b.key === '__none' || !view.showEmptyGroups)) return [];
        return [{ key: b.key, name: b.name, ws: b.ws, items, archived }];
      });
    }
    // Across projects, so General (where other computers' synced chats file) can't bury this one's newest under a group's 20-card cut (#3355).
    const all = view.sortBy === 'manual'
      ? sortCards(utilityEntries.filter((e) => shown(e) && !isPinned(e)))
      : utilityEntries.filter((e) => shown(e) && !isPinned(e)).sort((a, b) => compareCards(view)(sortable(a), sortable(b)));
    const archived = archivedInGroup(sessions, '*', () => '*').filter(shownArchived);
    const archivedGroups: PanelGroup[] = archived.length > 0 ? [{ key: ARCHIVED_GROUP, name: 'Archived', items: [], archived }] : [];
    if (view.groupBy === 'none') return [{ key: 'all', name: 'All agents', items: all, archived: [], bare: true }, ...archivedGroups];
    if (view.groupBy === 'computer' && computersShown) {
      const here = (e: Entry) => !computerIdOf(e.s?.id) && !e.s?.home;
      // A synced chat joins the connected computer of the same name, or its own group (#3143).
      const twinOf = (e: Entry) => (e.s?.home ? connectedTwin(e.s.home, computers) : null);
      const onlySynced = homes.filter((h) => !connectedTwin(h, computers));
      return [
        { key: 'computer:here', name: thisComputerName(), items: all.filter(here), archived: [] },
        ...computers.map((c): PanelGroup => ({ key: 'computer:' + c.id, name: c.name, computer: c, items: all.filter((e) => computerIdOf(e.s?.id) === c.id || twinOf(e)?.id === c.id), archived: [] })),
        ...onlySynced.map((h): PanelGroup => ({ key: 'computer:cloud:' + h.deviceId, name: syncedComputer(h, computers).name, items: all.filter((e) => e.s?.home?.deviceId === h.deviceId && !twinOf(e)), archived: [] }))
          // A synced computer has a group while it has active chats here (its archived ones are under Archived).
          .filter((g) => g.items.length > 0 || view.showEmptyGroups),
        ...archivedGroups,
      ];
    }
    // Profiles, slice 2: a group per profile, in the profiles' order (a chat with none is the first profile's).
    if (view.groupBy === 'profile' && profileChoices.length > 1) {
      return [
        ...profileChoices.map((p): PanelGroup => ({ key: 'profile:' + p.id, name: p.name, profile: p, items: all.filter((e) => profileOfChat(profileChoices, e.s?.profileId).id === p.id), archived: [] }))
          .filter((g) => g.items.length > 0 || view.showEmptyGroups),
        ...archivedGroups,
      ];
    }
    const groupOf = view.groupBy === 'status'
      ? (e: Entry) => statusGroupOf(e.s, e.s ? chatStatus(e.s) : undefined)
      : (e: Entry) => { const c = sortable(e, e.s ? chatStatus(e.s) : undefined); return dateGroupOf(view.sortBy === 'created' ? c.createdAt : c.updatedAt, now); };
    const defs = view.groupBy === 'status' ? STATUS_GROUPS : DATE_GROUPS;
    return [
      ...defs.flatMap((d): PanelGroup[] => {
        const items = all.filter((e) => groupOf(e) === d.key);
        return items.length > 0 || (view.showEmptyGroups && d.key !== DRAFT_GROUP && d.key !== NEEDS_INPUT_GROUP) ? [{ key: d.key, name: d.name, items, archived: [] }] : [];
      }),
      ...archivedGroups,
    ];
  };
  /**
   * Whether a group leaves the panel when its last active card goes (#2187), so
   * archiving that card folds the group with it. A project keeps its heading (its
   * archived chats fold under it), and so do the panel's fixed groups.
   */
  const leavesWhenEmpty = (g: PanelGroup) => {
    if (g.key === PINNED_GROUP) return true;
    if (g.bare || g.key === ARCHIVED_GROUP || view.groupBy === 'project' || view.groupBy === 'none') return false;
    if (view.groupBy === 'computer' && computersShown) return g.key.startsWith('computer:cloud:') && !view.showEmptyGroups;
    return !view.showEmptyGroups || g.key === DRAFT_GROUP || g.key === NEEDS_INPUT_GROUP;
  };
  const pinned = shows === 'agents' ? order(utilityEntries.filter((e) => shown(e) && isPinned(e))) : [];
  const groups: PanelGroup[] = shows === 'terminals' ? utilityGroup('terminal', '__terminals', 'Terminals')
    : shows === 'media' ? utilityGroup('media', '__media', 'Photos and videos')
      : shows === 'agents' ? [...(pinned.length ? [{ key: PINNED_GROUP, name: 'Pinned', items: pinned, archived: [] }] : []), ...agentGroups()]
        : [];
  // While a card is carried, the rows keep the groups they were picked up in. A running
  // chat can change status or move in the order mid-drag; its row would then remount
  // elsewhere, and the drop, or the drag's end, would be lost on the removed node.
  const carrying = useAgentDrag((s) => s.drag !== null);
  // Taken on the first render of the drag, so a zone that the drag itself opens (empty groups) is in it.
  const carriedGroups = useRef<PanelGroup[] | null>(null);
  if (!carrying) carriedGroups.current = null;
  else if (carriedGroups.current === null) carriedGroups.current = groups;
  const shownGroups = carrying && carriedGroups.current ? carriedGroups.current : groups;
  const localFolders = settings?.workspaces ?? [];
  const openFile = (path: string) => {
    onOpenFile?.(path);
    setMobileNav(false);
  };

  /** The open agent's top-level row: its own card, its terminal, or the parent of the open subagent. */
  const holdsSelection = (e: Entry) =>
    e.s?.id === selectedId || e.t?.id === selectedId || !!(e.s && childrenOf.get(e.s.id)?.some((kid) => kid.id === selectedId));
  // Chats of one chat group sit together inside each panel group, in the group's
  // order, manual included: a card dragged within its chat group keeps its place there.
  const chatIndex = useMemo(() => buildChatGroupIndex(sessions, definedGroups), [sessions, definedGroups]);
  /** What a card or archived row shows for a chat's group: the dot's colour and its accessible name. */
  const dotLabel = (g: ChatGroup) => (g.name ? `Group: ${g.name}` : chatGroupLabel(g));
  const groupSeq = chatGroupSequence(chatGroupOrder, chatIndex.groups);
  const emptyGroups = shows === 'agents' ? sortByChatGroupOrder(emptyChatGroups(definedGroups, sessions), (g) => g.key, groupSeq) : [];
  /**
   * Dragging a chat group's heading moves the group among the others. The drag is
   * the panel's own (no agent payload), so the chat drops around it ignore it.
   */
  const endGroupDrag = () => { setGroupDrag(null); setGroupDropAt(null); };
  const groupReorder = (group: ChatGroup) => ({
    handle: {
      draggable: true,
      title: 'Drag to move this group · right-click to edit',
      onDragStart: (e: React.DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', group.key);
        setGroupDrag(group.key);
      },
      onDragEnd: endGroupDrag,
    },
    target: groupDrag === null ? null : {
      onDragOver: (e: React.DragEvent<HTMLElement>) => {
        e.preventDefault();
        claimDragOver(e);
        e.dataTransfer.dropEffect = 'move';
        const r = e.currentTarget.getBoundingClientRect();
        const side: DropSide = e.clientY < r.top + r.height / 2 ? 'before' : 'after';
        const at = group.key === groupDrag ? null : { key: group.key, side };
        if (groupDropAt?.key !== at?.key || groupDropAt?.side !== at?.side) setGroupDropAt(at);
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => { if (leftGroup(e.currentTarget, e.relatedTarget) && groupDropAt?.key === group.key) setGroupDropAt(null); },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault(); e.stopPropagation();
        if (groupDrag && groupDropAt?.key === group.key) setChatGroupOrder(moveChatGroup(groupSeq, groupDrag, group.key, groupDropAt.side));
        endGroupDrag();
      },
    },
    carried: groupDrag === group.key,
    lineBefore: groupDropAt?.key === group.key && groupDropAt.side === 'before',
    lineAfter: groupDropAt?.key === group.key && groupDropAt.side === 'after',
  });
  const groupDropLine = (show: boolean) => show && <div aria-hidden data-chat-group-drop-line className="mx-1 my-0.5 h-0.5 rounded-full" style={{ background: 'var(--accent)' }} />;
  const clusterCards = view.clusterChatGroups;
  // A card inside its group's box needs no dot: the coloured border already says
  // which group it is in. Every grouped chat sits in a box whenever clustering is
  // on, so the dot shows only where it is off.
  const cardGroupProps = (raw: string | null | undefined) => { const g = clusterCards ? null : chatIndex.resolve(raw); return g ? { chatGroupColor: groupColorOf(g), chatGroupLabel: dotLabel(g) } : {}; };
  const archivedGroupProps = (raw: string | null | undefined) => { const g = view.clusterChatGroups ? null : chatIndex.resolve(raw); return g ? { groupColor: groupColorOf(g), groupLabel: dotLabel(g) } : {}; };
  const ungrouped = <T,>(items: T[]): Array<ChatGroupCluster<T>> => [{ key: null, group: null, items, total: items.length }];
  const itemClusters = (g: PanelGroup) => pageChatGroupClusters(
    clusterCards ? clusterByChatGroup(g.items, (e) => e.s?.chatGroup, chatIndex.resolve, groupSeq) : ungrouped(g.items),
    expandedGroups.has(g.key), holdsSelection);
  const visibleItems = (g: PanelGroup) => itemClusters(g).flatMap((c) => c.items);
  const clusterKeyOf = (groupKey: string, kind: 'a' | 'x', key: string) => `${groupKey}\u0000${kind}\u0000${key}`;
  /** The cards on show that a fold has not hidden. */
  const openRows = (g: PanelGroup) => itemClusters(g).filter((c) => c.key === null || !collapsedClusters.has(clusterKeyOf(g.key, 'a', c.key))).flatMap((c) => c.items);
  /** Archived rows on show: the open chat, else the one the archive tip points at, stays in reach. */
  const archivedClusters = (g: PanelGroup) => {
    const open = g.archived.some((s) => s.id === selectedId);
    const keepId = open ? selectedId : showTips ? archiveTipSessionId : null;
    return pageChatGroupClusters(
      view.clusterChatGroups ? clusterByChatGroup(g.archived, (s) => s.chatGroup, chatIndex.resolve, groupSeq) : ungrouped(g.archived),
      expandedArchived.has(g.key), (s) => s.id === keepId);
  };
  const toggleCluster = (key: string) =>
    setCollapsedClusters((c) => { const n = new Set(c); n.has(key) ? n.delete(key) : n.add(key); return n; });
  /** Render rows under their chat group sub-headings; rows with no group (all of them, when none has one) need none. */
  const clusterRows = <T,>(groupKey: string, kind: 'a' | 'x', clusters: Array<ChatGroupCluster<T>>, renderRow: (row: T) => React.ReactNode) =>
    clusters.map((c) => {
      if (c.key === null) return <React.Fragment key="ungrouped">{c.items.map(renderRow)}</React.Fragment>;
      const ck = clusterKeyOf(groupKey, kind, c.key);
      const closed = collapsedClusters.has(ck);
      const group = c.group!;
      // A card carried into order passes through the box to its panel group, which
      // places it by the pointer (inside the box, it joins the box's group).
      const drop = kind === 'a' && reordersIn(groupKey) ? { active: false } : chatGroupDrop(group);
      // While a group's heading is carried, the boxes take it instead of chats.
      const move = groupReorder(group);
      const handlers = move.target ?? {
        onDragOver: 'onDragOver' in drop ? drop.onDragOver : undefined,
        onDragLeave: 'onDragLeave' in drop ? drop.onDragLeave : undefined,
        onDrop: 'onDrop' in drop ? drop.onDrop : undefined,
      };
      return (
        <React.Fragment key={c.key}>
        {groupDropLine(move.lineBefore)}
        <div data-chat-group-cluster={group.name ?? chatGroupLabel(group)} data-chat-group-id={group.id ?? undefined} className={`rounded-lg p-1 ${drop.active ? 'bg-accent-soft ring-2 ring-accent/60' : ''} ${move.carried ? 'opacity-50' : ''}`}
          style={groupBorder(groupColorOf(group))}
          {...handlers}>
          <button
            type="button"
            {...move.handle}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setGroupMenu({ x: e.clientX, y: e.clientY, group }); }}
            className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-2xs font-medium text-ink-faint hover:bg-surface-2 hover:text-ink"
            aria-expanded={!closed}
            data-chat-group-heading
            onClick={() => toggleCluster(ck)}
          >
            <svg
              className={`h-2.5 w-2.5 shrink-0 transition-transform duration-200 ${closed ? '' : 'rotate-90'}`}
              viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
            ><path d="M9 6l6 6-6 6" /></svg>
            {/* The group's name and count take its colour; the count sits at the far end. */}
            {group.name
              ? <span className="min-w-0 truncate" style={{ color: groupColorOf(group) }} title={group.name} dir="auto">{group.name}</span>
              : <ChatGroupDot color={groupColorOf(group)} name={chatGroupLabel(group)} label={chatGroupLabel(group)} />}
            <span className="chat-group-count ms-auto shrink-0 rounded-full px-2 text-2xs font-semibold tabular-nums" style={{ '--chat-group-color': groupColorOf(group) } as React.CSSProperties} data-chat-group-count>{c.total}</span>
          </button>
          <div className={`collapse-wrap ${closed ? 'collapsed' : ''}`} data-collapsed={closed || undefined} inert={closed || undefined} aria-hidden={closed || undefined}>
            <div className="min-h-0 space-y-1 overflow-hidden">{c.items.map(renderRow)}</div>
          </div>
        </div>
        {groupDropLine(move.lineAfter)}
        </React.Fragment>
      );
    });
  /** Whether a group's archived rows are on show: the Archived group is its own fold, others fold under Show archived. */
  const archivedRowsShown = (g: PanelGroup) =>
    g.archived.length > 0 && (g.key === ARCHIVED_GROUP ? showArchived.has(g.key) : showArchived.has(g.key) && !collapsed.has(g.key));
  /** The archived rows on show that a chat group fold has not hidden, in the order they are drawn. */
  const openArchivedRows = (g: PanelGroup) => archivedClusters(g).filter((c) => c.key === null || !collapsedClusters.has(clusterKeyOf(g.key, 'x', c.key))).flatMap((c) => c.items);

  // Hidden cards do not prefetch PR details. Summaries still supply group counts.
  const visiblePrIds = groups.filter((g) => !collapsed.has(g.key)).flatMap((g) =>
    openRows(g).flatMap((e) => e.s && e.s.prUrls.length > 0 ? [e.s.id] : [])).join('\0');
  const prReadsInFlight = useRef(new Map<string, Promise<void>>());
  const prReadAt = useRef(new Map<string, number>());
  // A card showing an open or draft PR re-reads it on the shared live-state tick
  // (every minute while visible, and on focus); merged and closed are final.
  const liveCardPrs = useStore((s) => visiblePrIds.split('\0').some((id) => s.prsBySession[id]?.some(isLiveState)));
  const [prTick, setPrTick] = useState(0);
  useEffect(() => (liveCardPrs ? onLiveStateTick(() => setPrTick((t) => t + 1)) : undefined), [liveCardPrs]);
  useEffect(() => {
    let cancelled = false;
    void prefetchSessionPrs(visiblePrIds.split('\0'), () => freshSessionPrs(useStore.getState().prsBySession, prReadAt.current),
      (id) => { prReadAt.current.set(id, Date.now()); return useStore.getState().refreshSessionPrs(id); },
      prReadsInFlight.current, () => cancelled,
      (batch) => { const now = Date.now(); for (const id of batch) prReadAt.current.set(id, now); return useStore.getState().refreshSessionPrsMany(batch); });
    return () => { cancelled = true; };
  }, [sessions, visiblePrIds, prTick]);

  // When a card changes group (Building to Verifying), note where every card was
  // before this render commits, then fly the movers from there. Not when the
  // grouping itself changed: then every card moves and none of them is news.
  const listRef = useRef<HTMLDivElement>(null);
  // Come back to the list where it was left, before paint, and before the open
  // chat's row is brought into view (which only scrolls when it is out of sight).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = savedListScroll.get(shows) ?? 0;
  }, [shows]);
  const rememberListScroll = (e: React.UIEvent<HTMLDivElement>) => { savedListScroll.set(shows, e.currentTarget.scrollTop); };
  const layoutSig = view.groupBy + '|' + groups.map((g) => g.key + ':' + g.items.map((e) => e.key + (e.s?.chatGroup ? '~' + e.s.chatGroup : '')).join(',')).join('|');
  const lastLayout = useRef(layoutSig);
  const cardsBefore = useRef<Map<string, CardSpot> | null>(null);
  if (lastLayout.current !== layoutSig) {
    const sameGrouping = lastLayout.current.split('|', 1)[0] === view.groupBy;
    cardsBefore.current = sameGrouping && view.groupBy !== 'project' ? measureCards(listRef.current) : null;
    lastLayout.current = layoutSig;
  }
  useLayoutEffect(() => {
    if (cardsBefore.current) flyMovedCards(listRef.current, cardsBefore.current);
    cardsBefore.current = null;
  }, [layoutSig, computersShown]);

  const activeRowRef = useRef<HTMLDivElement>(null);
  const selectedGroup = groups.find((g) => g.items.some(holdsSelection) || g.archived.some((s) => s.id === selectedId));
  const selectedGroupKey = selectedGroup?.key;
  const selectedArchived = !!selectedGroup?.archived.some((s) => s.id === selectedId);
  const selectedChatGroup = chatIndex.resolve(sessions.find((s) => s.id === selectedId)?.chatGroup)?.key ?? '';
  // Where the open chat sat when last seen. Mounting is not a reason to unfold: coming
  // back to the panel with the same chat open keeps the folds the user left.
  const revealedAt = useRef({ id: selectedId, group: selectedGroupKey, chatGroup: selectedChatGroup, archived: selectedArchived });
  useEffect(() => {
    setSelected([]);
    setSelectedArchivedIds([]);
    const previous = revealedAt.current;
    revealedAt.current = { id: selectedId, group: selectedGroupKey, chatGroup: selectedChatGroup, archived: selectedArchived };
    if (!selectedGroupKey) return;
    // Unfold for a chat newly opened, or for the open chat moving to another group or
    // chat group; not when its group first becomes known (the chat list loading).
    const moved = previous.group !== undefined
      && (previous.group !== selectedGroupKey || previous.chatGroup !== selectedChatGroup || previous.archived !== selectedArchived);
    if (previous.id === selectedId && !moved) return;
    // The open chat's own chat group heading opens with it.
    if (selectedChatGroup) setCollapsedClusters((previous) => {
      const keys = (['a', 'x'] as const).map((kind) => `${selectedGroupKey}\u0000${kind}\u0000${selectedChatGroup}`).filter((k) => previous.has(k));
      if (keys.length === 0) return previous;
      const next = new Set(previous); keys.forEach((k) => next.delete(k)); return next;
    });
    setCollapsed((previous) => {
      if (!previous.has(selectedGroupKey)) return previous;
      const next = new Set(previous); next.delete(selectedGroupKey); return next;
    });
    if (selectedArchived) setShowArchived((previous) => new Set(previous).add(selectedGroupKey));
  }, [selectedId, selectedGroupKey, selectedArchived, selectedChatGroup]);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => activeRowRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }));
    return () => cancelAnimationFrame(frame);
  }, [selectedId, collapsed, showArchived, shows]);

  // --- Sidebar drag-and-drop (reorder projects; reorder / re-file workspaces) ---
  const startDrag = (e: React.DragEvent, item: DragItem) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.id);
    setDrag(item);
  };
  const endDrag = () => { setDrag(null); setDropTarget(null); setDropAt(null); cardSlots.current.clear(); };
  // The rows freeze while a card is carried (above), so a drag that never hears its
  // end would freeze the panel for good. The source row's dragend is the usual end;
  // if it is lost, the first mouse move with no button held after the drop ends it.
  // (No mouse events fire during a native drag.) Unmounting mid-drag ends it too.
  useEffect(() => {
    if (!carrying) return;
    const moved = (e: MouseEvent) => { if (e.buttons === 0) { setDrag(null); setDropTarget(null); setDropAt(null); cardSlots.current.clear(); endAgentDrag(); } };
    window.addEventListener('mousemove', moved);
    return () => window.removeEventListener('mousemove', moved);
  }, [carrying]);
  useEffect(() => () => endAgentDrag(), []);
  const overTarget = (e: React.DragEvent, key: string, accept: (d: DragItem) => boolean) => {
    if (!drag || !accept(drag) || dragOverClaimed(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dropTarget !== key) setDropTarget(key);
  };

  type Bucket = { ws?: WorkspaceFolder; key: string; name: string };

  /**
   * Persist a bucket's order after a drag. Chats and terminals are ordered by
   * separate host calls, so one drop writes the sequence of each kind it moved.
   */
  const persistOrder = (b: Bucket, ordered: Entry[], moved: Entry | null) => {
    const chats = ordered.flatMap((e) => (e.s ? [e.s] : []));
    const terms = ordered.flatMap((e) => (e.t ? [e.t] : []));
    return Promise.all([
      layoutChats(b.ws?.id, chats.map((c) => c.id), moved?.s?.id ?? null),
      layoutTerminals(b.ws?.id, terms.map((t) => t.id), moved?.t?.id ?? null),
    ]);
  };

  const dropOnBucket = (b: Bucket) => {
    const d = drag;
    if (!d) return endDrag();
    if (d.kind === 'project') {
      const ids = (settings?.workspaces ?? []).map((w) => w.id);
      const ordered = moveGroupBefore(ids, d.id, b.ws ? b.key : null);
      if (ordered !== ids) void reorderWorkspaces(ordered).catch((e: Error) => useStore.getState().pushToast('error', e.message));
    } else {
      const moved = findEntry(d.id);
      const ordered = [...bucketEntries(b.key).filter((e) => e.key !== d.id), ...(moved ? [moved] : [])];
      void persistOrder(b, ordered, d.ws !== b.ws?.id ? moved : null);
    }
    endDrag();
  };

  /** A group's cards in the order they show: inside their chat-group boxes when clustered. */
  const shownSequence = (g: PanelGroup) =>
    clusterCards ? clusterByChatGroup(g.items, (e) => e.s?.chatGroup, chatIndex.resolve, groupSeq).flatMap((c) => c.items) : g.items;

  /**
   * Grouped by project, a card dropped beside another (or at the end, when there is
   * none) takes that place in the project's saved order, read as the cards show.
   * Cards the view hides keep their places after the shown ones.
   */
  const dropAtCard = (g: PanelGroup, targetKey: string | null, side: DropSide) => {
    const d = drag;
    if (!d || d.kind !== 'workspace' || targetKey === d.id) return endDrag();
    const moved = findEntry(d.id);
    if (!moved) return endDrag();
    const shownNow = shownSequence(g);
    const shownKeys = shownNow.map((e) => e.key);
    const keys = placeBeside(shownKeys.includes(d.id) ? shownKeys : [...shownKeys, d.id], d.id, targetKey && shownKeys.includes(targetKey) ? targetKey : null, side);
    const byKey = new Map([...shownNow, moved].map((e) => [e.key, e]));
    const placed = keys.flatMap((k) => byKey.get(k) ?? []);
    const inPlaced = new Set(placed.map((e) => e.key));
    const ordered = [...placed, ...bucketEntries(g.key).filter((e) => !inPlaced.has(e.key))];
    const pending = new Map([[g.key, ordered.map((e) => e.key)]]);
    if (d.group && d.group !== g.key) pending.set(d.group, bucketEntries(d.group).filter((e) => e.key !== d.id).map((e) => e.key));
    setPendingBuckets(pending);
    void persistOrder(g, ordered, d.ws !== g.ws?.id ? moved : null)
      .catch((error: Error) => useStore.getState().pushToast('error', error.message))
      .finally(() => setPendingBuckets((now) => (now === pending ? null : now)));
    endDrag();
  };

  /**
   * Outside project grouping a card dropped on another card takes its place in the
   * panel's own order. The group's cards are ranked as they show, chat-group boxes
   * included, so nothing else in the group moves.
   */
  const dropAtCardInPanel = (g: PanelGroup, targetKey: string | null, side: DropSide) => {
    const d = drag;
    if (!d || d.kind !== 'workspace' || targetKey === d.id) return endDrag();
    const shownOrder = shownSequence(g);
    const keyOf = new Map(shownOrder.map((e) => [e.key, panelKey(e)]));
    const moved = keyOf.get(d.id);
    if (moved) {
      // Chats and terminals that are gone drop out of the order as it is written.
      const live = new Set([...sessions.map((s) => 's:' + s.id), ...terminals.map((t) => 't:' + t.id)]);
      setPanelOrder(placeInPanelOrder(panelOrder.filter((k) => live.has(k)), shownOrder.map(panelKey), moved, (targetKey && keyOf.get(targetKey)) ?? null, side));
    }
    endDrag();
  };

  /**
   * A chat dropped on a card in another chat group's box joins that group (on a
   * card outside every box, it leaves its group), so the place it was dropped is
   * where it shows. Without the boxes the groups are only dots, and a drop orders.
   */
  const joinTargetChatGroup = (draggedKey: string, target: Entry) => {
    if (!clusterCards) return;
    const dragged = findEntry(draggedKey)?.s;
    if (!dragged) return;
    const to = chatIndex.resolve(target.s?.chatGroup);
    if ((chatIndex.resolve(dragged.chatGroup)?.key ?? null) === (to?.key ?? null)) return;
    assignChatGroup([dragged.id], to);
  };

  /**
   * Whether the card being carried can be dropped into order in this group: any
   * project's list by project, else only the group it came from, since that group
   * is its status, date or computer, which a drop cannot change.
   */
  const reordersIn = (groupKey: string) =>
    drag?.kind === 'workspace' && reorderable && groupKey !== PINNED_GROUP && groupKey !== ARCHIVED_GROUP
    && ((view.groupBy === 'project' && shows === 'agents') || drag.group === groupKey);

  /** Follow the pointer through a group, against its card places from before anything slid. */
  const reorderOver = (e: React.DragEvent<HTMLElement>, groupKey: string) => {
    e.preventDefault();
    claimDragOver(e);
    e.dataTransfer.dropEffect = 'move';
    const top = e.currentTarget.getBoundingClientRect().top;
    let slots = cardSlots.current.get(groupKey);
    if (!slots) {
      slots = [...e.currentTarget.querySelectorAll<HTMLElement>(`[${CARD_ATTR}]`)].flatMap((card) => {
        const r = card.getBoundingClientRect();
        // A card in a folded box takes no room and cannot be dropped beside.
        return r.height > 0 ? [{ key: card.getAttribute(CARD_ATTR)!, top: r.top - top, height: r.height }] : [];
      });
      cardSlots.current.set(groupKey, slots);
    }
    const at = dropAtY(slots, e.clientY - top);
    if (dropAt?.group !== groupKey || dropAt.key !== at.key || dropAt.side !== at.side) setDropAt({ group: groupKey, ...at });
  };

  const reorderDrop = (e: React.DragEvent, g: PanelGroup) => {
    e.preventDefault(); e.stopPropagation();
    const d = drag;
    const at: DropAt = dropAt?.group === g.key ? dropAt : { key: null, side: 'after' };
    const target = at.key && d && at.key !== d.id ? g.items.find((x) => x.key === at.key) : undefined;
    if (d && target) joinTargetChatGroup(d.id, target);
    if (view.groupBy === 'project' && shows === 'agents') dropAtCard(g, at.key, at.side);
    else dropAtCardInPanel(g, at.key, at.side);
    // Ends the carried rows' freeze in the same render, so the new order shows where the preview put it.
    endAgentDrag();
  };

  /** Where the space for the drop opens in a group, when the drop is there. */
  const spaceIn = (groupKey: string): { before: string | null } | null => {
    if (!dropAt || dropAt.group !== groupKey || drag?.kind !== 'workspace') return null;
    return dropSpace(cardSlots.current.get(groupKey) ?? [], drag.id, dropAt);
  };


  const Sidebar = (
    // `min()` guards the mobile overlay, where the chosen width could be wider
    // than the screen it slides over.
    <div
      className="panel flex h-full flex-col"
      style={{ width: `min(${sidebarW}px, 82vw)` }}
      data-agent-panel
      data-shows={shows}
    >
      <div className="flex items-center justify-between px-3 py-2" data-agent-panel-header>
        {/* Show/hide at the left, the panel's own actions at the right. */}
        <AgentPanelControls show onToggle={() => onClosePanel?.()} />
        <div className="relative flex shrink-0 items-center gap-0.5" ref={newMenuRef}>
          {shows === 'agents' && <button
            type="button"
            className="agent-panel-view btn btn-ghost px-2 py-1 text-ink-faint hover:text-ink"
            aria-label="Refresh sync and agent activity"
            title={refreshing ? 'Refreshing…' : 'Refresh sync and agent activity'}
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => void refresh()}
          >
            <GfRefreshIcon className="h-4 w-4" />
          </button>}
          {/* Group, sort and show apply to the agent cards only. */}
          {shows === 'agents' && <button
            ref={viewButtonRef}
            className={`agent-panel-view btn btn-ghost px-2 py-1 ${viewMenu ? 'is-open text-ink' : 'text-ink-faint hover:text-ink'}`}
            title="View options: group, sort and show"
            aria-label="Agent panel view options"
            aria-haspopup="menu"
            aria-expanded={!!viewMenu}
            data-agent-view-button
            onPointerDown={(e) => { if (viewMenu) e.stopPropagation(); }}
            onClick={openViewMenuFromButton}
          >
            <SlidersIcon className="h-4 w-4" />
          </button>}
          <HoverTip label={`Search chats (${SHORTCUTS.searchChats.label})`}><span className="inline-flex"><button
            ref={finderButtonRef}
            className={`agent-panel-view btn btn-ghost px-2 py-1 ${finderOpen ? 'is-open text-ink' : 'text-ink-faint hover:text-ink'}`}
            aria-label="Search chats"
            aria-haspopup="dialog"
            aria-expanded={finderOpen}
            data-chat-finder-toggle
            onClick={() => { closeNewMenu(); useStore.setState((s) => ({ chatFinderOpen: !s.chatFinderOpen })); }}
          >
            <SearchIcon className="h-4 w-4" />
          </button></span></HoverTip>
          {finderOpen && (
            <ChatFinder
              anchorRef={finderButtonRef}
              onClose={closeFinder}
              onOpen={(id) => { onOpenChat(id); setMobileNav(false); }}
            />
          )}
          <button
            ref={newMenuButtonRef}
            className={`agent-panel-plus btn btn-ghost px-2 py-1 ${newMenuOpen ? 'is-open' : ''}`}
            title="New agent"
            aria-label="New agent"
            aria-haspopup="menu"
            aria-expanded={newMenuOpen}
            onMouseEnter={openNewMenu}
            onMouseLeave={closeNewMenuSoon}
            onFocus={openNewMenu}
            onClick={() => { closeNewMenu(); void newChat().catch(e => useStore.getState().pushToast('error', e.message)); }}
          >
            <PlusIcon className="h-[22px] w-[22px]" />
          </button>
          {newMenuOpen && newMenuPos && createPortal(
            <div
              ref={newMenuPopRef}
              data-new-agent-menu
              className="create-menu card fixed z-[1000] w-max min-w-48 p-1 shadow-(--shadow-float)"
              style={{ top: newMenuPos.top, left: newMenuPos.left, maxHeight: 'calc(100vh - 16px)', maxWidth: 'calc(100vw - 16px)', overflowY: 'auto' }}
              onMouseEnter={openNewMenu}
              onMouseLeave={closeNewMenuSoon}
            >
              <CreateMenuRows onCreate={(kind) => {
                closeNewMenu();
                const action = kind === 'chat' ? newChat() : kind === 'image' ? newImageChat() : kind === 'video' ? onCreate('video', activeProjectId()) : newTerminalWorkspace();
                void Promise.resolve(action).catch((e: Error) => useStore.getState().pushToast('error', e.message));
              }}>
                {namingGroup
                  ? <div className="px-2 py-2"><NewChatGroupForm onSubmit={(name, color) => { createGroup(name, color); closeNewMenu(); }} onCancel={() => setNamingGroup(false)} /></div>
                  : <CreateRow label="New group" data-new-group-row="" onClick={() => { openNewMenu(); setNamingGroup(true); }}
                      icon={<svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M12 11v4M10 13h4" /></svg>} />}
              </CreateMenuRows>
            </div>,
            document.body,
          )}
        </div>
      </div>
      <div className="px-3 pb-2" data-agent-panel-shows>
        <SlideToggle label="Show windows" options={SHOWS_OPTIONS} value={shows} onChange={setShows} iconOnly className="agent-panel-shows" />
      </div>
      <div ref={listRef} className="agent-panel-list min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-2 pb-3" data-agent-panel-list
        onScroll={rememberListScroll}
        // A chat dragged across the list never shows the no-drop cursor in the
        // gaps between groups and cards: the whole list accepts it, and a drop
        // that no group takes just ends the drag. Inner targets (groups,
        // projects) handle their own drops first.
        onDragOver={(e) => { if (isAgentDrag(e) && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
        onDrop={(e) => { if (!isAgentDrag(e)) return; e.preventDefault(); endDrag(); endAgentDrag(); }}
      >
        {shows !== 'files' && shownGroups.length === 0 && (sessionsLoaded || shows === 'terminals'
          ? <p className="px-3 py-2 text-xs text-ink-faint" data-agent-panel-empty>{SHOWS_EMPTY[shows]}</p>
          : <RowsSkeleton label="Loading your chats" rows={6} />)}
        {shows === 'files' && <SidebarFileBrowser folders={localFolders} openFiles={openFiles} activeFile={activeFile} onOpenFile={openFile} />}
        {emptyGroups.map((group) => {
          const drop = chatGroupDrop(group);
          const move = groupReorder(group);
          const name = group.name;
          return (
            <React.Fragment key={'empty:' + group.key}>
            {groupDropLine(move.lineBefore)}
            <div
              data-chat-group-empty={name ?? chatGroupLabel(group)}
              className={`mb-1 rounded-lg p-1 ${drop.active ? 'bg-accent-soft ring-2 ring-accent/60' : ''} ${move.carried ? 'opacity-50' : ''}`}
              style={groupBorder(groupColorOf(group))}
              {...(move.target ?? { onDragOver: drop.onDragOver, onDragLeave: drop.onDragLeave, onDrop: drop.onDrop })}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setGroupMenu({ x: e.clientX, y: e.clientY, group }); }}
            >
              <div className="flex w-full items-center gap-1 px-2 py-1 text-2xs font-medium text-ink-faint" {...move.handle}>
                <span className="h-2.5 w-2.5 shrink-0" aria-hidden />
                {name
                  ? <span className="min-w-0 truncate" style={{ color: groupColorOf(group) }} title={name} dir="auto">{name}</span>
                  : <ChatGroupDot color={groupColorOf(group)} name={chatGroupLabel(group)} label={chatGroupLabel(group)} />}
                <span className="ms-auto shrink-0 font-normal">Drag chats here</span>
              </div>
            </div>
            {groupDropLine(move.lineAfter)}
            </React.Fragment>
          );
        })}
        {shownGroups.map((b) => {
          const { items, archived } = b;
          const pinnedGroup = b.key === PINNED_GROUP;
          const byProject = view.groupBy === 'project' && shows === 'agents' && !pinnedGroup;
          const reorderCards = reorderable && !pinnedGroup;
          // The Archived group is its own fold: open means its rows show.
          const archivedGroup = b.key === ARCHIVED_GROUP;
          const isCollapsed = archivedGroup ? !showArchived.has(b.key) : collapsed.has(b.key);
          const archivedOpen = archivedGroup || showArchived.has(b.key);
          const activity = view.groupBy === 'status' ? groupActivityOf(b.key, items.map((e) => (e.s ? chatStatus(e.s) : undefined))) : null;
          const tipHere = showTips && archived.some((s) => s.id === archiveTipSessionId);
          const visible = visibleItems(b);
          const archivedShown = archivedClusters(b);
          const archivedRows = archivedShown.flatMap((c) => c.items);
          const bucketActive = dropTarget === 'bucket:' + b.key;
          const groupGap = bucketActive && drag?.kind === 'project' && drag.id !== b.key;
          // Outside project grouping a chat dropped on the group takes it out of its chat group.
          const ungroup = byProject || pinnedGroup || shows !== 'agents' ? null : ungroupDrop(b.key);
          // A card carried into order: a space with a line opens where it will land,
          // above a card or below the last one. A group with no cards lights up instead.
          const reorderHere = reordersIn(b.key);
          const space = spaceIn(b.key);
          const lastSlot = cardSlots.current.get(b.key)?.at(-1)?.key;
          const landsInEmpty = dropAt?.group === b.key && dropAt.key == null;
          const carryingCard = drag?.kind === 'workspace';
          const dropSpaceRow = (open: boolean) => carryingCard && (
            <div className="card-drop-space" data-open={open || undefined} aria-hidden><span className="card-drop-line" /></div>
          );
          return (
            <div
              key={b.key}
              className={`agent-panel-group mb-1 rounded-lg ${landsInEmpty ? 'bg-accent-soft ring-1 ring-accent/40' : ''} ${ungroup?.active ? 'bg-accent-soft ring-1 ring-accent/40' : ''}`}
              data-agent-group={b.key}
              {...(shows === 'agents' && leavesWhenEmpty(b) ? { [LEAVES_WHEN_EMPTY_ATTR]: '' } : {})}
              data-group-gap={groupGap || undefined}
              onDragOver={(e) => {
                if (reorderHere) return reorderOver(e, b.key);
                if (byProject) overTarget(e, 'bucket:' + b.key, (d) => d.kind === 'project');
                else ungroup?.onDragOver(e);
              }}
              onDragLeave={(e) => {
                if (leftGroup(e.currentTarget, e.relatedTarget)) {
                  if (dropAt?.group === b.key) setDropAt(null);
                  if (dropTarget === 'bucket:' + b.key) setDropTarget(null);
                }
                ungroup?.onDragLeave(e);
              }}
              onDrop={(e) => {
                if (reorderHere) return reorderDrop(e, b);
                if (byProject) { e.preventDefault(); e.stopPropagation(); dropOnBucket(b); }
                else ungroup?.onDrop(e);
              }}
            >
              {!b.bare && <div
                className="agent-panel-group-heading group flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-surface-2"
                draggable={byProject && !!b.ws}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setViewMenu({ x: e.clientX, y: e.clientY }); }}
                onDragStart={byProject && b.ws ? (e) => {
                  if (pressingGroupAction.current) { e.preventDefault(); return; }
                  startDrag(e, { kind: 'project', id: b.ws!.id, ws: b.ws!.id });
                } : undefined}
                onDragEnd={endDrag}
                title={byProject && b.ws ? 'Drag to reorder project · right-click for view options' : 'Right-click for view options'}
              >
                <button
                  className="flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left"
                  aria-expanded={!isCollapsed}
                  data-sidebar-group
                  ref={archivedGroup && tipHere ? archiveDestinationRef : undefined}
                  style={archivedGroup && tipHere ? { outline: '2px solid var(--accent)', borderRadius: 6 } : undefined}
                  onClick={() => {
                    if (!archivedGroup) return toggleCollapse(b.key);
                    useStore.setState({ archiveTipSessionId: null });
                    setShowArchived((c) => { const n = new Set(c); n.has(b.key) ? n.delete(b.key) : n.add(b.key); return n; });
                  }}
                >
                  <svg
                    className={`h-3 w-3 shrink-0 text-accent transition-transform duration-200 ${isCollapsed ? '' : 'rotate-90'}`}
                    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
                  ><path d="M9 6l6 6-6 6" /></svg>
                  {pinnedGroup && <PinIcon className="h-3.5 w-3.5 shrink-0 text-accent" />}
                  {b.computer && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: b.computer.state === 'online' ? 'var(--success)' : 'var(--ink-faint)' }} />}
                  {view.groupBy === 'computer' && view.showComputerIcons && <ComputerGlyph icon={b.computer ? b.computer.icon : b.key === 'computer:here' ? settings?.machineIcon : undefined} />}
                  {byProject && b.ws && <ProjectGlyph project={b.ws} />}
                  {b.profile && <ProfileMark profile={b.profile} size={16} title="" />}
                  <span className="agent-panel-group-label truncate font-medium" title={b.name} dir="auto">{b.name}</span>
                  {b.computer && b.computer.state !== 'online' && <span className="shrink-0 text-2xs text-ink-faint">{COMPUTER_STATE_WORD[b.computer.state]}</span>}
                  {activity && <GroupActivity kind={activity} animated={settings?.agentActivityAnimation !== false} />}
                  {activity ? (
                    <span className="group-activity-count ms-auto shrink-0 rounded-full bg-success-soft px-2 text-2xs font-semibold tabular-nums">{items.length}</span>
                  ) : isCollapsed && (items.length > 0 || archivedGroup) && (
                    <span className="ms-auto shrink-0 rounded-full bg-surface-2 px-2 text-2xs tabular-nums text-ink-faint">
                      {archivedGroup ? archived.length : items.length}
                    </span>
                  )}
                </button>
                {/* Not part of the row's project drag: a press that wanders a few
                    pixels would otherwise start dragging the project, and the
                    click on + never lands. */}
                {byProject && <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100" data-group-actions
                  onPointerDown={() => { pressingGroupAction.current = true; }}>
                  <button className="rounded-md p-1 text-ink-faint hover:bg-paper hover:text-ink" title="New agent in this project"
                    disabled={pendingProjects.includes(b.key)} aria-label={`New agent in ${b.name}`}
                    onClick={() => { void createInProject('chat', b.ws?.id, b.name); }}><PlusIcon className="h-3.5 w-3.5" /></button>
                  <button className="rounded-md p-1 text-ink-faint hover:bg-paper hover:text-ink" title="New terminal in project"
                    disabled={pendingProjects.includes(b.key)} aria-label={`New terminal in ${b.name}`}
                    onClick={() => { void createInProject('terminal', b.ws?.id, b.name); }}><TerminalIcon className="h-3.5 w-3.5" /></button>
                </span>}
              </div>}
              {/* Collapsed means gone: hidden, out of the tab order, and taking
                  no room in the row layout either, not just squashed to 0fr. */}
              <div className={`collapse-wrap ${isCollapsed ? 'collapsed' : ''}`} data-group-cards data-collapsed={isCollapsed || undefined} inert={isCollapsed || undefined} aria-hidden={isCollapsed || undefined}>
                <div className="min-h-0 space-y-1 overflow-hidden pb-1">
                  {items.length === 0 && !archivedGroup && !b.bare && (
                    <p className="px-4 py-1 text-2xs text-ink-faint"><span aria-hidden="true">–</span><span className="sr-only">No active agents</span></p>
                  )}
                  {clusterRows(b.key, 'a', itemClusters(b), (entry) => {
                    const { w, s } = entry;
                    const kids = s ? childrenOf.get(s.id) ?? [] : [];
                    const status = s ? chatStatus(s) : undefined;
                    const hiddenByDefault = view.collapseDoneSubagents && !!s && statusGroupOf(s, status) === 'status:done'
                      && s.id !== selectedId && !kids.some((kid) => kid.id === selectedId);
                    const kidsHidden = !!s && (hiddenSubagents.has(s.id) || (hiddenByDefault && !shownSubagents.has(s.id)));
                    return (
                      <React.Fragment key={entry.key}>
                      {dropSpaceRow(space?.before === entry.key)}
                      <div
                        ref={(s?.id === selectedId || entry.t?.id === selectedId) ? activeRowRef : undefined}
                        {...(s ? { [ARCHIVE_ROW_ATTR]: s.id } : {})}
                        onContextMenu={s ? (e) => contextRow(e, s.id) : undefined}
                        onClickCapture={s ? (e) => { if (selectRow(e, s.id)) e.stopPropagation(); } : undefined}
                        style={s && selected.includes(s.id) ? { background: 'var(--accent-soft)', borderRadius: 8, boxShadow: 'inset 0 0 0 1px var(--accent)' } : undefined}
                        // The carried card stays, faded, where it came from until it is dropped.
                        className={carryingCard ? `card-drag-flow ${drag?.id === entry.key ? 'card-drag-carried' : ''}` : undefined}
                        draggable={(reorderCards || !!s || !!entry.t) && !(s && s.id === renamingId)}
                        {...{ [CARD_ATTR]: entry.key }}
                        onDragStart={(e) => {
                          if (reorderCards) startDrag(e, { kind: 'workspace', id: entry.key, ws: b.ws?.id, group: b.key });
                          // Any agent or terminal row can also be dropped into a zone on the board.
                          if (s) startAgentDrag(e, 'chat', s.id);
                          else if (entry.t) startAgentDrag(e, 'terminal', entry.t.id);
                        }}
                        onDragEnd={() => { endDrag(); endAgentDrag(); }}
                        // Where a carried card lands is the group's call (reorderOver), from the
                        // pointer, so the rows moving for the space never change its mind.
                      >
                        <WorkspaceCard
                          workspace={w}
                          session={s}
                          terminal={entry.t}
                          status={status}
                          {...cardGroupProps(s?.chatGroup)}
                          hideDoneGlyph={view.groupBy === 'status' && b.key === 'status:done'}
                          isActive={(s?.id ?? entry.t?.id) === selectedId}
                          now={now}
                          projects={settings?.workspaces ?? []}
                          subAgentCount={kids.length}
                          subagentsHidden={kidsHidden}
                          onToggleSubagents={s && kids.length ? () => setSubagentsHidden(s.id, !kidsHidden, hiddenByDefault) : undefined}
                          showMetadata={view.showMetadata}
                          showModel={view.showModel}
                          showContext={view.showContext}
                          showPullRequests={view.showPullRequests}
                          showGit={view.showGit}
                          showSubagents={view.showSubagents}
                          showWindows={view.showWindows}
                          showUpdated={view.showUpdated}
                          showComputer={view.showComputer && (view.groupBy !== 'computer' || pinnedGroup)}
                          showComputerIcons={view.showComputerIcons}
                          showProjectAvatar={view.groupBy !== 'project' || pinnedGroup}
                          showProfile={view.groupBy !== 'profile' || pinnedGroup}
                          zoneTint={zoneTints?.get(s?.id ?? entry.t?.id ?? '')}
                          onOpen={() => {
                            if (s) onOpenChat(s.id);
                            else if (entry.t) onOpenTerminal(entry.t.id);
                            setMobileNav(false);
                          }}
                          onClose={async () => {
                            if (entry.t) {
                              if (entry.t.running && !await confirmDeletion('Close this terminal and stop its running processes?')) return;
                              try { await window.nekko.closeTerminal(entry.t.id); await refreshTerminals(); }
                              catch (error) { useStore.getState().pushToast('error', `Could not close terminal: ${String(error)}`); }
                            } else if (w) await archiveWorkspace(w.id);
                            else if (s) await archiveChat(s.id);
                          }}
                          renaming={!!s && s.id === renamingId}
                          onRenameStart={s ? () => setRenamingId(s.id) : undefined}
                          onRename={s ? (title) => void renameChat(s.id, title) : undefined}
                        />
                        {s && !kidsHidden && <SubagentList parentId={s.id} children={kids} statuses={statuses} selectedId={selectedId}
                          expandByDefault={settings?.expandSubagents === true} activeRowRef={activeRowRef} onOpen={onOpenChat} />}
                      </div>
                      {entry.key === lastSlot && dropSpaceRow(!!space && space.before === null)}
                      </React.Fragment>
                    );
                  })}
                  {items.length > visible.length && (
                    <button type="button" data-agent-more
                      className="w-full rounded-md px-2 py-1 text-left text-2xs text-ink-faint hover:bg-surface-2 hover:text-ink"
                      onClick={() => setExpandedGroups((previous) => new Set(previous).add(b.key))}
                    >
                      Show more ({(items.length - visible.length).toLocaleString()})
                    </button>
                  )}
                  {/* Archived chats stay with their group, folded away under
                      the active ones until asked for. */}
                  {archived.length > 0 && (
                    <div className={archivedGroup ? '' : 'pt-1'}>
                      {!archivedGroup && <button
                        className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-2xs text-ink-faint hover:bg-surface-2 hover:text-ink"
                        style={showTips && archived.some((s) => s.id === archiveTipSessionId) ? { outline: '2px solid var(--accent)', background: 'var(--surface-2)' } : undefined}
                        aria-expanded={archivedOpen}
                        ref={showTips && archived.some((s) => s.id === archiveTipSessionId) ? archiveDestinationRef : undefined}
                        data-archived-toggle
                        onClick={() => { useStore.setState({ archiveTipSessionId: null }); setShowArchived((c) => { const n = new Set(c); n.has(b.key) ? n.delete(b.key) : n.add(b.key); return n; }); }}
                      >
                        <svg
                          className={`h-2.5 w-2.5 shrink-0 transition-transform duration-200 ${archivedOpen ? 'rotate-90' : ''}`}
                          viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
                        ><path d="M9 6l6 6-6 6" /></svg>
                        {archivedOpen ? 'Hide archived' : `Show archived (${archived.length})`}
                      </button>}
                      {tipHere && <div role="status" className="mt-1 rounded-md border border-line p-2 text-2xs text-ink-soft">
                        {archivedGroup ? 'Your archived chat is here. Open Archived to find or restore it.' : 'Your archived chat is here. Open Show archived to find or restore it.'}
                        <button className="ml-2 text-accent" onClick={() => useStore.setState({ archiveTipSessionId: null })}>Dismiss</button>
                      </div>}
                      {archivedOpen && !isCollapsed && clusterRows(b.key, 'x', archivedShown, (s) => (
                        <div
                          key={s.id}
                          ref={s.id === selectedId ? activeRowRef : undefined}
                          onClickCapture={(e) => { if (selectArchivedRow(e, s.id)) e.stopPropagation(); }}
                          style={selectedArchivedIds.includes(s.id) ? { background: 'var(--accent-soft)', borderRadius: 8, boxShadow: 'inset 0 0 0 1px var(--accent)' } : undefined}
                        ><ArchivedRow
                          session={s}
                          {...archivedGroupProps(s.chatGroup)}
                          now={now}
                          isActive={selectedId === s.id}
                          onOpen={() => { onOpenChat(s.id); setMobileNav(false); }}
                          onContextMenu={(e) => contextArchivedRow(e, s.id)}
                        /></div>
                      ))}
                      {archivedOpen && archived.length > archivedRows.length && (
                        <button
                          type="button"
                          data-archived-more
                          className="w-full rounded-md px-2 py-1 text-left text-2xs text-ink-faint hover:bg-surface-2 hover:text-ink"
                          onClick={() => setExpandedArchived((previous) => new Set(previous).add(b.key))}
                        >
                          Show more ({(archived.length - archivedRows.length).toLocaleString()})
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    // One field, with every surface on it a panel of the same shape: the
    // sidebar, the windows, the inspector. They used to be three different
    // things — two full-bleed columns on paper with a tray of rounded windows
    // between them — which is why the middle read as the only real panel.
    // As the Agents tab's panel it is one panel among the wall's, not a field of
    // its own: no tinted frame around it, which read as a stray border.
    <div
      // The Agents tab panel takes the column's height and no more, so its card
      // list overflows into its own scroller and the mouse wheel scrolls it.
      className="agent-panel-host flex min-h-0 min-w-0 shrink-0 self-stretch"
      style={{ gap: 'var(--pane-gap)', minHeight: 0 }}
    >
      {viewMenu && <AgentPanelViewMenu x={viewMenu.x} y={viewMenu.y} view={view} onChange={setView} onClose={closeViewMenu} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => { if (copiedTimerRef.current != null) clearTimeout(copiedTimerRef.current); copiedTimerRef.current = null; setMenu(null); setCopiedChatId(false); }}>
        {menu.ids.length === 1
          ? <div
              role="menuitem"
              tabIndex={0}
              data-quiet-row
              className="flex cursor-pointer items-center justify-between break-all px-3 py-2 font-mono text-2xs text-ink-faint"
              onClick={() => doCopyId(menu.ids[0])}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); doCopyId(menu.ids[0]); } }}
            >
              <span><span className="select-none">Chat ID: </span><span className="select-all">{menu.ids[0]}</span></span>
              <span className="relative ml-2 shrink-0 inline-flex items-center">
                <span
                  className="quiet-row-action"
                  aria-hidden={copiedChatId || undefined}
                  style={copiedChatId ? { opacity: 0, transition: 'opacity var(--dur-med) var(--ease-out)', pointerEvents: 'none' } : undefined}
                >
                  <CopyIcon className="h-3 w-3" />
                </span>
                <span
                  className="pointer-events-none absolute right-0 whitespace-nowrap text-ink"
                  style={{ opacity: copiedChatId ? 1 : 0, transition: 'opacity var(--dur-med) var(--ease-out)' }}
                  aria-live="polite"
                >
                  Copied
                </span>
              </span>
            </div>
          : <div className="select-text break-all px-3 py-2 font-mono text-2xs text-ink-faint">{menu.ids.length} sessions selected</div>}
        {menu.profile ? profileChoices.map((p) => (
            <ContextAction key={p.id} onClick={() => { const ids = menu.ids; setMenu(null); void moveChatsToProfile(ids, p.id, useStore.getState().sessions).then(() => refreshSessions()); }}>
              <span className="flex items-center gap-2"><ProfileMark profile={p} size={18} title="" /><span dir="auto">{p.name}</span></span>
            </ContextAction>
          ))
          : menu.group ? <ChatGroupTagPickerFor ids={menu.ids} onClose={() => setMenu(null)} />
          : menu.model ? <div className="h-72"><ModelPicker expanded open providers={useStore.getState().providers} providerId={null} modelId={null} models={[]} onOpenChange={() => {}} onProvider={() => {}} onModel={(pid, mid) => { const ids = menu.ids; setMenu(null); void Promise.allSettled(ids.map(async id => { const s = await window.nekko.setSessionOptions(id,{providerId:pid,modelId:mid,autoModel:mid===AUTO_MODEL_ID}); if (!s) throw new Error('Chat no longer exists'); window.dispatchEvent(new CustomEvent('nekko-session-brain', {detail:{id,session:s}})); })).then(results => { results.forEach((r,i) => { if(r.status==='rejected') useStore.getState().pushToast('error',ids[i]+': '+String(r.reason)); }); void refreshSessions(); }); }} /></div> : <>
          <ContextAction onClick={() => { menu.ids.forEach(id => onOpenChat(id)); setMenu(null); }}>Open{menu.ids.length > 1 ? ' all' : ''}</ContextAction>
          <ContextAction disabled={menu.ids.length !== 1} onClick={() => { setRenamingId(menu.ids[0]); setMenu(null); }}>Rename</ContextAction>
          {shows === 'agents' && <ContextAction onClick={() => void setChatsPinned(menu.ids, !unpinSelection)}>
            <span className="flex items-center gap-2"><PinIcon className="h-3.5 w-3.5 shrink-0 text-accent" />{unpinSelection ? 'Unpin' : 'Pin'} {menu.ids.length === 1 ? 'chat' : 'chats'}</span>
          </ContextAction>}
          {/* Chats nothing has been sent in have nothing to archive; Delete below covers them. */}
          {!menu.ids.every((id) => isDraftChat(sessions, id)) && <ContextAction onClick={() => void runAction('archive',menu.ids)}>Archive</ContextAction>}
          <ContextAction onClick={() => setMenu({...menu, model:true})}>Change model</ContextAction>
          <ContextAction onClick={() => setMenu({...menu, group:true})}>Groups and Tags</ContextAction>
          {profileChoices.length > 1 && <ContextAction onClick={() => setMenu({...menu, profile:true})}>Move to profile</ContextAction>}
          <ContextAction disabled={!menu.ids.some(id => statuses.has(id))} onClick={() => void runAction('stop',menu.ids)}>Stop{menu.ids.length > 1 ? ' all' : ''}</ContextAction>
          <ContextAction disabled={menu.ids.every(id => statuses.has(id))} onClick={() => void runAction('continue',menu.ids)}>Continue{menu.ids.length > 1 ? ' all' : ''}</ContextAction>
          <ContextAction onClick={() => void runAction('delete',menu.ids)}>Delete permanently</ContextAction>
        </>}
      </ContextMenu>}
      {groupMenu && <ContextMenu x={groupMenu.x} y={groupMenu.y} onClose={() => setGroupMenu(null)}>
        <ChatGroupManageMenu key={groupMenu.group.key} name={groupMenu.group.name} color={groupMenu.group.color} onSave={(typed, color) => editGroup(groupMenu.group, typed, color)} onDelete={() => void deleteGroup(groupMenu.group)} />
      </ContextMenu>}
      {/* An archived chat's menu: the reader's two ways out, without opening it.
          Delete still asks first, as it does from the reader. */}
      {archivedMenu && <ContextMenu x={archivedMenu.x} y={archivedMenu.y} onClose={() => setArchivedMenu(null)}>
        {archivedMenu.group ? <ChatGroupTagPickerFor ids={archivedMenu.ids} onClose={() => setArchivedMenu(null)} /> : <>
        {archivedMenu.ids.length > 1 && <div className="select-text px-3 py-2 font-mono text-2xs text-ink-faint">{archivedMenu.ids.length} chats selected</div>}
        <ContextAction onClick={() => setArchivedMenu({ ...archivedMenu, group: true })}>Groups and Tags</ContextAction>
        <ContextAction onClick={() => void restoreArchived(archivedMenu.ids)}>
          {archivedMenu.ids.length > 1 ? 'Restore all' : 'Restore chat'}
        </ContextAction>
        <ContextAction onClick={() => void deleteArchived(archivedMenu.ids)}>
          <span className="text-(--danger)">{archivedMenu.ids.length > 1 ? 'Delete all forever' : 'Delete forever'}</span>
        </ContextAction>
        </>}
      </ContextMenu>}
      {mobileNav && <div className="absolute inset-0 z-20 bg-black/40 md:hidden" onClick={() => setMobileNav(false)} />}
      <div className="md:hidden">
        <button className="btn btn-ghost" aria-label="Open agent list" aria-expanded={mobileNav}
          style={!mobileNav && showTips && sessions.some((s) => s.id === archiveTipSessionId && s.archivedAt) ? { outline: '2px solid var(--accent)', background: 'var(--surface-2)' } : undefined}
          onClick={() => setMobileNav(true)}>Agents</button>
        {!mobileNav && showTips && sessions.some((s) => s.id === archiveTipSessionId && s.archivedAt) && <div role="status" className="mt-1 max-w-40 rounded-md border border-line p-2 text-2xs text-ink-soft">
          Your archived chat is in the agent list. Open Agents, then Show archived to find or restore it.
          <button className="ml-2 text-accent" onClick={() => useStore.setState({ archiveTipSessionId: null })}>Dismiss</button>
        </div>}
      </div><aside className={`${mobileNav ? 'absolute inset-y-0 left-0 z-30 flex p-[var(--pane-gap)]' : 'hidden'} md:relative md:z-auto md:flex md:p-0`}>{Sidebar}</aside>
      {/* The handle sits inside the gap itself (negative margins) so the list
          and the windows keep their one-gap rhythm, grabbed like the window
          dividers: pointer capture, arrow keys, double-click resets. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the agent list"
        aria-valuemin={SIDEBAR_MIN_W}
        aria-valuemax={SIDEBAR_MAX_W}
        aria-valuenow={sidebarW}
        tabIndex={0}
        className="agent-list-resize group relative hidden shrink-0 cursor-col-resize md:block"
        style={{ width: 'var(--pane-gap)', marginInline: 'calc(-1 * var(--pane-gap))' }}
        onPointerDown={(e) => {
          e.preventDefault();
          const handle = e.currentTarget;
          const startX = e.clientX;
          const startW = sidebarW;
          handle.setPointerCapture(e.pointerId);
          const onMove = (ev: PointerEvent) => setSidebarW(clampSidebarWidth(startW + ev.clientX - startX));
          const onUp = (ev: PointerEvent) => {
            handle.releasePointerCapture(e.pointerId);
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', onUp);
            saveSidebarW(startW + ev.clientX - startX);
          };
          handle.addEventListener('pointermove', onMove);
          handle.addEventListener('pointerup', onUp);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            saveSidebarW(sidebarW + (e.key === 'ArrowRight' ? 16 : -16));
          } else if (e.key === 'Home') {
            e.preventDefault();
            saveSidebarW(SIDEBAR_MIN_W);
          } else if (e.key === 'End') {
            e.preventDefault();
            saveSidebarW(SIDEBAR_MAX_W);
          }
        }}
        onDoubleClick={() => saveSidebarW(SIDEBAR_DEFAULT_W)}
        title="Drag to resize the agent list · double-click resets"
      >
        <span className="absolute inset-y-0 -left-1 -right-1" />
        <span
          aria-hidden
          className="pane-grip absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      </div>
    </div>
  );
}


/** The menu on a chat group's heading: edit it (its name, which may be left empty for an unnamed group, and its colour, in one form with Save) or delete it. */
export function ChatGroupManageMenu({ name, color, onSave, onDelete }: { name: string | null; color: ChatGroupColor; onSave: (typed: string | null, color: ChatGroupColor) => void; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  return editing
    ? <div className="px-2 py-2"><NewChatGroupForm initialName={name ?? ''} initialColor={color} submitLabel="Save" onSubmit={onSave} onCancel={() => setEditing(false)} /></div>
    : <>
        <ContextAction onClick={() => setEditing(true)}>Edit group</ContextAction>
        <ContextAction onClick={onDelete}>Delete</ContextAction>
      </>;
}

/**
 * An archived chat in its group's "Show archived" list: muted and led by the
 * archive glyph (not a check: archived is not the same as done), dated by when
 * it was archived. Opening it reads it in the middle, read-only.
 */
export function ArchivedRow({
  session: s, groupColor, groupLabel, now, isActive, onOpen, onContextMenu,
}: {
  session: SessionSummary; /** The chat group's colour as CSS, for the dot before the title. */ groupColor?: string; /** The dot's accessible name. */ groupLabel?: string; now: number; isActive: boolean; onOpen: () => void; onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const at = s.archivedAt as number;
  return (
    <button
      onClick={onOpen}
      onContextMenu={onContextMenu}
      data-archived-row={s.id}
      className={`flex w-full items-center gap-2 rounded-lg py-1 pl-2 pr-2 text-left transition-colors duration-150 ${isActive ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
      title={`${s.title}\nArchived ${new Date(at).toLocaleString()}\nKept until you delete it`}
    >
      <span className="inline-grid shrink-0 place-items-center text-ink-faint" aria-label="Archived" role="img">
        <ArchiveIcon still className="h-3 w-3" />
      </span>
      {groupColor && groupLabel && <ChatGroupDot color={groupColor} name={groupLabel} label={groupLabel} />}
      <span className={`min-w-0 flex-1 truncate text-xs ${isActive ? 'text-ink-soft' : 'text-ink-faint'}`} dir="auto">{s.title || 'Untitled chat'}</span>
      <time
        className="shrink-0 text-2xs tabular-nums"
        style={{ color: 'var(--ink-faint)' }}
        dateTime={new Date(at).toISOString()}
      >
        {archivedDate(at, now)}
      </time>
    </button>
  );
}
