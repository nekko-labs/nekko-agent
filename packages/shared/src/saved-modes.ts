/**
 * Saved modes: named bundles of a chat's settings (where it runs, worktrees,
 * approvals, internet, incognito, tools and how they are reached, work mode, effort, MCP servers,
 * connectors, where its models run, memory, project guidance) that the composer's Mode panel applies in one click. One may be
 * the default for new chats.
 *
 * A saved mode is only a shortcut for settings that already exist per chat.
 * It adds no permission of its own: applying one is the same as flipping each
 * setting by hand. Switching an MCP server or connector off for a chat never
 * turns one on that is off or disconnected app-wide.
 *
 * Folders are not part of a mode. They belong to the task, not the way of
 * working, so switching modes never re-wires a chat's folders.
 */
import { CHAT_MODE_LABEL, type ChatMode, type ExecutionMode, type GuidanceLevel, type ChatMemory, type Session, type ToolApproach } from './chat.js';
import { getExecutionMode } from './chat.js';
import { chatEffort } from './chat-scope.js';
import type { EffortLevel } from './settings.js';

/** Glyphs a saved mode can wear in the rail; drawn by the renderer. */
export type SavedModeIcon = 'bolt' | 'dial' | 'incognito' | 'box' | 'cap' | 'sparkle' | 'shield' | 'globe-off' | 'cloud' | 'route' | 'laptop';

/**
 * Where a chat's models run. Each is made of per-chat settings that already
 * exist, so a mode never grants more than flipping them by hand:
 * - `cloud`: cloud providers only (`cloudOnly`); a model server on this
 *   machine is refused.
 * - `fusion`: Auto picks the model per turn and may move a turn between local
 *   and cloud providers (`autoModel` + `autoProviderSwitch`), never to a
 *   weaker model.
 * - `local`: models on this machine only, with the internet off (`offline`).
 */
export type ModelScope = 'cloud' | 'fusion' | 'local';

export interface SavedModeOptions {
  executionMode: ExecutionMode;
  mode: ChatMode;
  offline: boolean;
  incognito: boolean;
  /** Tools switched off, sorted so two modes compare by value. */
  disabledTools: string[];
  /**
   * Names of the saved skills the chat runs on every message. Unset (modes saved before this, and the
   * starters) matches any and changes nothing. Work modes are retired: a mode saved with one carries the
   * skills it named here (see nekko-js `work_modes`), and no `workMode` is written any more.
   */
  approachSkills?: string[];
  /**
   * The chat's effort. Modes saved before effort was per chat may leave it
   * unset, and an unset value matches any effort and leaves it as it is.
   */
  effort?: EffortLevel;
  /** MCP server ids switched off for the chat, sorted. Unset (older modes) matches any and changes nothing. */
  disabledMcpServers?: string[];
  /** Connector kinds switched off for the chat, sorted. Unset (older modes) matches any and changes nothing. */
  disabledConnectors?: string[];
  /** Where the chat's models run. Unset (older modes) matches any and changes nothing. */
  models?: ModelScope;
  /** Which memory notes the chat takes. Unset (older modes) matches any and changes nothing. */
  memory?: ChatMemory;
  /** How much project guidance the chat takes. Unset (older modes) matches any and changes nothing. */
  guidance?: GuidanceLevel;
  /** How the chat reaches its tools. Unset (older modes) matches any and changes nothing. */
  toolApproach?: ToolApproach;
  orchestrationMode?: Session['orchestrationMode'];
}

export interface SavedMode {
  id: string;
  name: string;
  icon: SavedModeIcon;
  options: SavedModeOptions;
}

/**
 * What a user starts with before saving any modes of their own: one per place
 * a chat's models can run, plus Risky business for code you do not trust (a
 * sandbox container with no network, every action asked; a local model keeps
 * the whole chat on this machine).
 */
export const STARTER_MODES: SavedMode[] = [
  { id: 'cloud', name: 'Cloud only', icon: 'cloud', options: { executionMode: 'worktree', mode: 'guardrails', offline: false, incognito: false, disabledTools: [], models: 'cloud' } },
  { id: 'fusion', name: 'Fusion', icon: 'route', options: { executionMode: 'worktree', mode: 'guardrails', offline: false, incognito: false, disabledTools: [], models: 'fusion' } },
  { id: 'local', name: 'Local only', icon: 'laptop', options: { executionMode: 'worktree', mode: 'guardrails', offline: true, incognito: false, disabledTools: [], models: 'local', toolApproach: 'code' } },
  { id: 'risky-business', name: 'Risky business', icon: 'box', options: { executionMode: 'sandbox', mode: 'ask', offline: true, incognito: false, disabledTools: [] } },
];

type ModeSettings = { savedModes?: SavedMode[]; defaultSavedModeId?: string; defaultChatMode?: ChatMode; effort?: EffortLevel };

/** The user's saved modes, or the starter set until they save their own. */
export function savedModes(settings: ModeSettings | null | undefined): SavedMode[] {
  return settings?.savedModes ?? STARTER_MODES;
}

/** Whether a mode is one of the starter set rather than one the user saved. */
export function isStarterMode(mode: Pick<SavedMode, 'id'>): boolean {
  return STARTER_MODES.some((m) => m.id === mode.id);
}

/** The mode new chats start in, when the user picked one. */
export function defaultSavedMode(settings: ModeSettings | null | undefined): SavedMode | undefined {
  const id = settings?.defaultSavedModeId;
  return id ? savedModes(settings).find((m) => m.id === id) : undefined;
}

type ChatSettings = Pick<Session, 'executionMode' | 'gitIsolation' | 'mode' | 'offline' | 'cloudOnly' | 'incognito' | 'disabledTools' | 'approachSkills' | 'effort' | 'disabledMcpServers' | 'disabledConnectors' | 'autoModel' | 'autoProviderSwitch' | 'memory' | 'guidance' | 'toolApproach' | 'orchestrationMode'>;

/** Where a chat's models run, when its settings pin it; unset when they do not. */
export function chatModelScope(session: Pick<ChatSettings, 'offline' | 'cloudOnly' | 'autoModel' | 'autoProviderSwitch'>): ModelScope | undefined {
  if (session.offline) return 'local';
  if (session.cloudOnly) return 'cloud';
  if (session.autoModel && session.autoProviderSwitch) return 'fusion';
  return undefined;
}

/** A chat's current settings in saved-mode form. */
export function sessionModeOptions(session: ChatSettings, settings?: ModeSettings | null): SavedModeOptions {
  const executionMode = getExecutionMode(session);
  const models = chatModelScope(session);
  return {
    executionMode,
    // The host forces Ask in a sandbox; read it the way the engine runs it.
    mode: executionMode === 'sandbox' ? 'ask' : session.mode ?? settings?.defaultChatMode ?? 'guardrails',
    offline: !!session.offline,
    incognito: !!session.incognito,
    disabledTools: [...(session.disabledTools ?? [])].sort(),
    approachSkills: [...(session.approachSkills ?? [])],
    ...(chatEffort(session, settings?.effort) ? { effort: chatEffort(session, settings?.effort) } : {}),
    disabledMcpServers: [...(session.disabledMcpServers ?? [])].sort(),
    disabledConnectors: [...(session.disabledConnectors ?? [])].sort(),
    ...(models ? { models } : {}),
    memory: session.memory ?? 'all',
    guidance: session.guidance ?? 'rules',
    // Only a choice the chat made: unset runs code mode on a local model and
    // the tool list elsewhere (#4764), so a mode saved from it must not pin either.
    ...(session.orchestrationMode ? { orchestrationMode: session.orchestrationMode } : {}),
    ...(session.toolApproach ? { toolApproach: session.toolApproach } : {}),
  };
}

const sameList = (a: string[], b: string[]) => {
  const as = [...a].sort(), bs = [...b].sort();
  return as.length === bs.length && as.every((t, i) => t === bs[i]);
};

/**
 * Whether two option sets would run a chat the same way. A field either side
 * leaves unset (effort, MCP servers, connectors, from a mode saved before
 * they were per chat) matches any value; `matchSavedMode` fills in a mode's
 * unset models from the chat the same way. In a sandbox the approvals
 * are always Ask and the container has no network, so neither tells two
 * sandbox modes apart.
 */
export function sameModeOptions(a: SavedModeOptions, b: SavedModeOptions): boolean {
  const sandboxed = a.executionMode === 'sandbox';
  if (a.executionMode !== b.executionMode || a.incognito !== b.incognito) return false;
  if (!sandboxed && (a.mode !== b.mode || a.offline !== b.offline)) return false;
  // Unset models on a chat means nothing pins them, which is a value of its own.
  if (a.models !== b.models) return false;
  if (a.effort && b.effort && a.effort !== b.effort) return false;
  if (a.disabledMcpServers && b.disabledMcpServers && !sameList(a.disabledMcpServers, b.disabledMcpServers)) return false;
  if (a.disabledConnectors && b.disabledConnectors && !sameList(a.disabledConnectors, b.disabledConnectors)) return false;
  if (a.approachSkills && b.approachSkills && !sameList(a.approachSkills, b.approachSkills)) return false;
  if (a.memory && b.memory && a.memory !== b.memory) return false;
  if (a.guidance && b.guidance && a.guidance !== b.guidance) return false;
  if (a.orchestrationMode && a.orchestrationMode !== b.orchestrationMode) return false;
  if (a.toolApproach && b.toolApproach && a.toolApproach !== b.toolApproach) return false;
  return sameList(a.disabledTools, b.disabledTools);
}

/** How many settings a mode pins: the ones it leaves unset match anything. */
const pinned = (m: SavedMode) => Object.values(m.options).filter((v) => v !== undefined).length;

/**
 * The saved mode a chat is in right now, if its settings match one exactly.
 * When several fit, the one that pins the most settings names it: an older
 * mode that leaves most of them unset (Deep work, say) fits nearly any chat and
 * must not take the name from the mode the chat was actually put in.
 */
export function matchSavedMode(modes: SavedMode[], current: SavedModeOptions): SavedMode | undefined {
  const fits = modes.filter((m) => sameModeOptions({
    ...m.options,
    effort: m.options.effort ?? current.effort,
    disabledMcpServers: m.options.disabledMcpServers ?? current.disabledMcpServers,
    disabledConnectors: m.options.disabledConnectors ?? current.disabledConnectors,
    models: m.options.models ?? current.models,
    approachSkills: m.options.approachSkills ?? current.approachSkills,
    memory: m.options.memory ?? current.memory,
    guidance: m.options.guidance ?? current.guidance,
    toolApproach: m.options.toolApproach ?? current.toolApproach,
  }, current));
  // Ties keep the list's order.
  return fits.reduce<SavedMode | undefined>((best, m) => (!best || pinned(m) > pinned(best) ? m : best), undefined);
}

/** The per-chat fields a model scope sets; `localModel` keeps a chat on a local model out of Cloud only. */
function modelScopePatch(models: ModelScope | undefined, localModel: boolean): Partial<Session> {
  if (models === 'cloud') return localModel ? {} : { cloudOnly: true };
  if (models === 'fusion') return { cloudOnly: false, autoModel: true, autoProviderSwitch: true };
  if (models === 'local') return { cloudOnly: false };
  return {};
}

/**
 * The per-chat patch that puts a chat in a mode. A cloud model cannot go
 * offline and a local one cannot go cloud-only, so those are left as they are
 * for such a chat rather than refused (`modePatchSkips` names what was left).
 * Fields the mode leaves unset (effort, MCP servers, connectors, models) stay
 * as they are.
 */
export function sessionPatchForMode(options: SavedModeOptions, opts: { cloudModel?: boolean } = {}): Partial<Session> {
  // Without a model to go by (a new chat) nothing is held back.
  const localModel = opts.cloudModel === false;
  return {
    executionMode: options.executionMode,
    gitIsolation: options.executionMode === 'worktree',
    mode: options.mode,
    ...(opts.cloudModel && options.offline ? {} : { offline: options.offline }),
    incognito: options.incognito,
    disabledTools: [...options.disabledTools],
    ...(options.effort ? { effort: options.effort } : {}),
    ...(options.disabledMcpServers ? { disabledMcpServers: [...options.disabledMcpServers] } : {}),
    ...(options.disabledConnectors ? { disabledConnectors: [...options.disabledConnectors] } : {}),
    ...modelScopePatch(options.models, localModel),
    ...(options.approachSkills ? { approachSkills: [...options.approachSkills] } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.guidance ? { guidance: options.guidance } : {}),
    ...(options.orchestrationMode ? { orchestrationMode: options.orchestrationMode } : {}),
    ...(options.toolApproach ? { toolApproach: options.toolApproach } : {}),
  };
}

/** What `sessionPatchForMode` had to leave as it was for this chat's model, if anything. */
export function modePatchSkips(options: SavedModeOptions, opts: { cloudModel: boolean }): 'offline' | 'cloudOnly' | undefined {
  if (opts.cloudModel && options.offline && options.executionMode !== 'sandbox') return 'offline';
  if (!opts.cloudModel && options.models === 'cloud') return 'cloudOnly';
  return undefined;
}

const MODEL_SCOPE_LABEL: Record<ModelScope, string> = { cloud: 'cloud models', fusion: 'local + cloud', local: 'local models' };

/** One item of a mode's summary: which setting (`key`), its value, and the words for it. */
export interface SavedModeSummaryPart {
  key: 'where' | 'models' | 'approvals' | 'offline' | 'incognito' | 'effort' | 'memory' | 'guidance' | 'code';
  value: string;
  label: string;
}

/** Where it runs, then anything unusual, as parts (the Mode button draws each as an icon). */
export function savedModeSummaryParts(options: SavedModeOptions): SavedModeSummaryPart[] {
  const where = options.executionMode === 'sandbox' ? 'sandbox' : options.executionMode === 'worktree' ? 'worktree' : 'local';
  // Local models are offline by definition, and a sandbox has no network.
  const offline = options.offline && options.models !== 'local' ? (options.executionMode === 'sandbox' ? 'no network' : 'offline') : '';
  const approvals = options.mode === 'guardrails' ? '' : CHAT_MODE_LABEL[options.mode]?.toLowerCase();
  const parts: (SavedModeSummaryPart | false | undefined | '')[] = [
    { key: 'where', value: where, label: where },
    options.models && { key: 'models', value: options.models, label: MODEL_SCOPE_LABEL[options.models] },
    approvals && { key: 'approvals', value: options.mode, label: approvals },
    offline && { key: 'offline', value: offline, label: offline },
    options.incognito && { key: 'incognito', value: 'on', label: 'incognito' },
    options.effort && options.effort !== 'normal' && { key: 'effort', value: options.effort, label: options.effort },
    options.memory && options.memory !== 'all' && { key: 'memory', value: options.memory, label: `memory ${options.memory}` },
    options.guidance && options.guidance !== 'rules' && { key: 'guidance', value: options.guidance, label: `rules ${options.guidance}` },
    options.toolApproach === 'code' && { key: 'code', value: 'code', label: 'code mode' },
  ];
  return parts.filter((p): p is SavedModeSummaryPart => !!p);
}

/** A short line for the rail: where it runs, then anything unusual. */
export function savedModeSummary(options: SavedModeOptions): string {
  return savedModeSummaryParts(options).map((p) => p.label).join(' · ');
}

/** A fresh id for a mode the user is saving, unique among `modes`. */
export function newSavedModeId(name: string, modes: SavedMode[]): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mode';
  let id = base, n = 2;
  while (modes.some((m) => m.id === id)) id = `${base}-${n++}`;
  return id;
}
