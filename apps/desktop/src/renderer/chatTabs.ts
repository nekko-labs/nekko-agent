import type { PendingInput, SessionSummary } from '@nekko-agent/shared';
import { sessionLane } from '@nekko-agent/shared';
import { allPanes, removePane, swapPanes } from './layout.js';
import { addZone, fillZone, openWallPane, wallAgents, zoneOf, type CommandWallState } from './commandWall.js';
import { agentStatusOfLane, type AgentStatus } from './components/WorkspaceCard.js';
import { wakeSourcesOf } from './views/agentPanelView.js';

/*
 * The Agents page as tabs (#4957). The tabs are not a second list of open
 * chats: they are the chat windows of the saved wall, in its reading order,
 * and the active tab is the wall's hero. So the board and the tabs always
 * agree about what is open, and nothing here is saved on its own.
 */

export interface ChatTab {
  /** The chat's session id (the wall pane's refId). */
  id: string;
  title: string;
  status: AgentStatus;
}

/** The open chats as tabs, in the wall's reading order. */
export function chatTabs(
  state: Pick<CommandWallState, 'root'>,
  sessions: SessionSummary[],
  isRunning: (s: SessionSummary) => boolean,
  pending: Record<string, PendingInput>,
): ChatTab[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return wallAgents(state.root).map((p) => {
    const session = byId.get(p.refId);
    if (!session) return { id: p.refId, title: 'Chat', status: 'idle' as const };
    const { lane, blocked } = sessionLane({ running: isRunning(session), pending: pending[session.id], stalled: session.stalled });
    return { id: session.id, title: session.title || 'New chat', status: agentStatusOfLane(lane, blocked, wakeSourcesOf(session)) };
  });
}

/** The tab that is showing: the wall's hero, else the first. */
export function activeTabId(state: Pick<CommandWallState, 'root' | 'hero'>): string | null {
  const agents = wallAgents(state.root);
  return (agents.find((p) => p.refId === state.hero) ?? agents[0])?.refId ?? null;
}

/**
 * Drops tab `from` where tab `to` is, the others shifting along. Each step
 * swaps two neighbouring chat windows' contents, so the windows keep their
 * places, sizes and zone names and only the chats move through them.
 */
export function moveChatTab(root: CommandWallState['root'], from: string, to: string): CommandWallState['root'] {
  const slots = wallAgents(root).map((p) => ({ id: p.id, ref: p.refId }));
  const i = slots.findIndex((s) => s.ref === from);
  const j = slots.findIndex((s) => s.ref === to);
  if (i < 0 || j < 0 || i === j) return root;
  let next = root;
  const step = i < j ? 1 : -1;
  for (let k = i; k !== j; k += step) next = swapPanes(next, slots[k].id, slots[k + step].id);
  return next;
}

/**
 * Closes a tab: the chat's window leaves the wall, and the chat stays in the
 * Agents panel and the chat list; nothing is stopped. Closing the tab that
 * shows hands the page to the one after it, else the one before.
 */
export function closeChatTab(state: CommandWallState, id: string): CommandWallState {
  const agents = wallAgents(state.root);
  const at = agents.findIndex((p) => p.refId === id);
  if (at < 0) return state;
  const shown = activeTabId(state);
  const root = removePane(state.root, agents[at].id);
  const rest = agents.filter((_, i) => i !== at);
  const hero = shown === id ? (rest[at] ?? rest[at - 1])?.refId ?? null : state.hero;
  const activeZone = state.activeZone && allPanes(root).some((p) => p.id === state.activeZone) ? state.activeZone : allPanes(root)[0]?.id ?? null;
  return { ...state, root, hero, activeZone };
}

/** The tab ⌘1 to ⌘9 stands for, or null. */
export function tabShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing' | 'defaultPrevented'>): number | null {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || !e.metaKey) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}

/**
 * Opens a chat as a tab and shows it. One already open is only shown. On the
 * board a chat opened from the panel takes the active zone, putting its agent
 * away; a tab never does that: the chat goes into an empty zone, or a new one
 * after the last tab, and every other tab stays. Only a full board (the
 * ceiling on zones) falls back to the board's own placement.
 */
export function openChatTab(state: CommandWallState, id: string): CommandWallState {
  const open = zoneOf(state.root, 'chat', id);
  if (open || !state.root) return openWallPane(state, 'chat', id);
  const empty = allPanes(state.root).find((p) => p.kind === 'zone');
  let root = empty ? state.root : null;
  let zone = empty?.id ?? null;
  if (!zone) {
    const added = addZone(state.root, { edge: 'right' });
    root = added.root;
    zone = added.id;
  }
  if (!zone) return openWallPane(state, 'chat', id);
  return { ...state, root: fillZone(root, zone, 'chat', id), hero: id, activeZone: zone };
}
