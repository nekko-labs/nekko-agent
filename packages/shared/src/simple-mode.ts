/*
 * What shows (spec desktop/show-or-hide-each-piece): every listed piece of the
 * chat and app has one switch, Show or Hide, chosen per device in Settings >
 * Customize > What shows. There is no Simple or Detailed mode on the desktop
 * any more (decision 0144). Philip's rule is still contextual relevance: a
 * shown piece that means nothing right now stays out of sight, and capability
 * never goes away, only what sits on screen.
 *
 * The iPhone (SimpleMode.swift) and Android (SimpleMode.kt) apps keep their own
 * Simple and Expert copies of this list until #4092 brings them over.
 */

/**
 * Where a piece shows: always (when it has something to show), never, or
 * (`auto`) only while its `when` condition holds. The switch reads `auto` as
 * Show: it is the contextual way of showing.
 */
export type SimpleVisibility = 'show' | 'hide' | 'auto';

export type SimplePlatform = 'desktop' | 'phone';

/** What is true right now that can make a piece relevant. */
export interface SimpleContext {
  /** A local model is running on this device: see `localModelRunning`. */
  localModel?: boolean;
  /** This chat has changed files. */
  changes?: boolean;
  /** This chat has a pull request. */
  pr?: boolean;
  /** Agents are at work in the background: see `agentMonitorRelevant`. */
  agents?: boolean;
  /** This desktop has a connected computer. */
  computers?: boolean;
  /** This computer is set up as a CI runner. */
  runners?: boolean;
}

export type SimpleCondition = keyof SimpleContext;

export interface SimpleItem {
  id: string;
  /** The page and area it sits in, as Settings groups it. */
  area: string;
  label: string;
  hint: string;
  platforms: readonly SimplePlatform[];
  default: SimpleVisibility;
  /** It has nothing to show without this, whatever is chosen. */
  needs?: SimpleCondition;
  /** What makes it relevant: `auto` waits for this. */
  when?: SimpleCondition;
  /** Not the person's to switch on the desktop: it is always at its default, whatever was saved. */
  fixed?: boolean;
}

const D = ['desktop'] as const;
const P = ['phone'] as const;
const DP = ['desktop', 'phone'] as const;

export const SIMPLE_ITEMS: readonly SimpleItem[] = [
  { id: 'worktree', area: 'Chat · header', label: 'Git checkout chip', hint: 'Which branch or worktree the chat works in', platforms: D, default: 'hide' },
  { id: 'changes', area: 'Chat · header', label: 'Changes', hint: 'How many files the agent changed, while this chat has changed files', platforms: DP, default: 'show', needs: 'changes' },
  { id: 'change-lines', area: 'Chat · header', label: 'Lines added and removed', hint: 'The +12 −3 beside Changes', platforms: D, default: 'hide', needs: 'changes' },
  { id: 'logs', area: 'Chat · header', label: 'Agent logs', hint: 'The raw command log', platforms: D, default: 'hide' },
  { id: 'agent-monitor', area: 'Chat · header', label: 'Agent Monitor', hint: 'Sub-agents, queued work and artifacts, while agents run in the background', platforms: D, default: 'auto', when: 'agents' },
  { id: 'hardware', area: 'Chat · header', label: 'Hardware strip', hint: 'CPU, memory and GPU dials under the title, while a local model runs', platforms: P, default: 'auto', when: 'localModel' },
  { id: 'computers', area: 'Agents wall', label: 'Connected computers', hint: 'Run on, the computer chip, grouping and icons, once a computer is connected', platforms: D, default: 'show', needs: 'computers' },
  { id: 'ph-subtitle', area: 'Chat · header', label: 'Model and computer under the title', hint: 'Like "Opus 5.5 · Studio Mac"', platforms: P, default: 'hide' },
  { id: 'thinking', area: 'Chat · conversation', label: 'Reasoning', hint: 'What the model thought, inside each group of working steps', platforms: DP, default: 'hide' },
  { id: 'stats', area: 'Chat · conversation', label: 'Reply stats', hint: 'Tokens, speed and time under each reply', platforms: D, default: 'hide' },
  { id: 'pr-status', area: 'Chat · conversation', label: 'Pull request status', hint: 'The live PR card and PR chips, while this chat has a pull request', platforms: DP, default: 'show', needs: 'pr' },
  { id: 'privacy', area: 'Chat · message box', label: 'Privacy Shield', hint: 'What is masked before a message leaves this computer, above the message box', platforms: D, default: 'hide', fixed: true },
  { id: 'model', area: 'Chat · message box', label: 'Model name and picker', hint: 'Switch between Claude, ChatGPT or a local model', platforms: DP, default: 'show', fixed: true },
  { id: 'effort', area: 'Chat · message box', label: 'Effort', hint: 'How hard the model works, beside the model', platforms: DP, default: 'show', fixed: true },
  { id: 'asks', area: 'Chat · message box', label: 'Approvals', hint: 'When the agent stops to ask you, in plain words', platforms: P, default: 'show' },
  { id: 'cost', area: 'Chat · message box', label: 'Cost and limits', hint: 'What this chat has cost, and plan limits', platforms: D, default: 'hide', fixed: true },
  { id: 'tools', area: 'Chat · message box', label: 'Tools and MCP menus', hint: 'Turn single tools and MCP servers on or off', platforms: D, default: 'hide', fixed: true },
  { id: 'internet', area: 'Chat · message box', label: 'Internet switch', hint: 'Turn the internet off for this chat. Stays on screen while it is off', platforms: D, default: 'hide', fixed: true },
  { id: 'context', area: 'Chat · message box', label: 'Usage ring', hint: 'How full this chat is', platforms: DP, default: 'show', fixed: true },
  { id: 'context-count', area: 'Chat · message box', label: 'Usage numbers', hint: 'The token count beside the ring. Hidden, it is in the ring\'s tooltip', platforms: D, default: 'hide', fixed: true },
  { id: 'run-settings', area: 'Chat · message box', label: 'Run settings', hint: 'Offline, incognito, Git branch and tool style, in the model menu', platforms: P, default: 'hide' },
  { id: 'ph-git', area: 'Chat · conversation', label: 'Git', hint: 'The Git screen and commits', platforms: P, default: 'hide' },
  { id: 'cardmeta', area: 'Agents wall', label: 'Model and tokens on window cards', hint: 'Like "Opus 5.5 · 48k context"', platforms: D, default: 'hide' },
  // The desktop's Monitors panel is not listed: the monitors checked in its
  // Configure menu are what it shows (mon-hw and mon-budget were here until 2026-11-06).
  { id: 'ci', area: 'Workflows', label: 'CI runners', hint: 'Use this computer as a CI runner. Shows on its own once it is one', platforms: D, default: 'auto', when: 'runners' },
  { id: 'engine', area: 'Models', label: 'Model server details', hint: 'Engine, load settings and advanced flags', platforms: D, default: 'hide' },
  { id: 'set-tools', area: 'Settings', label: 'Advanced settings', hint: 'Tools, agent loop, hooks, sandbox, developer pages and pairing a first computer', platforms: D, default: 'hide' },
  { id: 'ph-monitors', area: 'Phone · chats list', label: 'Monitors row', hint: 'Hardware and loaded models in Chats', platforms: P, default: 'auto', when: 'localModel' },
  { id: 'statusbar', area: 'Window', label: 'Status bar', hint: 'Branch, folder, model, context used and CPU along the bottom of the window', platforms: D, default: 'hide' },
];

/** Choices that differ from the defaults, by item id. */
export type SimpleChoices = Readonly<Record<string, SimpleVisibility>>;

const BY_ID = new Map(SIMPLE_ITEMS.map((i) => [i.id, i]));

/** A Model Server's state, here or as a connected computer reports it. */
export type SimpleEngine = { running?: boolean; resident?: readonly unknown[] } | null | undefined;

/**
 * Whether a local model is running on this device or a connected computer. The
 * one check everything contextual reads.
 */
export function localModelRunning(engine: SimpleEngine, connected: readonly SimpleEngine[] = []): boolean {
  return [engine, ...connected].some((e) => !!e?.running && (e.resident?.length ?? 0) > 0);
}

/**
 * The machine the hardware monitor reads: this device if a model runs here,
 * else the index of the first connected computer running one, else null.
 */
export function localModelHost(engine: SimpleEngine, connected: readonly SimpleEngine[] = []): 'here' | number | null {
  if (localModelRunning(engine)) return 'here';
  const at = connected.findIndex((e) => localModelRunning(e));
  return at < 0 ? null : at;
}

/**
 * Whether the Agent Monitor button means anything: a sub-agent of this chat is
 * running, or its Claude Code has background tasks. Queued messages and
 * artifacts stay out: the first are already above the message box, and the
 * second are not news.
 */
export function agentMonitorRelevant(work: { runningSubAgents: number; backgroundTasks: number }): boolean {
  return work.runningSubAgents > 0 || work.backgroundTasks > 0;
}

/** The values an item can be saved with. `show` on a contextual piece pins it on. */
export function simpleOptions(item: SimpleItem): readonly SimpleVisibility[] {
  return item.default === 'auto' ? ['auto', 'show', 'hide'] : ['show', 'hide'];
}

/** Where an item shows, after the person's choice. Unknown ids always show. */
export function simpleVisibility(id: string, choices: SimpleChoices = {}): SimpleVisibility {
  const item = BY_ID.get(id);
  if (!item) return 'show';
  return item.fixed ? item.default : choices[id] ?? item.default;
}

/**
 * Whether an item is on screen now. Hide always wins, and `needs` is required
 * whatever is chosen. Otherwise Show is on and `auto` waits for its condition.
 */
export function simpleShown(id: string, choices: SimpleChoices = {}, context: SimpleContext = {}): boolean {
  const item = BY_ID.get(id);
  const v = simpleVisibility(id, choices);
  if (v === 'hide' || (item?.needs && !context[item.needs])) return false;
  if (v === 'auto') return !!item?.when && !!context[item.when];
  return true;
}

/** The switch's position: Show for `show` and `auto`, off for `hide`. */
export function pieceOn(id: string, choices: SimpleChoices = {}): boolean {
  return simpleVisibility(id, choices) !== 'hide';
}

/**
 * What to save when a switch moves: null goes back to the default. Turning a
 * contextual piece back on restores its contextual default, not a pin.
 */
export function pieceChoice(item: SimpleItem, on: boolean): SimpleVisibility | null {
  if (on) return item.default === 'hide' ? 'show' : null;
  return item.default === 'hide' ? null : 'hide';
}

/**
 * Saved choices, keeping only known ids with values that item offers. Never
 * throws. A choice equal to the default is dropped, unless `keepDefaults`: a
 * Style plugin can move the default, so the person's own Show must stay.
 */
export function parseSimpleChoices(raw: unknown, keepDefaults = false): Record<string, SimpleVisibility> {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return {}; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, SimpleVisibility> = {};
  for (const [id, v] of Object.entries(value)) {
    const item = BY_ID.get(id);
    if (item && simpleOptions(item).includes(v as SimpleVisibility) && (keepDefaults || v !== item.default)) out[id] = v as SimpleVisibility;
  }
  return out;
}

/** Items whose default was Detailed only before 2026-12-04; the rest defaulted to Show, or to auto for the monitors. */
const WAS_DETAILED_ONLY = new Set(['worktree', 'logs', 'agent-monitor', 'ph-subtitle', 'cost', 'privacy', 'tools', 'internet', 'thinking', 'stats', 'run-settings', 'ph-git', 'cardmeta', 'ci', 'engine', 'set-tools']);
const OLD_AUTO = new Set(['hardware', 'ph-monitors']);
/** Pieces that were part of Detailed's layout rather than a listed control. */
const DETAILED_LAYOUT = ['change-lines', 'context-count'];
/** Pieces added after the modes went: neither Simple nor Detailed had them, so a carry-over never turns them on. */
const NEW_PIECES = new Set(['statusbar']);

/**
 * Carries a Simple or Detailed setup over to Show and Hide, once, so nobody's
 * screen changes: what they saw stays, what was out of sight stays out.
 * `raw` is the old `nekko.simpleChoices` (values show, expert, hide, auto).
 */
export function migrateModeChoices(expert: boolean, raw: unknown): Record<string, SimpleVisibility> {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { value = {}; }
  }
  const old = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const next: Record<string, SimpleVisibility> = {};
  for (const item of SIMPLE_ITEMS) {
    if (NEW_PIECES.has(item.id)) continue;
    if (DETAILED_LAYOUT.includes(item.id)) { next[item.id] = expert ? 'show' : 'hide'; continue; }
    const fallback = WAS_DETAILED_ONLY.has(item.id) ? 'expert' : OLD_AUTO.has(item.id) ? 'auto' : 'show';
    const saved = old[item.id];
    const was = saved === 'show' || saved === 'expert' || saved === 'hide' || (saved === 'auto' && item.default === 'auto') ? saved : fallback;
    if (was === 'hide' || was === 'auto') next[item.id] = was;
    else if (was === 'show') next[item.id] = 'show';
    else next[item.id] = expert ? 'show' : item.when ? 'auto' : 'hide';
  }
  return parseSimpleChoices(next);
}

/**
 * Every piece of one platform on, as Detailed had it: the Agent Monitor and CI
 * runners pinned, the hardware strip still waiting for a local model.
 */
export function everyPieceOn(platform: SimplePlatform = 'desktop'): Record<string, SimpleVisibility> {
  const all = migrateModeChoices(true, null);
  return Object.fromEntries(Object.entries(all).filter(([id]) => BY_ID.get(id)?.platforms.includes(platform)));
}

/** The items for one platform, grouped by area in catalogue order. */
export function simpleAreas(platform: SimplePlatform): Array<{ area: string; items: SimpleItem[] }> {
  const areas: Array<{ area: string; items: SimpleItem[] }> = [];
  for (const item of SIMPLE_ITEMS) {
    if (!item.platforms.includes(platform) || (platform === 'desktop' && item.fixed)) continue;
    const last = areas.find((a) => a.area === item.area);
    if (last) last.items.push(item); else areas.push({ area: item.area, items: [item] });
  }
  return areas;
}
