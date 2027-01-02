import React, { useContext, useEffect, useState, type ReactNode } from 'react';
import './configPanel/configPanel.css';
import { allowModeChange } from './YoloWarning.js';
import type { ChatMemory, ChatMode, ConnectorKind, EffortLevel, ExecutionMode, GuidanceLevel, InstalledPlugin, ModelScope, OrchestrationStrategy, SavedMode, SavedModeIcon, SavedModeSummaryPart, Session, ToolApproach } from '@nekko-agent/shared';
import {
  CHAT_MODE_LABEL, chatModelScope, chatStrategy, computerIdOf, defaultSavedMode, getExecutionMode, matchSavedMode, modePatchSkips, newSavedModeId, savedModeSummaryParts, savedModes,
  sessionModeOptions, sessionPatchForMode,
} from '@nekko-agent/shared';
import { ChatProfileContext } from '../chatProfileSettings.js';
import { ADD_REPO_EVENT, OPEN_FOLDER_EVENT } from '../chatOpeners.js';
import { useStore } from '../store.js';
import { effectiveToolApproach, isExternalEngine, useChatEngine, type ChatEngine } from './codeModeLock.js';
import { toolsFor, useChatTools } from './ChatControls.js';
import {
  BoltIcon, CapIcon, ChevronIcon, CloseIcon, CloudIcon, CodeIcon, CompassIcon, CubeIcon, DialIcon, FolderIcon, GaugeIcon, GlobeOffIcon, IncognitoIcon, LaptopIcon,
  ListIcon, RouteIcon, ShieldIcon, SparkleIcon, UndoIcon, WorktreeIcon,
} from '../icons.js';
import { PROVIDER_KEEPS_NOTE } from '../incognito.js';
import { BrainCircuitIcon, CHAT_MODE_ICON, FusionIcon, GfLockIcon } from '../gentleface-icons.js';
import { pickInList, writeAfterPicks } from '../pickQueue.js';
import { usePluginConnectors } from './pluginConnectors.js';
import { mcpToolParts, toolOwnLabel } from './toolPresentation.js';
import { useLiveRun } from '../liveRuns.js';
import { msg, tx, useTexts } from '../texts.js';
import { AppDetail, AppsPanel, appKey, appOn, chatApps, useAppStatus, type ChatApp } from './configPanel/AppsPanel.js';
import { FolderPathPanel, FolderPlacePanel, FoldersPanel, ReposPanel, foldersSummary, useChatFolders } from './configPanel/folders.js';
import { AccessPane, ApproachPane, DocsLink, PromptsPanel, SavedPanel, SkillsPanel, WorkspacePane } from './configPanel/panes.js';
import { FLEET, KEPT_PANES, readPanelPrefs, savePanelPrefs, type KeptPane, type PanelPrefs } from './configPanel/panelPrefs.js';
import { Explained, GoRow, IconButton, PaneHead, SwitchRow, Tiles } from './configPanel/parts.js';
import { PlaceTiles, PlacesPanel, usePlaces } from './configPanel/places.js';
import { ToolDetail, ToolsPanel, groupTools, toolState, toolsPatch } from './configPanel/ToolsPanel.js';

export const CODE_MODE_DOCS = 'https://nekkoagent.com/docs/code-mode';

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

type Deps = {
  session: Session;
  isCloudModel: boolean;
  /** Claude Code runs this chat, so code mode never applies: a saved mode leaves it as it is. */
  claudeAgent?: boolean;
  onChange: (s: Session | null) => void;
  /** Sandbox needs its setup dialog (image, consent) before a chat can move in. */
  onSandboxSetup: () => void;
  /** Hears whether each change was saved. */
  onSaved?: (ok: boolean) => void;
};

const toastError = (e: unknown) => useStore.getState().pushToast('error', String(e));

/**
 * Everything the panel writes, kept out of the component so each write can be
 * tested on its own. Per-chat settings (effort, MCP servers and connectors
 * included) go through setSessionOptions; saved modes are app settings.
 */
export function modePanelActions({ session, isCloudModel, claudeAgent = false, onChange, onSandboxSetup, onSaved }: Deps) {
  const failed = (e: unknown) => { toastError(e); onSaved?.(false); };
  const settings = () => useStore.getState().settings;
  const saveSettings = async (patch: Parameters<typeof window.nekko.updateSettings>[0]) => {
    const saved = await window.nekko.updateSettings(patch);
    useStore.setState({ settings: saved });
    onSaved?.(true);
  };
  const patchChat = async (patch: Parameters<typeof window.nekko.setSessionOptions>[1]) => {
    const next = await window.nekko.setSessionOptions(session.id, patch);
    onChange(next);
    onSaved?.(true);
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
      } catch (e) { failed(e); }
    },
    /** Approvals for this chat; saved as the default only once the chat took it. */
    async setApprovals(mode: ChatMode) {
      if (!await allowModeChange(session.mode ?? settings()?.defaultChatMode, mode)) return;
      try {
        const next = await patchChat({ mode });
        if (next) await saveSettings({ defaultChatMode: mode });
      } catch (e) { failed(e); }
    },
    async toggle(key: 'incognito' | 'offline') {
      if (key === 'offline' && isCloudModel && !session.offline) return;
      try { await patchChat({ [key]: !session[key] }); } catch (e) { failed(e); }
    },
    /** This chat's effort; `null` goes back to the app-wide one. */
    async setEffort(effort: EffortLevel | null) {
      try {
        const next = await patchChat({ effort: effort as EffortLevel });
        if (next && effort) await saveSettings({ effort });
      } catch (e) { failed(e); }
    },
    /** Which memory notes this chat takes. */
    async setMemory(memory: ChatMemory) {
      try { await patchChat({ memory }); } catch (e) { failed(e); }
    },
    /**
     * Whether this chat's agent may search and read the person's other chats.
     * Only the chat's own choice: incognito switches the reading off without
     * writing here, so the choice comes back when incognito does.
     */
    async setReadOtherChats(on: boolean) {
      try { await patchChat({ readOtherChats: on }); } catch (e) { failed(e); }
    },
    /** How much project guidance this chat takes (set by saved modes; the panel does not show it). */
    async setGuidance(guidance: GuidanceLevel) {
      try { await patchChat({ guidance }); } catch (e) { failed(e); }
    },
    /** A tool list, or code mode, for this chat's turns. */
    async setToolApproach(toolApproach: ToolApproach) {
      try { await patchChat({ toolApproach }); } catch (e) { failed(e); }
    },
    /** Coordinate work across agents independently of how tools are offered. */
    async setOrchestrationMode(orchestrationMode: OrchestrationStrategy) {
      try { await patchChat({ orchestrationMode }); } catch (e) { failed(e); }
    },
    /** Add or remove one saved skill this chat always runs; the order picked is the order they run in. */
    async setApproachSkill(name: string, on: boolean) {
      try { await pickInList(session.id, 'approachSkills', session.approachSkills, name, on, patchChat); } catch (e) { failed(e); }
    },
    /** Add or remove one saved prompt this chat's system prompt carries. */
    async setSavedPrompt(id: string, on: boolean) {
      try { await pickInList(session.id, 'savedPromptIds', session.savedPromptIds, id, on, patchChat); } catch (e) { failed(e); }
    },
    /** Which tools this chat may call. */
    async setOptions(patch: Partial<Session>) {
      try { await patchChat(patch); } catch (e) { failed(e); }
    },
    /** Uninstall a plugin, and with it the tools and apps it brought. */
    async removePlugin(id: string): Promise<boolean> {
      try { await window.nekko.removePlugin(id); onSaved?.(true); return true; } catch (e) { failed(e); return false; }
    },
    /** Take an app away from every chat: an MCP server out of Settings, a connected service signed out. */
    async removeApp(app: string): Promise<boolean> {
      const key = app.slice(app.indexOf(':') + 1);
      try {
        if (app.startsWith('mcp:')) await saveSettings({ mcpServers: (settings()?.mcpServers ?? []).filter((s) => s.id !== key) });
        else { await window.nekko.disconnectConnector(key as ConnectorKind); await useStore.getState().refreshSettings(); onSaved?.(true); }
        return true;
      } catch (e) { failed(e); return false; }
    },
    /** Offer or withhold one MCP server's tools in this chat. It keeps running for other chats. */
    async setMcpServer(id: string, on: boolean) {
      const off = new Set(session.disabledMcpServers ?? []);
      if (on) off.delete(id); else off.add(id);
      try { await patchChat({ disabledMcpServers: [...off].sort() }); } catch (e) { failed(e); }
    },
    /** Read or skip one connector's context in this chat. */
    async setConnector(kind: string, on: boolean) {
      const off = new Set(session.disabledConnectors ?? []);
      if (on) off.delete(kind); else off.add(kind);
      try { await patchChat({ disabledConnectors: [...off].sort() }); } catch (e) { failed(e); }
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
      } catch (e) { failed(e); }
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
          onSaved?.(true);
          return next;
        };
        const next = 'approachSkills' in patch || 'savedPromptIds' in patch ? await writeAfterPicks(session.id, patch, apply) : await apply(patch);
        if (patch.autoModel) announceBrain(next ?? null);
        if (skipped) useStore.getState().pushToast('info', tx(SKIP_NOTE[skipped]));
        if (intoSandbox) onSandboxSetup();
      } catch (e) { failed(e); }
    },
    async saveMode(name: string, makeDefault: boolean) {
      const modes = savedModes(settings());
      const mode: SavedMode = { id: newSavedModeId(name, modes), name: name.trim() || tx('New configuration'), icon: 'sparkle', options: modeOptions() };
      try {
        // One list: a new mode goes to the top, so the person's own modes lead and the starters drift down.
        await saveSettings({ savedModes: [mode, ...modes], ...(makeDefault ? { defaultSavedModeId: mode.id } : {}) });
        // The chat it was saved from is now in it.
        await patchChat({ savedModeId: mode.id });
      } catch (e) { failed(e); }
      return mode;
    },
    async updateMode(id: string) {
      const modes = savedModes(settings()).map((m) => (m.id === id ? { ...m, options: modeOptions(m.options.toolApproach) } : m));
      try { await saveSettings({ savedModes: modes }); } catch (e) { failed(e); }
    },
    async deleteMode(id: string) {
      const s = settings();
      try { await saveSettings({ savedModes: savedModes(s).filter((m) => m.id !== id), ...(s?.defaultSavedModeId === id ? { defaultSavedModeId: undefined } : {}) }); } catch (e) { failed(e); }
    },
    /** Star a mode as the start for new chats; starring the default again clears it. */
    async toggleDefault(id: string) {
      const s = settings();
      // The starters are written down once, so a later starter set can't strand the star. Rewriting a list
      // that is already saved could drop a mode that synced in meanwhile.
      try { await saveSettings({ ...(s?.savedModes ? {} : { savedModes: savedModes(s) }), defaultSavedModeId: s?.defaultSavedModeId === id ? undefined : id }); } catch (e) { failed(e); }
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

/** Where to go to add or remove a chat's tools and apps, when that is not here: another computer, or another profile. */
function useElsewhere(sessionId: string): string | undefined {
  const computerId = computerIdOf(sessionId);
  const computer = useStore((s) => (computerId ? s.computers?.find((c) => c.id === computerId)?.name ?? computerId : undefined));
  const profileId = useContext(ChatProfileContext);
  const profile = useStore((s) => (profileId ? s.settings?.profiles?.find((p) => p.id === profileId)?.name ?? '' : undefined));
  return computer !== undefined ? tx('To add or remove tools and apps, open Nekko on {computer}.', { computer })
    : profile !== undefined ? tx('To add or remove tools and apps, switch to {profile}.', { profile }) : undefined;
}

type Pane = 'saved' | 'runon' | KeptPane;
/** What opens one step further in: a list, one tool or app (`tool:x`, `app:x`), one place's folders (`dir:path`). */
type Sub = string;

const MAIN = 340;
const SIDE = 320;
const TALLEST = 600;

/** How many side panels fit beside the main one. None on a narrow window: panels then take its place. */
export const sideRoom = (windowWidth: number) => (windowWidth < 720 ? 0 : Math.max(0, Math.floor((windowWidth - 16 - MAIN) / SIDE)));

/**
 * The side columns, left to right, each with the panels stacked in it. What is
 * open stays beside what opened it; the panels kept open take the columns left
 * over, sharing one when there are not enough.
 */
export function sideColumns({ open, sub, kept, room }: { open: Pane | null; sub: Sub | null; kept: readonly KeptPane[]; room: number }): string[][] {
  const ownPane = open && !(kept as readonly string[]).includes(open);
  const opened = [...(open && (sub || ownPane) ? [open] : []), ...(sub ? [sub] : [])].slice(-Math.max(1, room));
  const left = room - opened.length;
  const rest = kept.filter((k) => !opened.includes(k) && !(sub && k === open));
  const keptColumns = left < 1 || !rest.length ? [] : left >= rest.length ? rest.map((k) => [k as string]) : [...rest.slice(0, left - 1).map((k) => [k as string]), rest.slice(left - 1) as string[]];
  return [...keptColumns, ...opened.map((x) => [x as string])];
}

/**
 * The composer's Configurations panel: the settings most chats change in one
 * column, and everything else one step to the right, in panels that can be kept
 * open. On a narrow window the same panels replace the main one, with a way back.
 */
export function ModePanel({
  session, isCloudModel, modelId, providerId, onChange, onSandboxSetup, style, panelRef, openFolders, onClose,
}: Deps & { openFolders?: boolean | 'repos'; modelId?: string | null; /** The provider that will run the chat; `session.providerId` is empty until one is picked. */ providerId?: string | null; style?: React.CSSProperties; panelRef?: React.Ref<HTMLDivElement>; onClose?: () => void }) {
  useTexts();
  const settings = useStore((s) => s.settings);
  // Counts what was removed here, so the lists of tools and plugins are read again.
  const [version, setVersion] = useState(0);
  const pluginConnectors = usePluginConnectors(version);
  const [installed, setInstalled] = useState<InstalledPlugin[]>([]);
  const [prefs, setPrefs] = useState<PanelPrefs>(readPanelPrefs);
  const [open, setOpen] = useState<Pane | null>(openFolders ? 'folders' : null);
  const [sub, setSub] = useState<Sub | null>(null);
  /** The list or app a tool's details were opened from, for the way back. */
  const [toolFrom, setToolFrom] = useState<Sub>('tools');
  /** Kept panels closed with their × stay closed for this visit. */
  const [hidden, setHidden] = useState<KeptPane[]>([]);
  const [naming, setNaming] = useState(false);
  const [saved, setSaved] = useState<{ n: number; ok: boolean }>({ n: 0, ok: true });
  const onSaved = (ok: boolean) => setSaved((s) => ({ n: s.n + 1, ok }));
  const [windowWidth, setWindowWidth] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  const engine = useChatEngine(providerId ?? session.providerId);
  const claudeAgent = isExternalEngine(engine);
  const actions = modePanelActions({ session, isCloudModel, claudeAgent, onChange, onSandboxSetup, onSaved });
  const { modes, current, active, edited } = chatModeState(session, settings, { claudeAgent });
  const execution = getExecutionMode(session);
  const sandbox = execution === 'sandbox';
  // Where it runs and its folders can change once the reply finishes, as in the composer.
  const busy = !!useLiveRun(session.id);
  const appsOpen = !!sub?.startsWith('app');
  // The tools and apps listed are those of this computer and its active profile. A chat that runs elsewhere
  // can switch them, but adding, removing or starting one from here would change the wrong place.
  const elsewhere = useElsewhere(session.id);
  const status = useAppStatus((appsOpen || version > 0) && !sandbox && !session.offline && !elsewhere, version);
  // Asking for the status connects the servers and drops removed ones, which is when their tools come and go:
  // ask after every change too, and read the tools again after it.
  const known = useChatTools(version, status);
  // A chat blocked from the internet asks no server, so the engine still lists what was just removed.
  const [gone, setGone] = useState<readonly string[]>([]);
  const tools = toolsFor(session, known.filter((t) => !gone.includes(mcpToolParts(t.name)?.server ?? '')));
  const places = usePlaces(session, { prefs, setPrefs, onSandboxSetup, setExecution: actions.setExecution });
  const folders = useChatFolders(session, { onChange, onSaved });

  const [askedRepos, setAskedRepos] = useState(openFolders === 'repos');
  // The status bar and + > Repository can ask for the folders while the panel is open.
  useEffect(() => {
    const show = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== session.id) return;
      setOpen('folders');
      setSub(null);
      setAskedRepos(e.type === ADD_REPO_EVENT);
    };
    window.addEventListener(OPEN_FOLDER_EVENT, show);
    window.addEventListener(ADD_REPO_EVENT, show);
    return () => { window.removeEventListener(OPEN_FOLDER_EVENT, show); window.removeEventListener(ADD_REPO_EVENT, show); };
  }, [session.id]);
  const mayBrowse = folders.repos === 'browse' && !busy;
  // The shortcut opens the same browser the Folders panel does, under the same conditions; otherwise Folders says why not.
  useEffect(() => {
    if (askedRepos && (mayBrowse || busy)) { setAskedRepos(false); if (mayBrowse) setSub('repos'); }
    else if (!mayBrowse) setSub((s) => (s === 'repos' || (s === 'path' && busy) ? null : s));
  }, [askedRepos, mayBrowse, busy]);

  const strategy = chatStrategy(session.orchestrationMode, settings?.orchestration?.strategy);
  const delegationLock = claudeAgent ? (engine === 'claude-agent' ? tx('Claude Code manages its own subagents.') : tx('The agent app manages its own subagents.'))
    : settings?.orchestration?.strategy === 'solo' ? tx('No subagents is set in Settings → Agents.')
    : sandbox || session.incognito || session.offline || session.disabledTools?.includes('spawn_agent') ? tx('Subagents are unavailable with these chat settings.') : null;
  // Code mode wraps Nekko's own tools. A Claude Agent chat runs Claude Code's
  // tools instead, so the engine never applies it there (nekkod turns.rs).
  const approachLock = toolApproachLock(sandbox, engine);
  const selectedModelId = modelId === undefined && !session.autoModel && (!providerId || providerId === session.providerId) ? session.modelId : modelId;
  const approach: ToolApproach = approachLock ? 'list' : effectiveToolApproach(session, engine, selectedModelId);

  const servers = settings?.mcpServers ?? [];
  const groups = groupTools(tools, pluginConnectors, servers);
  const listed = [...groups.added.flatMap((g) => g.tools), ...groups.builtIn.flatMap((g) => g.tools)];
  const toolCount = { on: listed.filter((t) => toolState(session, t.name).on).length, total: listed.length };
  const apps = chatApps(settings, pluginConnectors, tools);
  const appCount = { on: apps.filter((a) => appOn(session, a, sandbox)).length, total: apps.length };
  useEffect(() => {
    if (!sub?.startsWith('tool')) return;
    let live = true;
    void window.nekko.listPlugins?.().then((p) => { if (live) setInstalled(p); }).catch(() => {});
    return () => { live = false; };
  }, [sub, version]);

  const setTools = (names: string[], on: boolean) => void actions.setOptions(toolsPatch(session, names, on));
  const setApp = (app: ChatApp, on: boolean) => void (app.id.startsWith('mcp:') ? actions.setMcpServer(appKey(app.id), on) : actions.setConnector(appKey(app.id), on));
  const removePlugin = async (id: string) => { if (await actions.removePlugin(id)) { setGone((g) => [...g, ...pluginConnectors.filter((c) => c.pluginId === id).map((c) => c.serverId)]); setVersion((v) => v + 1); setSub((s) => (s?.startsWith('tool') ? 'tools' : 'apps')); } };
  const removeApp = async (app: ChatApp) => {
    if (app.plugin) { await removePlugin(app.plugin.id); return; }
    if (await actions.removeApp(app.id)) { setVersion((v) => v + 1); setSub('apps'); }
  };

  const skills = session.approachSkills ?? [];
  const prompts = session.savedPromptIds ?? [];
  const memory = current.memory ?? 'all';

  // Layout: how many columns there is room for, and what goes in them.
  const room = sideRoom(windowWidth);
  const narrow = room < 1;
  const kept = narrow ? [] : prefs.kept.filter((k) => !hidden.includes(k));
  const columns = narrow ? [] : sideColumns({ open, sub, kept, room });
  const shownPanes = new Set(columns.flat());
  const deep = sub ?? open;
  const width = narrow ? Math.min(MAIN + 20, windowWidth - 16) : MAIN + columns.length * SIDE;
  const left = Math.max(8, Math.min(typeof style?.left === 'number' ? style.left : 8, windowWidth - width - 8));
  const height = Math.min(TALLEST, typeof style?.maxHeight === 'number' ? style.maxHeight : TALLEST);

  const toggle = (p: Pane) => { setSub(null); setNaming(false); setHidden((h) => h.filter((x) => x !== p)); setOpen((o) => (o === p ? null : p)); };
  const into = (p: Pane, s: Sub) => { setOpen(p); setSub((o) => (o && (o === s || up(o) === s) ? null : s)); };
  const up = (s: Sub) => (s.startsWith('tool:') ? toolFrom : s.startsWith('app:') ? 'apps' : null);
  const openTool = (name: string, from: Sub) => { setToolFrom(from); setSub(`tool:${name}`); };
  const keep = (p: KeptPane) => {
    const on = !prefs.kept.includes(p);
    const next = { ...prefs, kept: KEPT_PANES.filter((k) => (k === p ? on : prefs.kept.includes(k))) };
    setPrefs(next);
    savePanelPrefs(next);
    setHidden((h) => h.filter((x) => x !== p));
    // It stays where it is either way: kept, or simply open.
    if (!narrow) setOpen((o) => (on ? (o === p && !sub ? null : o) : p));
  };
  const shut = (id: string) => {
    if (sub === id) { setSub(up(id)); return; }
    setSub(null);
    setNaming(false);
    if ((KEPT_PANES as readonly string[]).includes(id) && prefs.kept.includes(id as KeptPane)) setHidden((h) => [...h, id as KeptPane]);
    if (open === id) setOpen(null);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !(sub || open)) return;
    e.stopPropagation();
    if (sub) setSub(up(sub)); else setOpen(null);
  };

  const workspaceLine = sandbox ? tx('Runs on a copy')
    : [execution === 'worktree' ? tx('Worktree') : tx('Your branch'), memory === 'project' ? tx('project memory') : memory === 'off' ? tx('no memory') : '', skills.length ? (skills.length === 1 ? tx('1 skill') : tx('{n} skills', { n: skills.length })) : '', prompts.length ? (prompts.length === 1 ? tx('1 saved prompt') : tx('{n} saved prompts', { n: prompts.length })) : ''].filter(Boolean).join(', ');
  const toolsOff = session.disabledTools?.filter((n) => tools.some((t) => t.name === n)).length ?? 0;
  const appsOff = sandbox || session.offline ? 0 : apps.filter((a) => !a.offEverywhere && !appOn(session, a, false)).length;
  const accessParts = [session.offline ? tx('Internet off') : '', session.readOtherChats === false || session.incognito || sandbox ? tx('Other chats off') : '', toolsOff ? (toolsOff === 1 ? tx('1 tool off') : tx('{n} tools off', { n: toolsOff })) : '', appsOff ? (appsOff === 1 ? tx('1 app off') : tx('{n} apps off', { n: appsOff })) : ''].filter(Boolean);
  const strategyName = strategy.id === 'balanced' ? tx('Optimized') : tx(strategy.label);
  const approachLine = delegationLock ? (approach === 'code' ? tx('Code mode') : tx('Tool list')) : approach === 'code' ? tx('{name}, code mode', { name: strategyName }) : strategyName;
  const rows: { id: KeptPane; label: string; icon: ReactNode; meta: string; changed: boolean }[] = [
    { id: 'workspace', label: tx('Workspace'), icon: <CubeIcon />, meta: workspaceLine, changed: !sandbox && (memory !== 'all' || !!skills.length || !!prompts.length) },
    { id: 'access', label: tx('Access'), icon: <GfLockIcon />, meta: accessParts.join(', ') || tx('Everything on'), changed: accessParts.length > 0 },
    { id: 'approach', label: tx('Approach'), icon: <CompassIcon />, meta: approachLine, changed: !delegationLock && !!session.orchestrationMode && session.orchestrationMode !== (settings?.orchestration?.strategy ?? 'balanced') },
  ];
  const glyph = (m: SavedMode) => { const Glyph = SAVED_MODE_GLYPH[m.icon] ?? SparkleIcon; return <Glyph />; };
  const folderLine = foldersSummary(folders);

  const info = {
    tools: tx('Things the agent can do on its own, such as edit a file or run a command. Turning one off here affects this chat.'),
    apps: tx('Services the agent can use for you, such as GitHub or Gmail. Each one connects in its own way: a sign-in, an MCP server or a key. Turning one off here affects this chat.'),
  };
  const view = (id: string): { title: string; body: ReactNode; info?: ReactNode } => {
    switch (id) {
      case 'saved': return { title: tx('Saved configurations'), body: <SavedPanel modes={modes} current={(active ?? edited)?.id} defaultId={defaultSavedMode(settings)?.id} glyph={glyph} changed={!active} naming={naming} setNaming={setNaming} actions={actions} /> };
      case 'runon': return { title: tx('Run on'), body: <PlacesPanel places={places} disabled={busy} /> };
      case 'folders': return { title: tx('Folders'), body: <FoldersPanel f={folders} disabled={busy} openDir={sub?.startsWith('dir:') ? sub.slice(4) : undefined} onDir={(p) => into('folders', `dir:${p}`)} onRepos={() => into('folders', 'repos')} onPath={() => into('folders', 'path')} /> };
      case 'repos': return { title: tx('Add a repository'), body: <ReposPanel f={folders} /> };
      case 'path': return { title: tx('Add a folder on that computer'), body: <FolderPathPanel f={folders} onDone={() => setSub(null)} /> };
      case 'workspace': return { title: tx('Workspace'), body: <WorkspacePane session={session} sandbox={sandbox} worktree={execution === 'worktree'} memory={memory} skills={skills.length} prompts={prompts.length} sub={sub} actions={actions} onSandboxSetup={onSandboxSetup} onSub={(s) => into('workspace', s)} /> };
      case 'access': return { title: tx('Access'), body: <AccessPane session={session} sandbox={sandbox} isCloudModel={isCloudModel} tools={toolCount} apps={appCount} sub={sub} actions={actions} onSub={(s) => into('access', s)} /> };
      case 'approach': return { title: tx('Approach'), body: <ApproachPane strategy={strategy.id} lock={delegationLock} actions={actions}><CodeModeRow on={approach === 'code'} locked={approachLock} onToggle={(on) => void actions.setToolApproach(on ? 'code' : 'list')} /></ApproachPane> };
      case 'skills': return { title: tx('Skills'), body: <SkillsPanel chosen={skills} actions={actions} onLeave={() => setSub(null)} /> };
      case 'prompts': return { title: tx('Saved prompt'), body: <PromptsPanel chosen={prompts} actions={actions} onLeave={() => setSub(null)} /> };
      case 'tools': return { title: tx('Tools'), info: <p>{info.tools}</p>, body: <ToolsPanel session={session} tools={tools} plugins={pluginConnectors} servers={servers} onSet={setTools} onOpen={(n) => openTool(n, 'tools')} elsewhere={elsewhere} onRemovePlugin={removePlugin} /> };
      case 'apps': return { title: tx('Apps'), info: <p>{info.apps}</p>, body: <AppsPanel session={session} apps={apps} sandbox={sandbox} status={status} onSet={setApp} onOpen={(a) => setSub(`app:${a}`)} elsewhere={elsewhere} /> };
    }
    if (id.startsWith('dir:')) return { title: id.slice(4), body: <FolderPlacePanel f={folders} path={id.slice(4)} disabled={busy} /> };
    const tool = id.startsWith('tool:') && tools.find((t) => t.name === id.slice(5));
    if (tool) return { title: toolOwnLabel(tool.name), body: <ToolDetail session={session} tool={tool} mode={sandbox ? 'ask' : current.mode} plugins={pluginConnectors} servers={servers} installed={installed} elsewhere={elsewhere} onSet={setTools} onRemovePlugin={removePlugin} /> };
    const app = id.startsWith('app:') && apps.find((a) => a.id === id.slice(4));
    if (app) return { title: app.name, body: <AppDetail session={session} app={app} sandbox={sandbox} status={status} onSet={setApp} onSetTools={setTools} onOpenTool={(n) => openTool(n, `app:${app.id}`)} elsewhere={elsewhere} onRemove={removeApp} /> };
    return { title: '', body: <p className="cfg-note">{tx('It is not here any more.')}</p> };
  };
  const pane = (id: string) => {
    const v = view(id);
    const canKeep = !narrow && (KEPT_PANES as readonly string[]).includes(id);
    return <section key={id} aria-label={v.title} data-cfg-pane={id} data-mode-folders={id === 'folders' ? '' : undefined}>
      <PaneHead title={v.title} info={v.info} onClose={narrow ? onClose : () => shut(id)}
        onBack={narrow ? () => (sub ? setSub(up(sub)) : setOpen(null)) : up(id) ? () => setSub(up(id)) : undefined}
        {...(canKeep ? { kept: prefs.kept.includes(id as KeptPane), onKeep: () => keep(id as KeptPane) } : {})} />
      {v.body}
    </section>;
  };

  const named = active ?? edited;
  const main = <div className="cfg-col is-main" data-cfg-main>
    <div className="cfg-head is-name">
      <button type="button" className="cfg-named" aria-expanded={open === 'saved'} title={tx('Saved configurations')} onClick={() => toggle('saved')} data-cfg-saved><span>{named?.name ?? tx('Custom')}</span><ChevronIcon aria-hidden="true" /></button>
      {!active && edited && <>
        <button type="button" className="cfg-b" title={tx('Your changes already apply to this chat. This keeps them in {name} for next time.', { name: edited.name })} onClick={() => void actions.updateMode(edited.id)} data-cfg-update>{tx('Save for next time')}</button>
        <IconButton label={tx('Undo changes')} onClick={() => void actions.applyMode(edited)} data-cfg-revert><UndoIcon aria-hidden="true" /></IconButton>
      </>}
      {!named && <button type="button" className="cfg-b" title={tx('Save configuration')} onClick={() => { setSub(null); setOpen('saved'); setNaming(true); }} data-cfg-save>{tx('Save')}</button>}
      <span className="flex-1" />
      {onClose && <IconButton label={tx('Close configurations')} title={tx('Close')} onClick={onClose} data-cfg-close><CloseIcon aria-hidden="true" /></IconButton>}
    </div>
    <SwitchRow icon={<IncognitoIcon />} label={tx('Incognito')} on={!!session.incognito} onToggle={() => void actions.toggle('incognito')} data-incognito=""
      sub={session.incognito ? tx('This chat only. Memory and other chats are off.') : tx('Not saved to your history')}
      info={<><p>{tx('This chat is not saved to your history. It reads no memory notes and no other chats.')}</p>{isCloudModel && <p>{PROVIDER_KEEPS_NOTE}</p>}</>} />
    <div className="cfg-space" />
    <Explained heading label={tx('Run on')} info={<><p>{tx("Where the agent works, with that computer's folders, tools and models.")}</p><p>{tx('Sandbox is a container on this computer that only reaches the files you give it.')}{places.byId.has(FLEET) && ` ${tx('Fleet sends the chat to a free computer that can handle it.')}`}</p></>}
      trailing={places.movable && <button type="button" className="cfg-b" aria-expanded={open === 'runon'} onClick={() => toggle('runon')} data-cfg-computers>{tx('All computers')}<ChevronIcon aria-hidden="true" /></button>} />
    <PlaceTiles places={places} disabled={busy} />
    <div className="cfg-space" />
    {(narrow || open === 'folders' || !shownPanes.has('folders')) && <GoRow icon={<FolderIcon />} label={tx('Folders')} open={open === 'folders'} onOpen={() => toggle('folders')} data-cfg-row="folders"
      meta={<>{folderLine.name}{folderLine.more > 0 && <b> +{folderLine.more}</b>}</>} />}
    <div className="cfg-space" />
    <Explained heading label={tx('Approvals')} info={<>
      <p><b>{tx(CHAT_MODE_LABEL.ask)}</b> {tx('Asks before every file change and command.')}</p>
      <p><b>{tx(CHAT_MODE_LABEL.guardrails)}</b> {tx('Edits files and runs read-only commands, and asks before any other command.')}</p>
      <p><b>{tx(CHAT_MODE_LABEL.yolo)}</b> {tx('Never asks. Your deny rules still block.')}</p></>} />
    {sandbox ? <p className="cfg-note">{tx('A sandbox always asks.')}</p>
      : <Tiles<ChatMode> label={tx('Approvals')} layout="list" value={current.mode} onPick={(m) => { if (m !== current.mode) void actions.setApprovals(m); }}
        options={(['ask', 'guardrails', 'yolo'] as const).map((m) => { const Icon = CHAT_MODE_ICON[m]; return { id: m, label: tx(CHAT_MODE_LABEL[m]), icon: <Icon />, data: { 'data-chat-mode': m } }; })} />}
    <div className="cfg-space is-wide" />
    {rows.filter((r) => narrow || open === r.id || !shownPanes.has(r.id)).map((r) => <GoRow key={r.id} icon={r.icon} label={r.label} meta={r.meta} changed={r.changed} open={open === r.id} onOpen={() => toggle(r.id)} data-cfg-row={r.id} />)}
  </div>;

  return (
    <div ref={panelRef} style={{ ...style, left, width, height, maxHeight: undefined }} className="cfg-panel fixed z-[100]" role="dialog" aria-label={tx('Configurations')} data-mode-panel data-narrow={narrow || undefined} onKeyDown={onKeyDown}>
      <div className="cfg-cols">
        {narrow && deep ? <div key={deep} className="cfg-col is-only">{pane(deep)}</div> : main}
        {columns.map((ids, i) => <div key={i} className="cfg-side"><div key={ids.join('+')} className="cfg-col" data-cfg-column={ids.join('+')}>{ids.map(pane)}</div></div>)}
      </div>
      <div className="cfg-bar">
        <span role="status" data-cfg-saved-state={saved.ok ? 'ok' : 'failed'} className={saved.ok ? '' : 'text-danger-text'}>
          {saved.ok && <svg key={saved.n} viewBox="0 0 12 12" aria-hidden="true" data-draw={saved.n || undefined}><path d="M2 6.5 4.8 9 10 3" /></svg>}
          {saved.ok ? tx('Changes applied') : tx('The last change was not saved.')}
        </span>
        {onClose && <button type="button" className="cfg-b" onClick={onClose}>{tx('Close')}</button>}
      </div>
    </div>
  );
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
 * The Code mode switch: how the chat's tools reach the model, separate from
 * which tools are on. Off and disabled, with one line saying why, where code
 * mode can never apply.
 */
export function CodeModeRow({ on, locked = null, onToggle }: { on: boolean; locked?: ToolApproachLock; onToggle: (on: boolean) => void }) {
  return <SwitchRow icon={<CodeIcon />} label={tx('Code mode')} on={on && !locked} disabled={!!locked} onToggle={() => onToggle(!on)} data-code-mode-row=""
    sub={locked ? <span data-tool-approach-lock={locked}>{tx(LOCK_LINE[locked])}</span> : tx('Fewer tokens per tool call')}
    info={<><p>{tx("The model writes a short script that calls your tools, instead of being handed every tool's description. Long tool lists and big results cost far fewer tokens.")}</p>
      <p>{tx('Which tools are on, and every approval, stay the same. On by default except on small local models.')}</p>
      <p><DocsLink href={CODE_MODE_DOCS} data-code-mode-docs="">{tx('What it saves')}</DocsLink></p></>} />;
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
