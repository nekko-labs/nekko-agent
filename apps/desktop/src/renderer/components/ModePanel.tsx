import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { allowModeChange } from './YoloWarning.js';
import { createPortal } from 'react-dom';
import { CHAT_MODE_LABEL, computerIdOf, matchSkills } from '@nekko-agent/shared';
import { ComputerGlyph, computerBlock, thisComputerName } from './ComputerChip.js';
import { RunOnPicker, canMoveChat, moveBlankChat, useRunOnShown } from './RunOnPicker.js';
import type { ChatMode, EffortLevel, SavedModeSummaryPart, ExecutionMode, ModelScope, GuidanceLevel, ChatMemory, SavedMode, SavedModeIcon, Session, ToolApproach } from '@nekko-agent/shared';
import {
  CONNECTOR_CATALOG, ORCHESTRATION_CHOICES, type OrchestrationStrategy, chatStrategy, chatModelScope, defaultSavedMode, getExecutionMode, matchSavedMode, newSavedModeId,
  modePatchSkips, savedModeSummary, savedModeSummaryParts, savedModes, sessionModeOptions, sessionPatchForMode,
} from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { effectiveToolApproach, isExternalEngine, useChatEngine, type ChatEngine } from './codeModeLock.js';
import { ToolsList, toolCounts, useChatTools } from './ChatControls.js';
import {
  BoltIcon, CapIcon, ChatIcon, CheckIcon, CodeIcon, ChevronIcon, CloseIcon, CloudIcon, CompassIcon, CubeIcon, DialIcon, DocTextIcon,
  ExternalIcon, FolderIcon, GaugeIcon, InfoIcon, ListIcon, GlobeIcon, GlobeOffIcon, IncognitoIcon, LaptopIcon, LockIcon, PlugIcon, PlusIcon,
  RouteIcon, ServerIcon, ShieldCheckIcon, ShieldIcon, SparkleIcon, StarIcon, WorktreeIcon, WrenchIcon,
} from '../icons.js';
import { aboutIncognito } from '../incognito.js';
import { BrainCircuitIcon, CHAT_MODE_ICON, FusionIcon, GfLockIcon, ShieldQuestionIcon } from '../gentleface-icons.js';
import { OrchestrationGuide, orchestrationSummary } from './OrchestrationGuide.js';
import { HoverTip } from './HoverTip.js';
import { SearchablePicker } from './SearchablePicker.js';
import { pickInList, writeAfterPicks } from '../pickQueue.js';
import { loadSkillUsage, quickPicks } from '../skillUsage.js';
import { usePluginConnectors } from './pluginConnectors.js';
import { FolderPicker } from './FolderPicker.js';
import { useLiveRun } from '../liveRuns.js';
import { lowerLabel, msg, tx, useTexts } from '../texts.js';

const WORKTREE_DOCS = 'https://git-scm.com/docs/git-worktree';
export const CODE_MODE_DOCS = 'https://nekkoagent.com/docs/code-mode';

/** What the Code mode switch does, behind its info icon. */
const CODE_MODE_TIP = 'The model writes JavaScript that calls your tools in a sandbox, instead of being handed every tool definition. It looks up a tool only when it needs it, and only what the code returns reaches the model, so long tool lists and big results cost far fewer tokens. Which tools are on, and every approval, stay the same. On by default except on small local models.';

export const SAVED_MODE_GLYPH: Record<SavedModeIcon, (p: { className?: string }) => React.ReactElement> = {
  bolt: BoltIcon, dial: DialIcon, incognito: IncognitoIcon, box: CubeIcon, cap: CapIcon, sparkle: SparkleIcon, shield: ShieldIcon, 'globe-off': GlobeOffIcon,
  cloud: CloudIcon, route: RouteIcon, laptop: LaptopIcon,
};

/** Why a mode or scope could not be applied as is to a chat on this model. */
const SKIP_NOTE = {
  offline: 'This chat is on a cloud model, so the internet stays on. Pick a local model to keep it on this machine.',
  cloudOnly: msg('This chat is on a local model, so Cloud only is not set. Pick a cloud model first.'),
};

/** Tell the open chat pane its model changed (Auto on), as the model picker does. */
const announceBrain = (s: Session | null) => {
  if (s) window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id: s.id, session: s } }));
};

const MEMORY_DESC: Record<ChatMemory, string> = {
  all: msg("Your global notes and the notes for this chat's folders."),
  project: msg("Only the notes for this chat's folders."),
  off: msg('No memory notes in this chat.'),
};

const APPROVAL_DESC: Record<ChatMode, string> = {
  ask: 'Asks before every file write and command.',
  guardrails: 'Edits files and runs read-only commands freely; asks before any other command.',
  yolo: 'Never asks (deny rules still block). Pair it with a sandbox or worktree.',
};

/** The same, in the few words a row has room for (the Simple view). */
const APPROVAL_LINE: Record<ChatMode, string> = {
  ask: 'Before every file change and command',
  guardrails: 'Edits freely, asks before most commands',
  yolo: 'Never asks',
};

type Deps = {
  session: Session;
  isCloudModel: boolean;
  /** Claude Code runs this chat, so code mode never applies: a saved mode leaves it as it is. */
  claudeAgent?: boolean;
  onChange: (s: Session | null) => void;
  /** Sandbox needs its setup dialog (image, consent) before a chat can move in. */
  onSandboxSetup: () => void;
};

const toastError = (e: unknown) => useStore.getState().pushToast('error', String(e));

/**
 * Everything the panel writes, kept out of the component so each write can be
 * tested on its own. Per-chat settings (effort, MCP servers and connectors
 * included) go through setSessionOptions; saved modes are app settings.
 */
export function modePanelActions({ session, isCloudModel, claudeAgent = false, onChange, onSandboxSetup }: Deps) {
  const settings = () => useStore.getState().settings;
  const saveSettings = async (patch: Parameters<typeof window.nekko.updateSettings>[0]) => {
    const saved = await window.nekko.updateSettings(patch);
    useStore.setState({ settings: saved });
  };
  const patchChat = async (patch: Parameters<typeof window.nekko.setSessionOptions>[1]) => {
    const next = await window.nekko.setSessionOptions(session.id, patch);
    onChange(next);
    return next;
  };
  /** This chat's settings as a saved mode. A Claude Agent chat says nothing of code mode (`kept` is what the mode had). */
  const modeOptions = (kept?: ToolApproach) => {
    const { toolApproach, ...rest } = sessionModeOptions(session, settings());
    return claudeAgent ? { ...rest, ...(kept ? { toolApproach: kept } : {}) } : { ...rest, toolApproach };
  };
  return {
    /** Local machine (with or without a worktree) or Sandbox. Also the default for new chats, as before. */
    async setExecution(executionMode: ExecutionMode) {
      if (executionMode === 'sandbox') { onSandboxSetup(); return; }
      try {
        await patchChat({ executionMode, gitIsolation: executionMode === 'worktree' });
        await saveSettings({ defaultExecutionMode: executionMode, gitManagement: { ...settings()?.gitManagement, mode: executionMode === 'worktree' ? 'worktree' : 'shared' } });
      } catch (e) { toastError(e); }
    },
    /** Approvals for this chat; saved as the default only once the chat took it. */
    async setApprovals(mode: ChatMode) {
      if (!await allowModeChange(session.mode ?? settings()?.defaultChatMode, mode)) return;
      try {
        const next = await patchChat({ mode });
        if (next) await saveSettings({ defaultChatMode: mode });
      } catch (e) { toastError(e); }
    },
    async toggle(key: 'incognito' | 'offline') {
      if (key === 'offline' && isCloudModel && !session.offline) return;
      try { await patchChat({ [key]: !session[key] }); } catch (e) { toastError(e); }
    },
    /** This chat's effort; `null` goes back to the app-wide one. */
    async setEffort(effort: EffortLevel | null) {
      try {
        const next = await patchChat({ effort: effort as EffortLevel });
        if (next && effort) await saveSettings({ effort });
      } catch (e) { toastError(e); }
    },
    /** How much of the panel shows; remembered for this person, on every chat. */
    async setPanelView(configPanelView: PanelView) {
      try { await saveSettings({ configPanelView }); } catch (e) { toastError(e); }
    },
    /** Which memory notes this chat takes. */
    async setMemory(memory: ChatMemory) {
      try { await patchChat({ memory }); } catch (e) { toastError(e); }
    },
    /**
     * Whether this chat's agent may search and read the person's other chats.
     * Only the chat's own choice: incognito switches the reading off without
     * writing here, so the choice comes back when incognito does.
     */
    async setReadOtherChats(on: boolean) {
      try { await patchChat({ readOtherChats: on }); } catch (e) { toastError(e); }
    },
    /** How much project guidance this chat takes (set by saved modes; the panel no longer shows it). */
    async setGuidance(guidance: GuidanceLevel) {
      try { await patchChat({ guidance }); } catch (e) { toastError(e); }
    },
    /** A tool list, or code mode, for this chat's turns. */
    async setToolApproach(toolApproach: ToolApproach) {
      try { await patchChat({ toolApproach }); } catch (e) { toastError(e); }
    },
    /** Coordinate work across agents independently of how tools are offered. */
    async setOrchestrationMode(orchestrationMode: OrchestrationStrategy) {
      try { await patchChat({ orchestrationMode }); } catch (e) { toastError(e); }
    },
    /** Add or remove one saved skill this chat always runs; the order picked is the order they run in. */
    async setApproachSkill(name: string, on: boolean) {
      try { await pickInList(session.id, 'approachSkills', session.approachSkills, name, on, patchChat); } catch (e) { toastError(e); }
    },
    /** Add or remove one saved prompt this chat's system prompt carries. */
    async setSavedPrompt(id: string, on: boolean) {
      try { await pickInList(session.id, 'savedPromptIds', session.savedPromptIds, id, on, patchChat); } catch (e) { toastError(e); }
    },
    /** Offer or withhold one MCP server's tools in this chat. It keeps running for other chats. */
    async setMcpServer(id: string, on: boolean) {
      const off = new Set(session.disabledMcpServers ?? []);
      if (on) off.delete(id); else off.add(id);
      try { await patchChat({ disabledMcpServers: [...off].sort() }); } catch (e) { toastError(e); }
    },
    /** Read or skip one connector's context in this chat. */
    async setConnector(kind: string, on: boolean) {
      const off = new Set(session.disabledConnectors ?? []);
      if (on) off.delete(kind); else off.add(kind);
      try { await patchChat({ disabledConnectors: [...off].sort() }); } catch (e) { toastError(e); }
    },
    /**
     * Pin where this chat's models run, or (`null`) stop pinning. Local needs a
     * local model and Cloud only a cloud one; the chat is not switched for them.
     */
    async setModelScope(scope: ModelScope | null) {
      const info = (m: string) => useStore.getState().pushToast('info', m);
      if (scope === 'local' && isCloudModel) { info(SKIP_NOTE.offline); return; }
      if (scope === 'cloud' && !isCloudModel) { info(tx(SKIP_NOTE.cloudOnly)); return; }
      const now = chatModelScope(session);
      const patch: Partial<Session> = scope === 'cloud' ? { cloudOnly: true, offline: false }
        : scope === 'local' ? { offline: true, cloudOnly: false }
        : scope === 'fusion' ? { offline: false, cloudOnly: false, autoModel: true, autoProviderSwitch: true }
        : now === 'local' ? { offline: false } : now === 'cloud' ? { cloudOnly: false } : now === 'fusion' ? { autoProviderSwitch: false } : {};
      try {
        const next = await patchChat(patch);
        if (patch.autoModel) announceBrain(next);
      } catch (e) { toastError(e); }
    },
    /** Put this chat in a saved mode: one per-chat write, then the sandbox dialog if it needs one. */
    async applyMode(mode: SavedMode) {
      const patch = sessionPatchForMode(mode.options, { cloudModel: isCloudModel });
      // A mode is not tied to a model: one that pairs code mode with Claude Code applies without it.
      if (claudeAgent) delete patch.toolApproach;
      const skipped = modePatchSkips(mode.options, { cloudModel: isCloudModel });
      const intoSandbox = mode.options.executionMode === 'sandbox' && getExecutionMode(session) !== 'sandbox';
      if (intoSandbox) { delete patch.executionMode; delete patch.gitIsolation; delete patch.mode; }
      if (patch.mode && !await allowModeChange(session.mode ?? settings()?.defaultChatMode, patch.mode)) return;
      try {
        // A mode that carries skills waits for the picks in flight and is remembered by them.
        // The chat remembers the mode it was put in, in the same write, so it is named by it from now on.
        const apply = async (options: Partial<Session>) => {
          const next = await window.nekko.setSessionOptions(session.id, { ...options, savedModeId: mode.id });
          onChange(next);
          return next;
        };
        const next = 'approachSkills' in patch || 'savedPromptIds' in patch ? await writeAfterPicks(session.id, patch, apply) : await apply(patch);
        if (patch.autoModel) announceBrain(next ?? null);
        if (skipped) useStore.getState().pushToast('info', tx(SKIP_NOTE[skipped]));
        if (intoSandbox) onSandboxSetup();
      } catch (e) { toastError(e); }
    },
    async saveMode(name: string, makeDefault: boolean) {
      const modes = savedModes(settings());
      const mode: SavedMode = { id: newSavedModeId(name, modes), name: name.trim() || tx('New configuration'), icon: 'sparkle', options: modeOptions() };
      try {
        // One list: a new mode goes to the top, so the person's own modes lead and the starters drift down.
        await saveSettings({ savedModes: [mode, ...modes], ...(makeDefault ? { defaultSavedModeId: mode.id } : {}) });
        // The chat it was saved from is now in it.
        await patchChat({ savedModeId: mode.id });
      } catch (e) { toastError(e); }
      return mode;
    },
    async updateMode(id: string) {
      const modes = savedModes(settings()).map((m) => (m.id === id ? { ...m, options: modeOptions(m.options.toolApproach) } : m));
      try { await saveSettings({ savedModes: modes }); } catch (e) { toastError(e); }
    },
    async deleteMode(id: string) {
      const s = settings();
      try { await saveSettings({ savedModes: savedModes(s).filter((m) => m.id !== id), ...(s?.defaultSavedModeId === id ? { defaultSavedModeId: undefined } : {}) }); } catch (e) { toastError(e); }
    },
    /** Star a mode as the start for new chats; starring the default again clears it. */
    async toggleDefault(id: string) {
      const s = settings();
      // The starters are written down once, so a later starter set can't strand the star. Rewriting a list
      // that is already saved could drop a mode that synced in meanwhile.
      try { await saveSettings({ ...(s?.savedModes ? {} : { savedModes: savedModes(s) }), defaultSavedModeId: s?.defaultSavedModeId === id ? undefined : id }); } catch (e) { toastError(e); }
    },
  };
}

/**
 * The saved mode a chat is in (`active`), or the one it was put in and has
 * since moved away from (`edited`, for Update and Revert).
 *
 * A chat is named by the mode it was put in (`Session.savedModeId`), never by
 * whichever saved mode its settings happen to match: changing one setting in
 * "Phil's" reads as Phil's, changed, not as some other mode that fits.
 * Only a chat with no recorded mode (from before it was recorded, or whose
 * mode was deleted) falls back to matching.
 */
export function chatModeState(session: Session, settings: Parameters<typeof savedModes>[0] & Parameters<typeof sessionModeOptions>[1], opts: { claudeAgent?: boolean } = {}) {
  const modes = savedModes(settings);
  // Code mode never applies on Claude Code, so it cannot tell two modes apart there.
  const current = opts.claudeAgent ? { ...sessionModeOptions(session, settings), toolApproach: undefined } : sessionModeOptions(session, settings);
  const own = session.savedModeId ? modes.find((m) => m.id === session.savedModeId) : undefined;
  if (!own) return { modes, current, active: matchSavedMode(modes, current), edited: undefined };
  const active = matchSavedMode([own], current);
  return { modes, current, active, edited: active ? undefined : own };
}

/** The Simple view is a standard popover; Advanced is up to 980. */
export const SIMPLE_PANEL_WIDTH = 400;

/** `detailed` is the view named Advanced (called Detailed until 2026-12-23; saved settings keep the old value).
 * It is the default: it is what every screen already showed, so nobody's panel shrinks on update. */
export type PanelView = 'simple' | 'detailed';

type Fly = 'tools' | 'mcp' | 'connectors' | 'skills' | 'prompts';

/**
 * The composer's Mode panel: saved modes down a rail on the left, then every
 * per-chat setting in three columns (Environment, Privacy,
 * Approach). Tools, MCP servers, Connectors and Skills open a list out the side.
 */
export function ModePanel({
  session, isCloudModel, modelId, providerId, onChange, onSandboxSetup, style, panelRef, openFolders,
}: Deps & { openFolders?: boolean | 'repos'; modelId?: string | null; /** The provider that will run the chat; `session.providerId` is empty until one is picked. */ providerId?: string | null; style?: React.CSSProperties; panelRef?: React.Ref<HTMLDivElement> }) {
  useTexts();
  const settings = useStore((s) => s.settings);
  const tools = useChatTools();
  const [fly, setFly] = useState<Fly | null>(null);
  const installedSkills = useStore((s) => s.installedSkillDefs);
  const savedPrompts = settings?.prompts;
  const [saving, setSaving] = useState<{ name: string; makeDefault: boolean } | null>(null);
  const [flyStyle, setFlyStyle] = useState<React.CSSProperties>({});
  const anchors = useRef<Partial<Record<Fly, HTMLButtonElement | null>>>({});
  const panel = useRef<HTMLDivElement | null>(null);
  const flyRef = useRef<HTMLDivElement | null>(null);
  const engine = useChatEngine(providerId ?? session.providerId);
  const claudeAgent = isExternalEngine(engine);
  const actions = modePanelActions({ session, isCloudModel, claudeAgent, onChange, onSandboxSetup });
  const { modes, current, active, edited } = chatModeState(session, settings, { claudeAgent });
  const defaultId = defaultSavedMode(settings)?.id;
  const execution = getExecutionMode(session);
  const sandbox = execution === 'sandbox';
  const runOnComputers = useStore((s) => s.computers);
  const runOnHere = computerIdOf(session.id);
  const runOnComputer = runOnComputers.find((c) => c.id === runOnHere) ?? null;
  const movable = useRunOnShown() && canMoveChat(session);
  const strategy = chatStrategy(session.orchestrationMode, settings?.orchestration?.strategy);
  const delegationLock = claudeAgent ? (engine === 'claude-agent' ? tx('Claude Code manages its own subagents.') : tx('The agent app manages its own subagents.'))
    : settings?.orchestration?.strategy === 'solo' ? tx('No subagents is set in Settings → Agents.')
    : sandbox || session.incognito || session.offline || session.disabledTools?.includes('spawn_agent') ? tx('Subagents are unavailable with these chat settings.') : null;
  const orchestrationRow = useRef<HTMLDivElement>(null);
  // The folders can change once the reply finishes, as in the composer.
  const busy = !!useLiveRun(session.id);
  // Unset is on. Incognito and Sandbox switch it off here without touching the chat's own choice.
  const readOthers = session.readOtherChats !== false;
  const readOthersLock = sandbox ? 'Off in Sandbox, which reads nothing outside its container.'
    : session.incognito ? 'Off while incognito. Your choice comes back when incognito is off.' : null;
  const narrow = typeof window !== 'undefined' && window.innerWidth < 720;
  const view: PanelView = settings?.configPanelView === 'simple' ? 'simple' : 'detailed';
  const simple = view === 'simple';
  // The status bar opens the panel on its folder list; changing the view must not open that list again.
  const [viewChosen, setViewChosen] = useState(false);

  // A flyout sits out the panel's side when there is room, else beside its row.
  // It is placed from its measured height, so it is re-placed whenever it resizes
  // (its width lands, the tool list loads, a filter narrows it).
  useLayoutEffect(() => {
    if (!fly || narrow) return;
    const place = () => {
      const a = anchors.current[fly]?.getBoundingClientRect(), p = panel.current?.getBoundingClientRect();
      if (!a || !p) return;
      const w = fly === 'tools' ? 380 : 320, vw = window.innerWidth, vh = window.innerHeight;
      const left = p.right + 8 + w <= vw - 8 ? p.right + 8 : a.right + 6 + w <= vw - 8 ? a.right + 6 : Math.max(8, a.left - w - 6);
      const maxHeight = vh - 16;
      // Sit level with the row; only a tall flyout (the tool list) is pushed up to fit.
      if (flyRef.current) flyRef.current.style.width = `${w}px`; // measure at the final width
      const h = Math.min(flyRef.current?.offsetHeight ?? 0, maxHeight);
      const top = Math.max(8, Math.min(a.top - 10, vh - h - 8));
      setFlyStyle((o) => (o.left === left && o.width === w && o.maxHeight === maxHeight && o.top === top ? o : { left, width: w, maxHeight, top }));
    };
    place();
    window.addEventListener('resize', place);
    const ro = typeof ResizeObserver !== 'undefined' && flyRef.current ? new ResizeObserver(place) : null;
    if (ro && flyRef.current) ro.observe(flyRef.current);
    return () => { window.removeEventListener('resize', place); ro?.disconnect(); };
  }, [fly, narrow]);

  const toggleFly = (f: Fly) => setFly((o) => (o === f ? null : f));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (fly) { e.stopPropagation(); setFly(null); anchors.current[fly]?.focus({ preventScroll: true }); }
    else if (saving) { e.stopPropagation(); setSaving(null); }
  };

  /** The title line of a per-chat setting: name on the left, info icon that reveals the row's old explanation copy. */
  const title = (label: string, tip: string, extra?: ReactNode) => (
    <span className="mode-t">
      {label}
      <HoverTip label={tip} multiline side="top">
        <button type="button" className="mode-info" aria-label={tx('What {label} does', { label: lowerLabel(label) })} tabIndex={0}><InfoIcon /></button>
      </HoverTip>
      {extra}
    </span>
  );

  const { enabled: toolsOn, usable: toolsUsable } = toolCounts(session, tools);
  const mcpServers = settings?.mcpServers ?? [];
  const mcpOff = new Set(session.disabledMcpServers ?? []);
  // Connectors a plugin brings are on while the plugin is; a chat can still switch them off.
  const pluginConnectors = usePluginConnectors();
  const mcpOn = mcpServers.filter((s) => s.enabled && !mcpOff.has(s.id)).length
    + pluginConnectors.filter((c) => !mcpOff.has(c.serverId)).length;
  const mcpCount = mcpServers.length + pluginConnectors.length;
  const connected = (settings?.connectors ?? []).filter((c) => c.connected);
  const connectorsOff = new Set(session.disabledConnectors ?? []);
  const connectorsOn = connected.filter((c) => !connectorsOff.has(c.kind)).length;
  // The skills picker reads what is installed now, not what was loaded at startup.
  useEffect(() => { if (fly === 'skills') void useStore.getState().refreshSkills?.(); }, [fly]);
  // Built-in skills (plan, review, ...) are not in the installed list: the composer's own list adds them.
  const skillItems = matchSkills('', installedSkills ?? []).filter((k) => k.kind !== 'goal').map((k) => ({ id: k.name, name: k.name, description: k.description }));
  const promptItems = (savedPrompts ?? []).map((p) => ({ id: p.id, name: p.name, description: p.body.replace(/\s+/g, ' ').trim() }));
  const chosenSkills = session.approachSkills ?? [];
  const chosenPrompts = session.savedPromptIds ?? [];
  // The skills offered before anything is searched: the most used, by the chats' own history.
  const [usage, setUsage] = useState<Map<string, number>>(new Map());
  const sessionList = useStore((s) => s.sessions);
  useEffect(() => {
    if (fly !== 'skills') return;
    let live = true;
    void loadSkillUsage(sessionList ?? []).then((u) => { if (live) setUsage(u); });
    return () => { live = false; };
  }, [fly, sessionList]);
  const skillQuick = quickPicks(skillItems.map((k) => k.id), usage, new Set(chosenSkills));
  const jump = (tab: 'library' | 'prompts') => { setFly(null); useStore.getState().openSkillsPage(tab); };
  const goTo = (view: 'settings' | 'connectors') => { setFly(null); useStore.getState().setView(view); };
  /** One per-chat switch row in a flyout. */
  const flyItem = (key: string, title: string, sub: string, on: boolean, set: (on: boolean) => void, disabled = false, data: Record<string, string> = {}) => (
    <div key={key} className={`mode-row ${disabled ? 'is-disabled' : ''}`} {...data}>
      <span className="min-w-0 flex-1"><span className="mode-t">{title}</span><span className="mode-s">{sub}</span></span>
      {sw(on && !disabled, () => set(!on), tx('{name} in this chat', { name: title }), disabled)}
    </div>
  );

  // Code mode wraps Nekko's own tools. A Claude Agent chat runs Claude Code's
  // tools instead, so the engine never applies it there (nekkod turns.rs).
  const approachLock = toolApproachLock(sandbox, engine);
  const selectedModelId = modelId === undefined && !session.autoModel && (!providerId || providerId === session.providerId)
    ? session.modelId : modelId;
  const approach: ToolApproach = approachLock ? 'list' : effectiveToolApproach(session, engine, selectedModelId);
  const flyBody = (f: Fly) => f === 'tools'
    ? <>
        <p className="mode-group">{approach === 'code' ? tx('Tools code can call') : tx('Tools')}</p>
        <ToolsList session={session} onChange={onChange} tools={tools} />
      </>
    : f === 'mcp'
      ? <>
          {sandbox ? <p className="mode-note">{tx('MCP is unavailable in Sandbox.')}</p>
            : session.offline ? <p className="mode-note">{tx('Internet is blocked for this chat, so MCP servers are off.')}</p>
            : <p className="mode-note">{tx("Which servers' tools this chat sees. A server switched off here keeps running for other chats.")}</p>}
          {mcpCount === 0 && <p className="mode-note">{tx('No MCP servers yet.')}</p>}
          {mcpServers.map((m) => flyItem(m.id, m.name, !m.enabled ? tx('Off in Settings for every chat') : m.url != null ? 'http' : 'stdio', !mcpOff.has(m.id),
            (on) => void actions.setMcpServer(m.id, on), sandbox || !!session.offline || !m.enabled, { 'data-chat-mcp': m.id }))}
          {pluginConnectors.map((c) => flyItem(c.serverId, c.name, tx('From {name}', { name: c.pluginName }), !mcpOff.has(c.serverId),
            (on) => void actions.setMcpServer(c.serverId, on), sandbox || !!session.offline, { 'data-chat-mcp': c.serverId }))}
          <button className="mode-link" onClick={() => goTo('settings')}>{tx('Add or turn off servers for every chat in Settings')}</button>
        </>
      : f === 'connectors'
        ? <>
          {sandbox ? <p className="mode-note">{tx('Connectors are off in Sandbox.')}</p>
            : session.offline ? <p className="mode-note">{tx('Internet is blocked for this chat, so connectors are off.')}</p>
            : <p className="mode-note">{tx("Connected services add a few recent items to this chat's context. Switch off the ones this chat should not read.")}</p>}
          {connected.length === 0 && <p className="mode-note">{tx('No connectors connected yet.')}</p>}
          {connected.map((c) => flyItem(c.kind, CONNECTOR_CATALOG.find((m) => m.kind === c.kind)?.label ?? c.kind, tx('Connected'), !connectorsOff.has(c.kind),
            (on) => void actions.setConnector(c.kind, on), sandbox || !!session.offline, { 'data-chat-connector': c.kind }))}
          <button className="mode-link" onClick={() => goTo('connectors')}>{tx('Connect or disconnect services')}</button>
        </>
      : f === 'prompts'
        ? <>
 <SearchablePicker
              note={`${tx("Saved prompts add their text to this chat's system prompt, in the order you add them.")} Sandbox chats skip them.`}
              label={tx('Saved prompts')} noun="prompt" items={promptItems} selectedIds={chosenPrompts}
              onAdd={(id) => void actions.setSavedPrompt(id, true)} onRemove={(id) => void actions.setSavedPrompt(id, false)}
              onManage={() => jump('prompts')} manageLabel={tx('Open saved prompts')} emptyText={tx('No saved prompts yet. Save one from the composer, or open saved prompts.')}
            />
          </>
      : <div>
          <SearchablePicker
            label={tx('Skills')} noun="skill" prefix="/" items={skillItems} selectedIds={chosenSkills} quickIds={skillQuick}
            note={tx("Saved skills go into this chat's system prompt, so every message has them. Skills you attach to a prompt still go with that message only.")}
            onAdd={(name) => void actions.setApproachSkill(name, true)} onRemove={(name) => void actions.setApproachSkill(name, false)}
            onManage={() => jump('library')} manageLabel={tx('Open Skills')} emptyText={tx('No saved skills yet. Install or save one on the Skills page.')}
          />
        </div>;

  const FLY_TITLE: Record<Fly, [string, ReactNode]> = { tools: [tx('Tools'), <WrenchIcon />], mcp: [tx('MCP servers'), <ServerIcon />], connectors: [tx('Connectors'), <PlugIcon />], skills: [tx('Skills'), <SparkleIcon />], prompts: [tx('Saved prompt'), <DocTextIcon />] };
  const flyRow = (f: Fly, icon: ReactNode, label: string, meta: string, tip?: string) => (<>
    <button ref={(el) => { anchors.current[f] = el; }} className={`mode-row mode-row-btn ${fly === f ? 'is-open' : ''}`} aria-expanded={fly === f} aria-haspopup="dialog" data-mode-fly={f} onClick={() => toggleFly(f)}>
      <span className="mode-ic">{icon}</span>
      <span className="mode-t min-w-0 flex-1">
        {label}
        {tip && <HoverTip label={tip} multiline side="top"><span role="button" tabIndex={0} className="mode-info" aria-label={tx('What {label} does', { label: lowerLabel(label) })} onClick={(e) => e.stopPropagation()}><InfoIcon /></span></HoverTip>}
      </span>
      <span className="mode-meta">{meta}</span>
      <ChevronIcon className={`mode-chev ${narrow && fly === f ? 'rotate-90' : ''}`} />
    </button>
    {narrow && fly === f && <div className="mode-inline-fly">{flyBody(f)}</div>}
  </>);
  const sw = (on: boolean, onClick: () => void, label: string, disabled = false) => (
    <button role="switch" aria-checked={on} aria-label={label} className="quiet-switch mt-px" disabled={disabled} onClick={onClick} />
  );
  const tiles = <T extends string>(label: string, value: T, options: Array<[T, string, ReactNode, Record<string, string>?]>, pick: (v: T) => void) => (
    <div className={`mode-tiles${label === 'Approvals' || label === 'Orchestration mode' ? ' mode-approval-tiles' : ''}`} role="radiogroup" aria-label={tx(label)}>
      {options.map(([v, l, icon, data]) => (
        <button key={v} role="radio" aria-checked={value === v} onClick={() => pick(v)} {...data}>{icon}<span>{l}</span></button>
      ))}
    </div>
  );
  const approvals: ChatMode = current.mode;
  const railItem = (m: SavedMode) => {
    const Glyph = SAVED_MODE_GLYPH[m.icon] ?? SparkleIcon;
    const isDefault = m.id === defaultId;
    return (
      <div key={m.id} className="mode-rail-item" aria-checked={active?.id === m.id} role="radio" tabIndex={0} data-saved-mode={m.id}
        title={`${m.name}: ${savedModeSummary(m.options) || 'local'}`}
        onClick={() => void actions.applyMode(m)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); void actions.applyMode(m); } }}>
        <span className="mode-glyph"><Glyph /></span>
        <span className="min-w-0 flex-1"><span className="mode-rail-n">{m.name}</span></span>
        <button type="button" className="mode-remove" aria-label={tx('Delete {name}', { name: m.name })} title={tx('Delete configuration')}
          onClick={(e) => { e.stopPropagation(); void actions.deleteMode(m.id); }}><CloseIcon /></button>
        <button className={`mode-star ${isDefault ? 'is-on' : ''}`} aria-label={isDefault ? tx('{name} is the default for new chats', { name: m.name }) : tx('Use {name} for new chats', { name: m.name })} title={isDefault ? tx('Default for new chats (click to clear)') : tx('Use for new chats')}
          onClick={(e) => { e.stopPropagation(); void actions.toggleDefault(m.id); }}><StarIcon filled={isDefault} /></button>
      </div>
    );
  };

  const runOnRows = (<>
      <div className="mode-row is-stacked">
        <span className="mode-ic">{sandbox ? <CubeIcon /> : <LaptopIcon />}</span>
        <span className="min-w-0 flex-1">{title(tx('Run on'), sandbox ? 'A local container. Only scoped files and bash; host previews, hooks and MCP are off.' : runOnComputer ? tx('{name}, with its folders, tools and models.', { name: runOnComputer.name }) : 'Your machine, with your shell, apps and credentials.')}</span>
        {tiles<string>(msg('Run on'), sandbox ? 'sandbox' : runOnHere ?? 'local', [['local', thisComputerName(), <LaptopIcon />, { 'data-execution': 'local' }],
          // A chat that has not started can move to a connected computer (a new chat there takes its place).
          // Only computers that can take a chat now; the full Run on menu says why the others can't.
          ...(movable ? runOnComputers.filter((c) => !computerBlock(c)).map((c): [string, string, ReactNode, Record<string, string>] => [c.id, c.name, <ComputerGlyph icon={c.icon ?? 'desktop'} className="h-4 w-4" />, { 'data-run-on-choice': c.id }]) : []),
          ...(runOnHere ? [] : [['sandbox', tx('Sandbox'), <CubeIcon />, { 'data-execution': 'sandbox' }] as [string, string, ReactNode, Record<string, string>]])],
          (v) => {
            if (v === (runOnHere ?? 'local')) return;
            if (v !== 'local' && v !== 'sandbox') { void moveBlankChat(session.id, v); return; }
            if (runOnHere) { if (v === 'local') void moveBlankChat(session.id, null); return; }
            void (v === 'sandbox' ? (sandbox ? onSandboxSetup() : actions.setExecution('sandbox')) : sandbox && actions.setExecution(session.gitIsolation === false ? 'unified' : 'worktree'));
          })}
      </div>
      {movable && <div className="px-3 pb-2"><RunOnPicker session={session} disabled={busy} /></div>}
  </>);
  // Always the panel's top left corner and always the same element, so it slides and keeps the keyboard focus across views.
  const pickView = (v: PanelView) => { if (view === v) return; setViewChosen(true); setFly(null); void actions.setPanelView(v); };
  const viewSwitch = (
    <div className="mode-view" role="radiogroup" aria-label={tx('How much to show')} data-mode-view={view}>
      {(['simple', 'detailed'] as const).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={view === v} data-mode-view-choice={v} onClick={() => pickView(v)}><span>{v === 'simple' ? tx('Simple') : tx('Advanced')}</span></button>
      ))}
    </div>
  );
  const foldersTip = runOnHere ? 'The folders this chat works in, on that computer. The first is its main folder.' : 'The folders and repositories this chat works in. The first is its main folder.';
  const folderPicker = <FolderPicker initiallyOpen={!viewChosen && openFolders} sessionId={session.id} session={session} disabled={busy} onChange={onChange} selectedSummary inModePanel />;
  const approvalsRow = (
      <div className="mode-row is-stacked">
        <span className="mode-ic" data-icon-hover><ShieldQuestionIcon /></span>
        <span className="min-w-0 flex-1">{title(tx('Approvals'), sandbox ? 'Sandbox always asks.' : `${APPROVAL_DESC[approvals]} ${CHAT_MODE_LABEL.guardrails} is recommended for general use.`)}</span>
        {tiles<ChatMode>(msg('Approvals'), approvals, (['ask', 'guardrails', 'yolo'] as const).map((m) => { const Icon = CHAT_MODE_ICON[m]; return [m, tx(CHAT_MODE_LABEL[m]), <Icon />, { 'data-chat-mode': m }]; }),
          (v) => void (!sandbox && actions.setApprovals(v)))}
      </div>
  );

  // Simple: the four choices most people make, in one column. The saved configurations stay in Advanced.
  const hidden = [
    ...savedModeSummaryParts(current).filter((o) => !['approvals', 'incognito', 'effort', 'models'].includes(o.key) && !(o.key === 'where' && o.value !== 'worktree')).map((o) => (o.key === 'where' ? tx('worktrees') : o.label)),
    ...(session.readOtherChats === false ? ['other chats off'] : []),
    ...(session.disabledTools?.length ? [session.disabledTools.length === 1 ? tx('1 tool off') : tx('{n} tools off', { n: session.disabledTools.length })] : []),
    ...(chosenSkills.length ? [chosenSkills.length === 1 ? tx('1 skill') : tx('{n} skills', { n: chosenSkills.length })] : []),
    ...(chosenPrompts.length && !sandbox ? [chosenPrompts.length === 1 ? tx('1 saved prompt') : tx('{n} saved prompts', { n: chosenPrompts.length })] : []),
  ];
  const setRef = (el: HTMLDivElement | null) => { panel.current = el; if (typeof panelRef === 'function') panelRef(el); else if (panelRef) (panelRef as React.MutableRefObject<HTMLDivElement | null>).current = el; };
  const simpleBody = (
    <div className="mode-scroll">
      <div className="mode-row">
        <span className="mode-ic"><IncognitoIcon /></span>
        <span className="min-w-0 flex-1"><span className="mode-t">{tx('Incognito')}</span><span className="mode-s">{aboutIncognito('Not saved to your history.', isCloudModel)}</span></span>
        {sw(!!session.incognito, () => void actions.toggle('incognito'), tx('Incognito'))}
      </div>
      <div className="mode-row is-stacked" data-mode-folders>
        <span className="mode-ic"><FolderIcon /></span>
        <span className="min-w-0 flex-1">{title(tx('Folders'), foldersTip)}</span>
        {folderPicker}
      </div>
      <p className="mode-simple-label" id="mode-simple-approvals">{tx('Approvals')}</p>
      <div role="radiogroup" aria-labelledby="mode-simple-approvals">
        {(['ask', 'guardrails', 'yolo'] as const).map((m) => {
          const Icon = CHAT_MODE_ICON[m];
          const on = sandbox ? m === 'ask' : approvals === m;
          return (
            <button key={m} type="button" role="radio" aria-checked={on} disabled={sandbox && !on} className="mode-row mode-choice" data-chat-mode={m} onClick={() => { if (!sandbox && !on) void actions.setApprovals(m); }}>
              <span className="mode-ic"><Icon /></span>
              <span className="min-w-0 flex-1"><span className="mode-t">{tx(CHAT_MODE_LABEL[m])}</span><span className="mode-s">{sandbox && on ? tx('A sandbox always asks') : APPROVAL_LINE[m]}</span></span>
              {on && <CheckIcon />}
            </button>
          );
        })}
      </div>
      <div className="mode-simple-run">{runOnRows}</div>
      {hidden.length > 0 && (
        <button type="button" className="mode-simple-also" data-mode-also onClick={() => pickView('detailed')}>
          {tx('Also set: {list}.', { list: hidden.join(', ') })} <b>{tx('Show in Advanced')}</b>
        </button>
      )}
    </div>
  );

  return (<>
    <div ref={setRef}
      style={simple ? { ...style, width: typeof style?.width === 'number' ? Math.min(SIMPLE_PANEL_WIDTH, style.width) : SIMPLE_PANEL_WIDTH } : style}
      className={`mode-panel card fixed z-[100] shadow-(--shadow-float)${simple ? ' is-simple' : ''}`} role="dialog" aria-label={tx('Configurations')} data-mode-panel onKeyDown={onKeyDown}>
      {viewSwitch}
      {simple ? simpleBody : (<>
      <div className="mode-rail">
        {/* The list scrolls on its own so New mode stays in reach however many modes there are. */}
        <div className="mode-rail-list" role="radiogroup" aria-label={tx('Saved modes')} data-mode-rail-list>
          {/* One list, in the order the person keeps: the starters are ordinary modes once a list exists, never a Built-in group. */}
          <p className="mode-sec">{tx('Configurations')}</p>{modes.map(railItem)}
        </div>
        <button className="mode-rail-item" onClick={() => setSaving({ name: '', makeDefault: false })}><span className="mode-glyph"><PlusIcon /></span><span className="mode-rail-n">{tx('New configuration')}</span></button>
      </div>

      <div className="mode-main">
        <div className="mode-head">
          <h2>{active?.name ?? tx('Custom')}{active && active.id === defaultId && <span className="mode-badge is-accent">{tx('Default')}</span>}</h2>
          {saving ? (
            <form className="mode-save" onSubmit={(e) => { e.preventDefault(); void actions.saveMode(saving.name, saving.makeDefault); setSaving(null); }}>
              <input className="input" autoFocus placeholder={tx('Name this configuration')} maxLength={32} value={saving.name} aria-label={tx('Configuration name')} onChange={(e) => setSaving({ ...saving, name: e.target.value })} />
              <label><input type="checkbox" checked={saving.makeDefault} onChange={(e) => setSaving({ ...saving, makeDefault: e.target.checked })} /> {tx('Use for new chats')}</label>
              <button type="submit" className="mode-btn is-primary">{tx('Save')}</button>
              <button type="button" className="mode-btn" onClick={() => setSaving(null)}>{tx('Cancel')}</button>
            </form>
          ) : (<>
            <div className="mode-save">
              {!active && <span className="mode-dirty">{edited ? tx('Changed from {name}', { name: edited.name }) : tx('Not saved')}</span>}
              {!active && edited && <button className="mode-btn" onClick={() => void actions.applyMode(edited)}>{tx('Revert')}</button>}
              {/* The chat’s own changes are the point: updating the saved mode is the primary action, and it sits last, on the right, with the save-new button to its left. */}
              <button className="mode-btn" onClick={() => setSaving({ name: '', makeDefault: false })}><PlusIcon className="h-3 w-3" /> {active ? tx('Save as new') : tx('Save configuration')}</button>
              {!active && edited && <button className="mode-btn is-primary" onClick={() => void actions.updateMode(edited.id)}>{tx('Update “{name}”', { name: edited.name })}</button>}
            </div>
          </>)}
        </div>

        <div className="mode-scroll"><div className="mode-grid">
          <section className="mode-col" aria-label={tx('Environment')}>
            <p className="mode-sec"><CubeIcon /> {tx('Environment')}</p>
            {runOnRows}
            <div className={`mode-row ${sandbox ? 'is-disabled' : ''}`}>
              <span className="mode-ic"><WorktreeIcon /></span>
              <span className="min-w-0 flex-1">{title(tx('Use worktrees'), sandbox ? 'Not needed in Sandbox, which already works on a copy.' : tx('Edits land in a separate Git checkout, so your branch stays clean.'),
                sandbox ? null : <a className="mode-info-link" href={WORKTREE_DOCS} aria-label={tx("What's a worktree?")} onClick={(e) => { e.preventDefault(); void window.nekko.openPath(WORKTREE_DOCS); }}><ExternalIcon className="inline h-2.5 w-2.5" /></a>)}</span>
              {sw(execution === 'worktree', () => void actions.setExecution(execution === 'worktree' ? 'unified' : 'worktree'), tx('Use worktrees'), sandbox)}
            </div>
            {sandbox && <button className="mode-link" onClick={onSandboxSetup}>{tx('Sandbox setup')}</button>}
            {/* On another computer the picker lists and adds that computer's folders. */}
            <div className="mode-row is-stacked" data-mode-folders>
              <span className="mode-ic"><FolderIcon /></span>
              <span className="min-w-0 flex-1">{title(tx('Folders'), foldersTip)}</span>
              {folderPicker}
            </div>
            <div className={`mode-row is-stacked ${sandbox || session.incognito ? 'is-disabled' : ''}`}>
              <span className="mode-ic" data-icon-hover><BrainCircuitIcon /></span>
              <span className="min-w-0 flex-1">{title(tx('Memory|what agents remember'), sandbox ? 'Off in Sandbox.' : session.incognito ? 'Off while incognito: an incognito chat reads no memory notes.' : tx(MEMORY_DESC[current.memory ?? 'all']))}</span>
              {tiles<ChatMemory>(msg('Memory|what agents remember'), current.memory ?? 'all', [['all', tx('Everything'), <BrainCircuitIcon />, { 'data-memory': 'all' }], ['project', tx('Project'), <FolderIcon />, { 'data-memory': 'project' }], ['off', tx('Off'), <CloseIcon />, { 'data-memory': 'off' }]],
                (v) => void (!sandbox && actions.setMemory(v)))}
            </div>

            <p className="mode-sec is-sub mode-sec-gap">{tx('Run with every chat')}</p>
            {flyRow('skills', <SparkleIcon />, tx('Skills'), chosenSkills.length ? tx('{n} added', { n: chosenSkills.length }) : tx('None'), tx('Pick saved skills this chat always has in its system prompt.'))}
            {flyRow('prompts', <DocTextIcon />, tx('Saved prompt'), sandbox ? tx('Off in Sandbox') : chosenPrompts.length ? tx('{n} added', { n: chosenPrompts.length }) : tx('None'), tx("Add saved prompts to this chat's system prompt, search them, or open the saved prompts to edit."))}
          </section>

          <section className="mode-col" aria-label={tx('Privacy')}>
            <p className="mode-sec"><GfLockIcon /> {tx('Privacy')}</p>
            <div className="mode-row">
              <span className="mode-ic"><IncognitoIcon /></span>
              <span className="min-w-0 flex-1">{title(tx('Incognito'), aboutIncognito('This chat is not saved to your history.', isCloudModel))}</span>
              {sw(!!session.incognito, () => void actions.toggle('incognito'), tx('Incognito'))}
            </div>
            <div className={`mode-row ${readOthersLock ? 'is-disabled' : ''}`} data-read-other-chats>
              <span className="mode-ic"><ChatIcon /></span>
              <span className="min-w-0 flex-1">{title(tx('Read other chats'), readOthersLock ?? 'The agent can search and read your other saved chats on this computer, for what you discussed or decided before.')}</span>
              {sw(readOthers && !readOthersLock, () => void actions.setReadOtherChats(!readOthers), tx('Read other chats'), !!readOthersLock)}
            </div>
            <div className="mode-row">
              <span className="mode-ic">{session.offline ? <GlobeOffIcon /> : <GlobeIcon />}</span>
              <span className="min-w-0 flex-1">{title(tx('Internet access'), session.offline ? 'Blocked: online tools, connectors and MCP are off. Shell commands are not network-sandboxed.' : isCloudModel ? 'On. A cloud model needs the internet; pick a local model to block it.' : 'Web tools, connectors and MCP can reach the internet.')}</span>
              {sw(!session.offline, () => void actions.toggle('offline'), tx('Internet access'), isCloudModel && !session.offline)}
            </div>
            {approvalsRow}
            {flyRow('tools', <WrenchIcon />, tx('Tools'), tx('{on} of {total} on', { on: toolsOn, total: toolsUsable }))}
            {flyRow('mcp', <ServerIcon />, tx('MCP servers'), sandbox ? tx('Off in Sandbox') : session.offline ? tx('Off while offline') : tx('{on} of {total} on', { on: mcpOn, total: mcpCount }))}
            {flyRow('connectors', <PlugIcon />, tx('Connectors'), sandbox ? tx('Off in Sandbox') : session.offline ? tx('Off while offline') : tx('{on} of {total} on', { on: connectorsOn, total: connected.length }))}
          </section>

          <section className="mode-col" aria-label={tx('Approach')}>
            <p className="mode-sec"><CompassIcon /> {tx('Approach')}</p>
            <div className="mode-row is-stacked" ref={orchestrationRow}>
              <span className="mode-ic"><RouteIcon /></span>
              <span className="min-w-0 flex-1">
                <span className="mode-t">{tx('Orchestration mode')}
                  <HoverTip label={orchestrationSummary()} content={<OrchestrationGuide />} side={narrow ? 'top' : 'left'} anchorRef={narrow ? undefined : orchestrationRow}>
                    <button type="button" className="mode-info" aria-label={tx('What orchestration mode does')}><InfoIcon /></button>
                  </HoverTip>
                </span>
                {delegationLock && <span className="mode-s">{delegationLock}</span>}
              </span>
              {!delegationLock && tiles<OrchestrationStrategy>(msg('Orchestration mode'), strategy.id,
                ORCHESTRATION_CHOICES.map(({ id, label }) => [id, tx(label), id === 'solo' ? <CloseIcon /> : id === 'balanced' ? <DialIcon /> : <RouteIcon />, { 'data-orchestration': id }]),
                (id) => void actions.setOrchestrationMode(id))}
            </div>
            <CodeModeRow on={approach === 'code'} locked={approachLock} onToggle={(on) => void actions.setToolApproach(on ? 'code' : 'list')} />
          </section>
        </div></div>
      </div>
      </>)}
    </div>

    {fly && !narrow && createPortal(
      <div ref={flyRef} className="mode-fly card fixed z-[101] shadow-(--shadow-float)" style={flyStyle} role="dialog" aria-label={FLY_TITLE[fly][0]} data-mode-panel onKeyDown={onKeyDown}>
        <p className="mode-fly-h">{FLY_TITLE[fly][1]} {FLY_TITLE[fly][0]}</p>
        <div className="mode-fly-body">{flyBody(fly)}</div>
      </div>,
      document.body,
    )}
  </>);
}

/** Why a chat cannot use code mode: its tools run in a sandbox, or Claude Code or another agent app runs them. */
export type ToolApproachLock = 'sandbox' | 'claude-agent' | 'agent-app' | 'unknown' | null;

/** The one line under a locked Code mode switch saying why it is off. */
const LOCK_LINE: Record<NonNullable<ToolApproachLock>, string> = {
  sandbox: 'Sandbox chats always use the tool list.',
  'claude-agent': msg("Claude Code doesn't allow this. It has its own, internal approach."),
  'agent-app': msg("Agent apps don't allow this. They run their own tools."),
  unknown: msg('Checking which model runs this chat.'),
};

/** Why the chat cannot pick code mode, if it cannot. Claude Code is locked from the moment it is known, and held until the provider list says. */
export function toolApproachLock(sandbox: boolean, engine: ChatEngine): ToolApproachLock {
  return sandbox ? 'sandbox' : engine === 'claude-agent' ? 'claude-agent' : engine === 'agent-app' ? 'agent-app' : engine === 'unknown' ? 'unknown' : null;
}

/**
 * The Approach column's Code mode switch: how the chat's tools reach the
 * model, separate from which tools are on (the Tools row). Off and disabled,
 * with one line saying why, where code mode can never apply.
 */
export function CodeModeRow({ on, locked = null, onToggle }: { on: boolean; locked?: ToolApproachLock; onToggle: (on: boolean) => void }) {
  return (
    <div className={`mode-row ${locked ? 'is-disabled' : ''}`} data-code-mode-row>
      <span className="mode-ic"><CodeIcon /></span>
      <span className="min-w-0 flex-1">
        <span className="mode-t">
          {tx('Code mode')}
          <span className="mode-badge is-accent">{tx('New')}</span>
          {/* The column is narrow: the info icon both explains (hover) and opens the docs (click), so the title stays on one line. */}
          <HoverTip label={`${CODE_MODE_TIP} Click to read what it saves.`} multiline side="top">
            <a className="mode-info" href={CODE_MODE_DOCS} aria-label={tx("What's code mode, and what does it save?")} data-code-mode-docs
              onClick={(e) => { e.preventDefault(); void window.nekko.openPath(CODE_MODE_DOCS); }}><InfoIcon /></a>
          </HoverTip>
        </span>
        {locked && <span className="mode-s" data-tool-approach-lock={locked}>{tx(LOCK_LINE[locked])}</span>}
      </span>
      <button role="switch" aria-checked={on && !locked} aria-label={tx('Code mode')} className="quiet-switch mt-px" disabled={!!locked} onClick={() => onToggle(!on)} />
    </div>
  );
}

/**
 * The Mode button's label: the saved mode this chat is in, or Custom. A Claude
 * Agent chat never runs in code mode, so its summary leaves it out.
 */
export function modeButtonLabel(session: Session, settings: Parameters<typeof chatModeState>[1], opts: { claudeAgent?: boolean } = {}) {
  // The same reading the panel makes, so the button never says Custom where the panel names a mode.
  const { active, edited, current } = chatModeState(session, settings, opts);
  const parts = savedModeSummaryParts(opts.claudeAgent ? { ...current, toolApproach: undefined } : current);
  const summary = parts.map((p) => p.label).join(' · ');
  // A chat changed since it was put in a mode keeps that mode's name, marked edited, until the user updates or reverts it.
  const named = active ?? edited;
  return { name: active ? active.name : edited ? tx('{name} (edited)', { name: edited.name }) : tx('Custom'), icon: named ? SAVED_MODE_GLYPH[named.icon] : SparkleIcon, summary, parts };
}

type Glyph = (p: { className?: string }) => React.ReactElement;
/** The Mode panel's own icon for each summary part. Running locally is the baseline, so it gets none. */
export function summaryPartIcon(part: SavedModeSummaryPart): Glyph | null {
  switch (part.key) {
    case 'where': return part.value === 'worktree' ? WorktreeIcon : part.value === 'sandbox' ? CubeIcon : null;
    case 'models': return part.value === 'cloud' ? CloudIcon : part.value === 'fusion' ? FusionIcon : LaptopIcon;
    case 'approvals': return CHAT_MODE_ICON[part.value as ChatMode] ?? null;
    case 'offline': return GlobeOffIcon;
    case 'incognito': return IncognitoIcon;
    case 'effort': return GaugeIcon;
    case 'memory': return BrainCircuitIcon;
    case 'guidance': return ListIcon;
    case 'code': return CodeIcon;
  }
}
