/**
 * How the Agents panel arranges its cards: what it groups them by, what order
 * each group is in, and what it shows. A per-window preference, remembered like
 * the panel's width, not a setting.
 *
 * The defaults group the cards by activity (where each agent is in its loop), in the
 * order cards were dragged into (newest first for the rest), every detail and
 * empty groups hidden.
 */

import type { SessionSummary } from '@nekko-agent/shared';

export type AgentGroupBy = 'project' | 'status' | 'date' | 'computer' | 'profile' | 'none';
export type AgentSortBy = 'manual' | 'updated' | 'created' | 'name';
export type SortDirection = 'desc' | 'asc';

export type AgentPanelView = {
  groupBy: AgentGroupBy;
  sortBy: AgentSortBy;
  direction: SortDirection;
  /** The model, context, git and sub-agent lines under each card's title. */
  showMetadata: boolean;
  showModel: boolean;
  showContext: boolean;
  showPullRequests: boolean;
  showGit: boolean;
  showSubagents: boolean;
  /** Default tree disclosure for a Done chat not currently selected. */
  collapseDoneSubagents: boolean;
  showWindows: boolean;
  showUpdated: boolean;
  /** Chats an automation started (they carry a task id). */
  showAutomations: boolean;
  /** Groups with nothing in them, shown with a muted dash placeholder. */
  showEmptyGroups: boolean;
  /** Which computer a card's agent runs on, for a card on another computer. */
  showComputer: boolean;
  /** A computer's icon on its card and group heading, when it has one. */
  showComputerIcons: boolean;
  /** Chats of the same chat group sit together under a sub-heading inside each group. */
  clusterChatGroups: boolean;
};

export const DEFAULT_AGENT_PANEL_VIEW: AgentPanelView = {
  groupBy: 'status',
  sortBy: 'manual',
  direction: 'desc',
  showMetadata: true,
  showModel: true,
  showContext: true,
  showPullRequests: true,
  showGit: true,
  showSubagents: true,
  collapseDoneSubagents: true,
  showWindows: true,
  showUpdated: true,
  showAutomations: true,
  showEmptyGroups: false,
  showComputer: true,
  showComputerIcons: true,
  clusterChatGroups: true,
};

export const GROUP_BY_LABELS: Record<AgentGroupBy, string> = {
  project: 'Project',
  status: 'Activity',
  date: 'Date',
  computer: 'Computer',
  profile: 'Profile',
  none: 'None',
};

export const SORT_BY_LABELS: Record<AgentSortBy, string> = {
  manual: 'Manual',
  updated: 'Last updated',
  created: 'Date created',
  name: 'Name',
};

export const AGENT_PANEL_VIEW_KEY = 'nekko.agentPanelView';

const GROUPS: AgentGroupBy[] = ['project', 'status', 'date', 'computer', 'profile', 'none'];
const SORTS: AgentSortBy[] = ['manual', 'updated', 'created', 'name'];

/** Read a saved view, keeping only fields that are still valid. */
export function parseAgentPanelView(raw: string | null): AgentPanelView {
  if (!raw) return DEFAULT_AGENT_PANEL_VIEW;
  let saved: Partial<Record<keyof AgentPanelView, unknown>>;
  try { saved = JSON.parse(raw); } catch { return DEFAULT_AGENT_PANEL_VIEW; }
  if (!saved || typeof saved !== 'object') return DEFAULT_AGENT_PANEL_VIEW;
  const d = DEFAULT_AGENT_PANEL_VIEW;
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    groupBy: GROUPS.includes(saved.groupBy as AgentGroupBy) ? saved.groupBy as AgentGroupBy : d.groupBy,
    sortBy: SORTS.includes(saved.sortBy as AgentSortBy) ? saved.sortBy as AgentSortBy : d.sortBy,
    direction: saved.direction === 'asc' || saved.direction === 'desc' ? saved.direction : d.direction,
    showMetadata: bool(saved.showMetadata, d.showMetadata),
    showModel: bool(saved.showModel, d.showModel),
    showContext: bool(saved.showContext, d.showContext),
    showPullRequests: bool(saved.showPullRequests, d.showPullRequests),
    showGit: bool(saved.showGit, d.showGit),
    showSubagents: bool(saved.showSubagents, d.showSubagents),
    collapseDoneSubagents: bool(saved.collapseDoneSubagents, d.collapseDoneSubagents),
    showWindows: bool(saved.showWindows, d.showWindows),
    showUpdated: bool(saved.showUpdated, d.showUpdated),
    showAutomations: bool(saved.showAutomations, d.showAutomations),
    showEmptyGroups: bool(saved.showEmptyGroups, d.showEmptyGroups),
    showComputer: bool(saved.showComputer, d.showComputer),
    showComputerIcons: bool(saved.showComputerIcons, d.showComputerIcons),
    clusterChatGroups: bool(saved.clusterChatGroups, d.clusterChatGroups),
  };
}

export function readAgentPanelView(): AgentPanelView {
  try { return parseAgentPanelView(localStorage.getItem(AGENT_PANEL_VIEW_KEY)); } catch { return DEFAULT_AGENT_PANEL_VIEW; }
}

export function saveAgentPanelView(view: AgentPanelView): void {
  try { localStorage.setItem(AGENT_PANEL_VIEW_KEY, JSON.stringify(view)); } catch { /* private mode */ }
}

export function isDefaultView(view: AgentPanelView): boolean {
  return (Object.keys(DEFAULT_AGENT_PANEL_VIEW) as Array<keyof AgentPanelView>).every((k) => view[k] === DEFAULT_AGENT_PANEL_VIEW[k]);
}

/**
 * Cards can be dragged into order whenever the sort is Manual, in any grouping:
 * by project the order is saved per project, elsewhere in the panel's own order
 * (panelOrder.ts). Any other sort decides the order itself.
 */
export function canReorder(view: AgentPanelView): boolean {
  return view.sortBy === 'manual';
}

/**
 * Pick a sort. Names start A to Z and dates start newest first, so choosing a
 * sort reads the natural way round without a second trip for the direction.
 */
export function withSort(view: AgentPanelView, sortBy: AgentSortBy): AgentPanelView {
  if (sortBy === view.sortBy) return view;
  return { ...view, sortBy, direction: sortBy === 'name' ? 'asc' : 'desc' };
}

/** What a card is sorted and dated by. */
export type SortableCard = { title: string; updatedAt: number; createdAt: number; order?: number };

/**
 * When a chat last had activity, as its card shows it: the last reply while the
 * card shows that time (idle or done), else the save time. Saving also happens
 * when the user only files the chat under a group or tag, which is not activity.
 */
export function activityAt(chat: { updatedAt: number; lastReplyAt?: number }, status: string | undefined): number {
  return shownReplyAt(chat, status) ?? chat.updatedAt;
}

/**
 * The time a card prints as "x ago": the last reply, while the chat is idle, done
 * or unstatused; undefined otherwise. The card and every sort read this one
 * helper, so the order can never disagree with the time on screen.
 */
export function shownReplyAt(chat: { lastReplyAt?: number }, status: string | undefined): number | undefined {
  const shown = !status || status === 'done' || status === 'idle';
  return shown && chat.lastReplyAt ? chat.lastReplyAt : undefined;
}

/** Compare two cards for the chosen order. */
export function compareCards(view: Pick<AgentPanelView, 'sortBy' | 'direction'>) {
  return (a: SortableCard, b: SortableCard): number => {
    if (view.sortBy === 'manual') {
      // Dragged cards above never-dragged ones, which fall back to recency.
      if (a.order != null && b.order != null) return a.order - b.order;
      if (a.order != null) return -1;
      if (b.order != null) return 1;
      return b.updatedAt - a.updatedAt;
    }
    const sign = view.direction === 'asc' ? 1 : -1;
    if (view.sortBy === 'name') {
      const byName = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
      return byName === 0 ? b.updatedAt - a.updatedAt : sign * byName;
    }
    const at = (c: SortableCard) => (view.sortBy === 'created' ? c.createdAt : c.updatedAt);
    return sign * (at(a) - at(b));
  };
}

/** Chats parked on a question or an approval. Shows only while it has some. */
export const NEEDS_INPUT_GROUP = 'status:input';

/** Chats nothing has been sent in yet. This group shows only while it has some. */
export const DRAFT_GROUP = 'status:draft';

/** The activity groups: what needs you first, the agent loop in order, then the stopped. */
export const STATUS_GROUPS = [
  { key: NEEDS_INPUT_GROUP, name: 'Needs input' },
  { key: DRAFT_GROUP, name: 'Draft' },
  { key: 'status:building', name: 'Building' },
  { key: 'status:verifying', name: 'Verifying' },
  { key: 'status:watching', name: 'Watching' },
  { key: 'status:done', name: 'Done' },
] as const;

/**
 * What a stopped chat is still watching: its armed watches, and the background
 * watchers of its Claude Code, which has no `agent_watch`.
 */
export function wakeSourcesOf(chat: Pick<SessionSummary, 'activeWatchCount' | 'backgroundWatchCount'> | null | undefined): number {
  return (chat?.activeWatchCount ?? 0) + (chat?.backgroundWatchCount ?? 0);
}

/**
 * A chat's activity group. Any `status` covers a first message on its way, which
 * no summary shows yet. A chat waiting on you leaves its phase until answered.
 * A working chat is in its phase, landing work (Shipping) included under
 * Verifying; one stopped on an error stays there, its glyph saying so. Reading
 * and changing are one phase, Building, so a chat that has only just been
 * sent, or only reads, is Building too (an older engine still says
 * `exploring`). A chat that has stopped is Watching while something can still
 * wake it, otherwise Done.
 */
export function statusGroupOf(chat: Pick<SessionSummary, 'exchangeCount' | 'phase' | 'activeWatchCount' | 'backgroundWatchCount'> | null | undefined, status: 'working' | 'input' | 'error' | 'done' | 'idle' | undefined): string {
  if (status === 'input') return NEEDS_INPUT_GROUP;
  if (status !== 'working' && status !== 'error') {
    if (chat?.exchangeCount === 0) return DRAFT_GROUP;
    return wakeSourcesOf(chat) > 0 ? 'status:watching' : 'status:done';
  }
  const phase: string | undefined = chat?.phase;
  return phase === 'verifying' || phase === 'shipping' ? 'status:verifying' : 'status:building';
}

type ChatStatus = 'working' | 'input' | 'error' | 'done' | 'idle' | undefined;

/**
 * A chat's status with its sub-agents', which have no card of their own: one
 * waiting on you makes the chat wait on you, and one working keeps an idle
 * chat working. A Claude Agent chat ends its turn while the sub-agents it
 * started in the background run on, and it is not done until they report back.
 */
export function statusWithSubagents(own: ChatStatus, kids: ReadonlyArray<ChatStatus>): ChatStatus {
  if (kids.includes('input')) return 'input';
  if (own && own !== 'done' && own !== 'idle') return own;
  return kids.includes('working') ? 'working' : own;
}

export type GroupActivityKind = 'building' | 'verifying' | 'watching';

/**
 * What a status group's heading shows as live, given the status of each chat in
 * it. A phase group is live only while a chat in it works, since a chat stopped
 * on an error stays in its phase. Watching is live while it holds a chat: the
 * armed watch is the activity.
 */
export function groupActivityOf(key: string, statuses: ReadonlyArray<string | undefined>): GroupActivityKind | null {
  if (key === 'status:watching') return statuses.length > 0 ? 'watching' : null;
  if (!statuses.includes('working')) return null;
  if (key === 'status:building') return 'building';
  if (key === 'status:verifying') return 'verifying';
  return null;
}

/** The date groups, newest first. */
export const DATE_GROUPS = [
  { key: 'date:today', name: 'Today' },
  { key: 'date:yesterday', name: 'Yesterday' },
  { key: 'date:week', name: 'Previous 7 days' },
  { key: 'date:month', name: 'Previous 30 days' },
  { key: 'date:older', name: 'Older' },
] as const;

/** The date group a time falls in, counted in local calendar days. */
export function dateGroupOf(at: number, now: number): string {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (at >= today) return 'date:today';
  if (at >= today - day) return 'date:yesterday';
  if (at >= today - 7 * day) return 'date:week';
  if (at >= today - 30 * day) return 'date:month';
  return 'date:older';
}

/**
 * Which kind of window the Agents panel lists, picked in the switcher at its
 * top. Agents is the agent cards; Terminals and Photos and videos are those
 * cards on their own. Browsers lists the pages served on this computer and
 * Files the connected folders, each opening a window of its own with no agent
 * needed (#2824), then the agents, whose Browser or Files drawer a row opens.
 * Remembered per window, like the view.
 */
export type AgentPanelShows = 'agents' | 'terminals' | 'media' | 'files';

export const AGENT_PANEL_SHOWS: ReadonlyArray<{ id: AgentPanelShows; label: string }> = [
  { id: 'agents', label: 'Agents' },
  { id: 'terminals', label: 'Terminals' },
  { id: 'media', label: 'Photos and videos' },
  { id: 'files', label: 'Files' },
];

export const AGENT_PANEL_SHOWS_KEY = 'nekko.agentPanelShows';

export function parseAgentPanelShows(raw: string | null): AgentPanelShows {
  return AGENT_PANEL_SHOWS.find((s) => s.id === raw)?.id ?? 'agents';
}

export function readAgentPanelShows(): AgentPanelShows {
  try { return parseAgentPanelShows(localStorage.getItem(AGENT_PANEL_SHOWS_KEY)); } catch { return 'agents'; }
}

export function saveAgentPanelShows(shows: AgentPanelShows): void {
  try { localStorage.setItem(AGENT_PANEL_SHOWS_KEY, shows); } catch { /* private mode */ }
}
