import { filePaneRef } from './remoteArtifact.js';
import { reviewMigration } from './replyReview.js';
import { resolveThemeAppearance } from './themeMode.js';
import { confirmDeletion } from './components/DeleteConfirmation.js';
import { showSubagentsWorking } from './components/SubagentsWorkingDialog.js';
import { needsProviderSetup } from './components/providers/providerSetup.js';
import { create } from 'zustand';
import { rememberSplashColours } from './splash.js';
import type { ThemePreset, ThemeShape, AppSettings, ComputerCatalog, ComputerStatus, Session, SessionSummary, ProviderConfig, ProviderKind, ModelInfo, TerminalInfo, InstalledSkillRecord, PluginCategory, PluginPrompt, SkillDef, PrInfo, HypergateInfo, SurfaceEntry, SharedCopy } from '@nekko-agent/shared';
import { findThemePreset, isPluginThemeId, themePresetOf, piecesFromPlugins, promptsFromPlugins, setPluginThemePresets, THEME_SHAPE_CHOICES, themePresetFromPlugin, computerIdOf, agentsToAutoArchive, autoArchiveDays, DEFAULT_IMAGE_CHAT_PARAMS, defaultStartPatch, isArchived, getMarketSkill, marketToSkillDef, normalizeInstallTarget, summarizeSessionWithReplyFollowUps, uniqueSkills, withSubagents, workingSubagents } from '@nekko-agent/shared';
import { setPluginPieces } from './pluginPieces.js';
import { setArrangement } from './arrangement.js';
import { clearThemeSnapshot, lookOf, PLUGIN_THEME_TOKENS, readThemeSnapshot, themeSnapshotStorage, writeThemeSnapshot, type ThemeLook } from './themeSnapshot.js';
import type { MascotMood } from './components/Mascot.js';
import type { SharedOpening } from './sharedLinkOpen.js';
import { setPageZoom, syncTitleBarOverlay } from './chrome.js';
import { isScreenWindow } from './displays.js';
import { closedChatIds, emptyChatsToDelete, EMPTY_CHAT_SETTLE_MS } from './emptyChats.js';
import { draftSessionIds } from './composerDrafts.js';
import type { ModelChoices } from './computerChoices.js';
import { ENGINE_PROVIDER_ID } from './components/engine/localModelShortcuts.js';
import { replayPatch } from './components/onboarding/onboardingReplay.js';
import { putCachedSession } from './sessionCache.js';
import { startWithSetup } from './lastSetup.js';
import { createChat, terminalFolder } from './newChatFolders.js';
import { clearDraft, loadDraft } from './composerDrafts.js';
import { autoDismisses, overflowToasts, TOAST_EXIT_MS, TOAST_MS } from './toastQueue.js';
import { applyReduceMotion } from './motion.js';
import { hasLanguagePacks, takeLanguagePacks } from './languagePacks.js';
import { tx } from './texts.js';
import { loadLayout, maxIdSeq, pruneLayout, saveLayout } from './workspacePersist.js';
import {
  allPanes,
  canSplit,
  findPane,
  findPaneByRef,
  movePane as moveInTree,
  swapPanes as swapInTree,
  newPaneId,
  removePane,
  reserveIdSeq,
  resizeSplit,
  retargetPane as retargetInTree,
  splitPane as splitInTree,
  openingShare,
  type Direction,
  type PaneKind,
  type WbNode,
  type WbPane,
} from './layout.js';

export type { Direction, PaneKind, WbNode, WbPane } from './layout.js';

/**
 * A chat nothing has been sent in yet. Archiving one would keep nothing worth
 * restoring, so it is offered Delete instead, and archiving it deletes it.
 * Subagents, task and training chats start empty and fill on their own, so
 * they stay archivable.
 */
export function isDraftChat(sessions: SessionSummary[], sessionId: string): boolean {
  const s = sessions.find((x) => x.id === sessionId);
  return !!s && s.messageCount === 0 && !s.archivedAt && !s.parentSessionId && !s.taskId && !s.trainingRunId;
}

/** The Skills page's tabs: the skills you have, the marketplace, and your saved prompts. */
export type SkillsTab = 'library' | 'market' | 'prompts';
/** The Plugins page's sections: everything, or one group of plugins. */
export type PluginSection = 'all' | PluginCategory;
export type View = 'command' | 'artifacts' | 'models' | 'modelserver' | 'connectors' | 'memory' | 'settings' | 'design' | 'skills' | 'training' | 'workflows' | 'git' | 'fleet' | 'plugins';

/**
 * Nav destinations that live behind a Settings → Developer → Experimental
 * toggle. The flag names deliberately match the view ids so
 * `settings.experimental[v]` reads directly.
 */
export const EXPERIMENTAL_VIEWS = ['training', 'design', 'memory', 'fleet'] as const;
export type ExperimentalView = (typeof EXPERIMENTAL_VIEWS)[number];

/**
 * The folder a chat works in, as the Files companion should open it: the
 * chat's own checkout of its primary folder when it has one (that is where the
 * agent is editing), else the primary folder, else its first supporting
 * folder. Empty when the chat has no folder, which the explorer turns into a
 * folder chooser.
 */
export function chatFolderPath(s: { sessions: SessionSummary[]; settings: AppSettings | null }, sessionId: string, full?: Pick<Session, 'workspaceId' | 'supportingWorkspaceIds' | 'gitWorktrees'> | null): string {
  const chat = full ?? s.sessions.find((x) => x.id === sessionId);
  const folders = s.settings?.workspaces ?? [];
  const primary = chat?.workspaceId;
  if (primary) {
    const checkout = chat?.gitWorktrees?.[primary]?.path;
    if (checkout) return checkout;
    const path = folders.find((w) => w.id === primary)?.path;
    if (path) return path;
  }
  for (const id of chat?.supportingWorkspaceIds ?? []) {
    const path = folders.find((w) => w.id === id)?.path;
    if (path) return path;
  }
  return '';
}

const HAS_FLEET_KEY = 'nekko.hasFleet';
function readHasFleet(): boolean {
  try { return globalThis.localStorage?.getItem(HAS_FLEET_KEY) === '1'; } catch { return false; }
}
/** Record whether the account has a fleet, and remember it so the next launch draws the rail right. */
export function setHasFleet(on: boolean): void {
  if (useStore.getState().hasFleet !== on) useStore.setState({ hasFleet: on });
  try { globalThis.localStorage?.setItem(HAS_FLEET_KEY, on ? '1' : '0'); } catch { /* storage blocked: asked again next launch */ }
}

/**
 * Whether a nav destination is reachable. Experimental views need their flag
 * on; everything else is always available. Fleet is also on by itself while
 * the account has a fleet (`hasFleet`, kept by `useHasFleet` in fleet.ts).
 * Settings that haven't loaded yet
 * count as all-flags-off.
 */
export function viewEnabled(view: View, settings: AppSettings | null | undefined): boolean {
  if (!(EXPERIMENTAL_VIEWS as readonly string[]).includes(view)) return true;
  if (view === 'fleet' && useStore.getState().hasFleet) return true;
  return settings?.experimental?.[view as ExperimentalView] === true;
}

/**
 * Should the setup wizard open itself once settings load?
 *
 * `onboarding.completedAt` is unset on every install that predates the
 * wizard, so gating on the flag alone would ambush existing users with a
 * full-screen takeover on upgrade. A configured provider is the strongest
 * "setup already happened" signal we have, so the wizard auto-opens only on a
 * genuinely fresh install; everyone else can reach it from Settings → Replay
 * setup. Setup that was started and quit part way (`onboarding.step` is saved
 * as it goes, and cleared when it finishes) opens again on the same page, even
 * once a provider has been connected on the way. The built-in engine's entry doesn't count: nekkod saves it at every
 * launch, before this first read, so a fresh install always has it.
 */
export function shouldAutoOpenOnboarding(settings: AppSettings | null | undefined): boolean {
  if (!settings || settings.onboarding?.completedAt) return false;
  if (settings.onboarding?.step) return true;
  return !settings.providers?.some((p) => p.id !== ENGINE_PROVIDER_ID);
}

/** A hard-to-reach screen Settings > Developer can show: someone's first chat, or a computer with no local model yet. */
export type DevState = 'firstChat' | 'firstLocalModel';

/** A message routed into a chat's composer from another surface (editor comment, design note). */
export interface ComposerInbox {
  sessionId: string;
  text: string;
  /** true = send immediately ("Run now"); false = drop into the draft ("Add to prompt"). */
  run: boolean;
}

export interface ToastContext {
  at: number;
  providerId?: string;
  label?: string;
}

export interface Toast {
  id: string;
  kind: 'info' | 'error' | 'success';
  message: string;
  context?: ToastContext;
  /** How many times this same message arrived while it showed (absent means once). */
  count?: number;
  /** Dismissed and playing its exit; removed once that ends. */
  leaving?: boolean;
  /** A button on the toast, such as Undo (#2406). Its handler is kept outside the state. */
  action?: string;
}

/** Why a toast left: its action was used, it timed out, it was closed, or newer ones pushed it out. */
export type ToastEnd = 'action' | 'timeout' | 'dismissed' | 'overflow';

export interface ToastOptions {
  /** Optional metadata, kept separate from the message and refreshed on a repeat. */
  context?: ToastContext;
  /** A button on the toast. Pressing it runs `run`, then the toast leaves with reason `action`. */
  action?: { label: string; run: () => void };
  /**
   * Called once when the toast leaves, with why. A removal that offers Undo does its real work
   * here unless the reason is `action`, so Undo only has to cancel a wait.
   */
  onEnd?: (reason: ToastEnd) => void;
}

/**
 * One workspace: a named arrangement of windows you switch to as a whole.
 *
 * Each card in the left sidebar is one of these. A workspace is opened around
 * something — usually the chat that started the work — and grows whatever
 * windows that work needs: the file the agent touched, a terminal, a browser, a
 * second agent. Its `root` is a split tree (see layout.ts), so every window in
 * it is on screen at once and switching workspaces swaps the whole arrangement
 * rather than one tab.
 */
export interface Workspace {
  id: string;
  /**
   * What the workspace is about, and what its sidebar card reports on. Kept
   * even if that window is closed, so a workspace never loses its identity
   * mid-session.
   */
  anchor: { kind: PaneKind; refId: string };
  root: WbNode | null;
  /** The window keyboard input and "open here" actions go to. */
  activePaneId: string | null;
}

const SETTINGS_ERROR = 'Could not load settings: ';
const PLAN_RAIL_KEY = 'nekko.planRail';
const PLAN_RAIL_SESSIONS_KEY = 'nekko.planRail.sessions';

function readPlanRailSessions(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PLAN_RAIL_SESSIONS_KEY) ?? '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'));
    }
  } catch { /* private mode or malformed preferences */ }
  return {};
}

/**
 * The rail's remembered state. On by default; the chat pane hides it anyway when
 * the pane it is in has no room, so this only records what you asked for.
 */
function readPlanRailOpen(): boolean {
  try {
    const saved = localStorage.getItem(PLAN_RAIL_KEY);
    if (saved != null) return saved === '1';
  } catch { /* private mode */ }
  return true;
}

export const LAST_FOLDER_KEY = 'nekko.lastPrimaryFolder';
export function readLastFolder(): string | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_FOLDER_KEY) ?? 'null');
    return typeof value === 'string' && value ? value : null;
  } catch { return null; }
}

// The open workspaces come back from the last run (see workspacePersist.ts).
// Both id counters restart at zero each launch, so they skip past every id
// the restored layout already uses.
const restored = loadLayout(typeof window === 'undefined' ? undefined : window.localStorage);
let wsSeq = maxIdSeq(restored.workspaces);
reserveIdSeq(wsSeq);
const newWorkspaceId = () => `ws_${(++wsSeq).toString(36)}`;
/** Makes toast ids unique even when several arrive in the same millisecond. */
let toastSeq = 0;
/** Pending auto-dismiss timers by toast id, so a repeated message can restart its own. */
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Each action toast's handlers, by id; they do not belong in the store's state. */
const toastHandlers = new Map<string, ToastOptions>();

export interface UiState {
  archiveTipSessionId: string | null;
  /** Open the Automations page on System automations (Next up's What I did asks). */
  systemAutomationsFocus: boolean;
  /** A workflow run to show when the Workflows view opens (a notification click). */
  ciRunnersFocus: boolean;
  workflowFocus: { workflowId: string; runId: string; edit?: boolean } | null;
  /** A memory note's title to open when the Memory view shows (a chat's memory card). */
  memoryFocus: string | null;
  settings: AppSettings | null;
  view: View;
  /**
   * Every chat, without transcripts (see SessionSummary). A chat pane fetches
   * its own transcript through the session cache.
   */
  sessions: SessionSummary[];
  /** The chat list has arrived at least once: until then an empty list means "not here yet", not "none". */
  sessionsLoaded: boolean;
  sessionCtxEstimate: Record<string, number>;
  setSessionCtxEstimate: (sessionId: string, tokens: number | null) => void;
  activeSessionId: string | null;
  providers: ProviderConfig[];
  models: ModelInfo[];
  activeProviderId: string | null;
  activeModelId: string | null;
  contextPanelOpen: boolean;
  /** Legacy saved default for chats without an individual plan-panel choice. */
  planRailOpen: boolean;
  /** Individual visibility choices, preserved across wall/focus layout changes. */
  planRailOpenBySession: Record<string, boolean>;
  /** Whether the first-run setup wizard is showing over the app. */
  onboardingOpen: boolean;
  /** Bumped by each replay, so setup remounts at the chosen page even when it is already open. */
  onboardingRun: number;
  /** A state Settings > Developer is showing. Never saved; Restore or a reload ends it. */
  devState: DevState | null;
  /** True after the first settings load has finished. */
  settingsLoaded: boolean;
  /** The signed-in account owns or belongs to a fleet (an organization). Remembered between launches. */
  hasFleet: boolean;
  /** True once the first load can say whether a provider is set up. Until then an empty `providers` means unknown, not none. */
  providersLoaded: boolean;
  settingsError: string | null;
  mascotMood: MascotMood;
  toasts: Toast[];
  /**
   * The one-time offer to keep repositories in the folder that already holds
   * the user's (`suggested`), shown in the chat a folder was just added to.
   */
  repoFolderOffer: { sessionId: string; suggested: string } | null;
  setRepoFolderOffer: (offer: { sessionId: string; suggested: string } | null) => void;
  paletteOpen: boolean;
  /**
   * The project folder new work is filed under. Named for the folder, not for
   * the workspaces below it: `settings.workspaces` is the folder list the rest
   * of the app has always called projects in the UI, and a `Workspace` here is
   * the arrangement of windows on screen.
   */
  activeProjectId: string | null;

  /**
   * Where the chat's full monitoring section sits on screen (null when it isn't
   * mounted). The floating monitor chip reads this so it can fly into the
   * section instead of covering it.
   */
  monitorDockRect: { x: number; y: number; w: number; h: number } | null;
  setMonitorDockRect: (r: { x: number; y: number; w: number; h: number } | null) => void;

  /**
   * A loaded local model whose settings were asked for from outside Nekko
   * Server (the Local models panel, the chat's model dock). The resident list
   * opens that model's drawer, scrolls to it, and clears the request.
   */
  localModelFocus: string | null;
  /** Go to Model Server with this resident model's settings open. */
  openLocalModelSettings: (modelId: string) => void;
  clearLocalModelFocus: () => void;

  // Workspaces: one split layout of windows each, plus the live terminals they
  // can show.
  terminals: TerminalInfo[];
  workspaces: Workspace[];
  activeWorkspaceId: string | null;

  /** Pending message to hand a chat's composer (set by editor comments / design notes). */
  composerInbox: ComposerInbox | null;

  /**
   * The Hypergate daemon on this machine: `undefined` while we're still
   * probing, `null` when nothing is listening.
   *
   * Kept in the store rather than in Settings' local state because the pairing
   * is app-wide: the sidebar offers the tab, the command palette connects, and
   * an `nekko-agent://` deep link can arrive with no view mounted at all.
   */
  hypergate: HypergateInfo | null | undefined;
  /** Re-probe for the daemon. Cheap and side-effect free; safe to call on a timer. */
  refreshHypergate: (port?: number) => Promise<void>;
  /**
   * Connect this install to Hypergate and open its tab: one path for the
   * Settings button, the command palette, and the deep link Hypergate itself
   * fires. Resolves false when no daemon answered.
   */
  connectHypergate: (port?: number) => Promise<boolean>;

  /** Live PR state per chat (PRs referenced in its transcript), for cards + badges. */
  prsBySession: Record<string, PrInfo[]>;
  /** Fetch a chat's PRs (gh/API, host-cached) and stash them for cards + badges. */
  refreshSessionPrs: (sessionId: string, force?: boolean) => Promise<void>;
  /** [`refreshSessionPrs`] for several chats: one request for this computer's chats, one each for another computer's. */
  refreshSessionPrsMany: (sessionIds: string[], force?: boolean) => Promise<void>;
  /** Open a PR's diff as a window in the active workspace. */
  openPrPane: (url: string) => void;

  /** Marketplace installs (all targets), plus the runnable skills: Nekko Agent installs and imported ones. */
  installedSkills: InstalledSkillRecord[];
  installedSkillDefs: SkillDef[];
  /** Agent Skills found in other tools' folders (Claude Code, Codex, Gemini CLI, .agents); also merged into installedSkillDefs. */
  externalSkillDefs: SkillDef[];
  refreshSkills: () => Promise<void>;

  /** The skills armed in each chat's composer (highlighted pills, all run on send), in the order added. */
  activeSkillsBySession: Record<string, SkillDef[]>;
  /** Replace a chat's armed skills; none clears them. */
  setActiveSkills: (sessionId: string, skills: SkillDef[]) => void;
  /** Arm one more skill; one already armed (same name) stays where it is. */
  addActiveSkill: (sessionId: string, skill: SkillDef) => void;
  removeActiveSkill: (sessionId: string, name: string) => void;
  /** The tab the Skills page opens on (Saved prompts live there, beside the skills). */
  skillsTab: SkillsTab;
  /** Which section the Plugins page shows (#5461): a group of plugins, or everything. */
  pluginSection: PluginSection;
  setPluginSection: (section: PluginSection) => void;
  /** Go to the Plugins page, on one section; `installed` opens All on what is installed. Works with Plugins off the side bar too. */
  openPlugins: (section?: PluginSection | 'installed') => void;
  /** All opens on what is installed: set by `openPlugins`, until another section is picked. */
  pluginsInstalled: boolean;
  /** Go to the Skills page, on one of its tabs. */
  openSkillsPage: (tab?: SkillsTab) => void;

  /**
   * What's typed but unsent in each chat's composer. The pane owns the text;
   * this mirror exists so the Context Inspector on the right can count the
   * draft's tokens while you type (the host's context bundle only knows about
   * sent messages).
   */
  draftBySession: Record<string, string>;
  setSessionDraft: (sessionId: string, text: string) => void;

  setActiveProject: (id: string | null) => void;
  /** Shows a toast and returns its id. A toast with an action never folds into another. */
  pushToast: (kind: Toast['kind'], message: string, options?: ToastOptions) => string;
  dismissToast: (id: string, reason?: ToastEnd) => void;
  /** Runs a toast's action, then dismisses it with reason `action`. */
  runToastAction: (id: string) => void;
  setPaletteOpen: (open: boolean) => void;
  chatFinderOpen: boolean;
  newChat: (workspaceId?: string) => Promise<void>;
  /** A new Image chat on this image model, starting from its family's tuned steps and CFG. */
  newImageChat: (modelId?: string, defaults?: { steps: number; cfgScale: number }) => Promise<void>;
  setMascotMood: (m: MascotMood) => void;
  setView: (v: View) => void;
  /** A plugin's page open in the main area instead of a view (`main` slot, #4336); null: the view. */
  pluginPage: string | null;
  setPluginPage: (id: string | null) => void;
  setOnboardingOpen: (open: boolean) => void;
  /** Open setup again at `step`, keeping the theme and the accepted Terms. */
  replayOnboarding: (step?: string) => Promise<void>;
  setDevState: (state: DevState | null) => void;
  refreshSettings: (autoOpenOnboarding?: boolean) => Promise<void>;
  refreshSessions: () => Promise<void>;
  /** Computers this one is connected to. Empty for almost everyone: nothing below reads it then. */
  computers: ComputerStatus[];
  computerCatalogs: Record<string, ComputerCatalog>;
  /** The favorites and default model of each computer on this account, as its own settings have them. */
  computerChoices: Record<string, ModelChoices>;
  /** The computer the Models page shows in its local section; null is this one. */
  modelsComputer: string | null;
  /** Open the Models page on a connected computer's models. */
  openComputerModels: (id: string) => void;
  refreshComputers: () => Promise<void>;
  setActiveSession: (id: string | null) => void;
  refreshProviders: () => Promise<void>;
  selectProvider: (id: string) => Promise<void>;
  /** Re-list a provider's models after a background catalog refresh. */
  reloadModels: (providerId: string) => Promise<void>;
  selectModel: (id: string) => void;
  rememberModel: (providerId: string, modelId: string) => void;
  toggleContextPanel: () => void;
  setPlanRail: (sessionId: string, open: boolean) => void;
  applyTheme: () => void;
  /** Themes from the Style plugins that are on (#4327), re-read from the engine; bumps `pluginThemes`. */
  loadPluginThemes: () => Promise<void>;
  /** The saved prompts the plugins that are on bring, for the composer's menus (#5463). */
  pluginPrompts: PluginPrompt[];
  /** How many times the plugin themes were loaded, so the picker re-renders. */
  pluginThemes: number;
  /** Whether the engine has answered `pluginContributions` at least once this session (#5015). */
  pluginThemesReady: boolean;
  /** Plugins' panels, monitors and commands from the surface registry (`plugins:surfaces`, #4332). */
  pluginSurfaces: SurfaceEntry[];
  /** Rises when a language's texts arrive, so the pages that show them draw again (`texts.ts`). */
  textsVersion: number;
  /** Rises when the plugins' languages change (`languagePacks.ts`, #5467). */
  packsVersion: number;
  /** Reads the languages the plugins that are on bring. */
  loadLanguagePacks: () => Promise<void>;
  /** Each plugin's content hash, so its open panels load again when it changes (`plugin dev`, #4342). */
  pluginContent: Record<string, string>;
  /** The permissions each plugin that is on was granted at install, by plugin id (#4333). */
  pluginGrants: Record<string, string[]>;
  loadPluginSurfaces: () => Promise<void>;
  /** The preset whose colours `applyTheme` applied: System resolves to Nekko Dark or Lilac. */
  resolvedPreset: string | undefined;
  /** Settings > Style: the user's fonts folder and the families loaded from it. */
  customFonts: { dir: string; families: string[] } | null;
  loadCustomFonts: () => Promise<void>;

  refreshTerminals: () => Promise<void>;
  newTerminal: (workspaceId?: string, shell?: string) => Promise<void>;
  newTerminalWorkspace: (workspaceId?: string, shell?: string) => Promise<void>;
  /** The "What works with a Claude plan?" sheet (components/claude/ClaudeAgent.tsx). */
  claudePlanSheet: boolean;
  setClaudePlanSheet: (open: boolean) => void;
  /** A provider kind the Models page should open Add provider on (a notice's action), consumed once. */
  /** `gemini`: the Gemini card (a Google AI plan or an AI Studio key), which has no provider kind of its own. */
  addProviderKind: ProviderKind | 'gemini' | null;
  openAddProvider: (kind: ProviderKind | 'gemini') => void;
  /** A section of the Models page to scroll to once it shows, consumed once. */
  modelsJump: string | null;
  openModelsSection: (section: string) => void;
  clearModelsJump: () => void;
  /** Open a Nekko terminal running the user's `claude`, where they sign in with /login. */
  /** A Nekko terminal running `claude` to sign in, on `account`'s folder when one is named. */
  openClaudeCodeSignIn: (account?: string) => Promise<void>;
  /**
   * A visible Nekko terminal that runs `command` (an agent app's install or the app itself), on a
   * click only. `agentEnv` points the app at the Model Server on that terminal alone.
   */
  runInNekkoTerminal: (run: { title: string; command: string; workspaceId?: string; cwd?: string; agentEnv?: { vars: Record<string, string>; model?: string } }) => Promise<boolean>;
  openChatPane: (sessionId: string) => void;
  openTerminalPane: (terminalId: string) => void;
  openFilePane: (path: string, sessionId?: string) => void;
  openBrowserPane: (url?: string) => void;
  /** Open (or focus) the Hypergate manager as a tab in this window. */
  /** Open (or focus) the Hypergate manager; `hash` points it at a section, e.g. `#credentials/npm`. */
  openHypergatePane: (hash?: string) => void;
  /** Route text to a chat's composer, Add to prompt (run=false) or Run now (run=true). */
  sendToChat: (text: string, run: boolean) => Promise<void>;
  /**
   * Arm a skill as the usage chip in the active chat's composer (opening or
   * creating a chat first), exactly as picking it from the `/` menu does. The
   * draft is left alone. A goal skill has no chip, so it goes through
   * `sendToChat` as `/goal ` text like before.
   */
  attachSkillToChat: (skill: SkillDef) => Promise<void>;
  /** Open the diff/approve review for a session's changed files. */
  openDiffPane: (sessionId: string) => void;
  /**
   * Give a chat a companion window (Changes, Browser or Files) in its own
   * workspace, where the Agent board shows it under the chat's window.
   * Unlike the open*Pane actions this stays on the current view. Returns false
   * when the chat's workspace has no room left to split.
   */
  openCompanion: (sessionId: string, kind: 'diff' | 'browser' | 'files') => boolean;

  /** Switch to a workspace (and to the chat it is about). */
  setActiveWorkspace: (id: string) => void;
  /** Close a whole workspace and every window in it. */
  closeWorkspace: (id: string) => void;
  /**
   * Archive the chat a workspace is about and close the workspace. The chat
   * keeps its transcript and can be read or restored from the Archived list
   * until the retention window runs out. A terminal workspace just closes.
   */
  archiveWorkspace: (id: string) => Promise<void>;
  /** Archive one chat by id (and close any workspace showing it). A draft chat is deleted instead. */
  archiveChat: (sessionId: string, onlyIfIdle?: boolean) => Promise<void>;
  /**
   * Delete a draft chat: without asking when its composer is empty too, since
   * nothing is lost, and with the usual confirmation when unsent text is waiting.
   */
  discardDraftChat: (sessionId: string) => Promise<void>;
  /**
   * Archive agents idle past Settings → Archive idle agents after (default
   * a month). Returns how many it archived. Quiet: one toast for the batch.
   */
  autoArchiveIdle: (now?: number) => Promise<number>;
  /**
   * Delete chats nobody touched (see emptyChats.ts): `only` limits it to chats just closed,
   * `staleOnly` leaves recent ones (a leftover sweep). Never one that is open, has a composer
   * draft, or is running. Returns how many it deleted.
   */
  sweepEmptyChats: (opts?: { only?: ReadonlySet<string>; staleOnly?: boolean }) => Promise<number>;
  /** Bring an archived chat back to the workspace list and, unless `open` is false (a batch restore), open it. */
  restoreChat: (sessionId: string, open?: boolean) => Promise<void>;
  /** Delete an archived chat for good. */
  deleteChatForever: (sessionId: string, confirmed?: boolean) => Promise<void>;
  /**
   * A chat the Agents wall should show in its Focused layout the next time it
   * mounts (the Artifacts tab's "Open chat"). Consumed once by the wall.
   */
  focusRequest: { sessionId: string; keepLayout?: boolean; replaces?: string } | null;
  /**
   * Go to the Agents wall with this chat as the selected window: Focused, or
   * with `keepLayout` added to the current layout (a chat just created).
   */
  /** `replaces`: the chat whose window this one takes over in place. */
  focusChatOnWall: (sessionId: string, opts?: { keepLayout?: boolean; replaces?: string }) => void;
  /** Next up the Agents wall should open on, once (a reminder's notification opens To-dos). */
  nextUpRequest: { tab: 'todos' } | null;
  openNextUp: (tab: 'todos') => void;
  /**
   * A file a chat asked Library to open full screen (a design card's "Open in
   * Library"), with the chat it came from. Consumed once by Library.
   */
  libraryRequest: { path: string; sessionId?: string } | null;
  /** Go to Library with this file open full screen. */
  openInLibrary: (path: string, sessionId?: string) => void;
  /** A share link being opened in Library (#4720): what the loader card over Library shows. */
  sharedOpening: SharedOpening | null;
  /** The copies kept of files shared with you, Library's Shared with you files (#4728). */
  sharedCopies: SharedCopy[];
  /** Read the kept copies again: after a link opens, a newer version is kept, or one is removed. */
  loadSharedCopies: () => Promise<void>;
  /** Bring a chat just created into focus: its Chat tab, or its window on the wall. */
  showNewChat: (sessionId: string) => void;
  /**
   * Text and images to drop into a chat's composer when it next mounts (Copy
   * to composer, Split to a new chat). Consumed once by that chat's pane.
   */
  composerSeed: { sessionId: string; text: string; images: string[] } | null;
  seedComposer: (sessionId: string, text: string, images: string[]) => void;
  /**
   * Text a chat's Find-in-chat bar opens with the next time that chat shows
   * its transcript (Search chats opening a message match). Consumed once.
   */
  findSeed: { sessionId: string; query: string } | null;
  /**
   * Start a new chat holding this chat's conversation up to (not including)
   * `beforeMessageId`, with that message's text and images waiting in its
   * composer. "Split here" from a message.
   */
  splitChat: (sessionId: string, beforeMessageId: string) => Promise<void>;
  /** Put a new window on one side of an existing one. */
  splitPane: (paneId: string, dir: Direction, kind: PaneKind, refId?: string) => void;
  /** Start a chat and put it beside an existing window, in the same workspace. */
  newChatInPane: (paneId: string, dir: Direction) => Promise<void>;
  continuePrStack: (sessionId: string, url: string) => Promise<void>;
  /** Start a terminal and put it beside an existing window, in the same workspace. */
  newTerminalInPane: (paneId: string, dir: Direction) => Promise<void>;
  /** Point an open window at something else (an explorer at another folder). */
  retargetPane: (paneId: string, refId: string) => void;
  /** Show chat `toId` wherever chat `fromId` is open (windows, workspace anchors), with its draft. */
  swapChat: (fromId: string, toId: string) => void;
  /** Drag a window onto a side of another one, anywhere in the same workspace. */
  movePane: (paneId: string, targetPaneId: string, dir: Direction) => void;
  /** Trade two windows' places, leaving the workspace's shape alone. */
  swapPanes: (paneId: string, targetPaneId: string) => void;
  closePane: (paneId: string) => void;
  setActivePane: (paneId: string) => void;
  /** Drag the divider at `index` inside a split (fraction of the split, from its start). */
  resizePanes: (splitId: string, index: number, fraction: number) => void;
  /** Whether `paneId` can still grow that way inside the 8×8 ceiling. */
  canSplitPane: (paneId: string, dir: Direction) => boolean;

  // Sidebar drag-and-drop: persist project order and per-project item order.
  reorderWorkspaces: (orderedIds: string[]) => Promise<void>;
  layoutChats: (targetWorkspaceId: string | undefined, orderedIds: string[], moveId: string | null) => Promise<void>;
  layoutTerminals: (targetWorkspaceId: string | undefined, orderedIds: string[], moveId: string | null) => Promise<void>;
}

/** Where a window already showing this thing lives, across every workspace. */
function locatePane(
  workspaces: Workspace[],
  kind: PaneKind,
  refId: string,
): { workspaceId: string; paneId: string } | null {
  for (const w of workspaces) {
    const p = findPaneByRef(w.root, kind, refId);
    if (p) return { workspaceId: w.id, paneId: p.id };
  }
  return null;
}

/**
 * Bring an already-open window to the front of its workspace. Focusing a chat
 * also makes it the session the rest of the app reports on, so the context
 * panel and the sidebar card follow what you just clicked.
 */
function focusPane(s: UiState, workspaceId: string, paneId: string): Partial<UiState> {
  const workspace = s.workspaces.find((w) => w.id === workspaceId);
  const pane = findPane(workspace?.root ?? null, paneId);
  return {
    view: 'command' as View,
    activeWorkspaceId: workspaceId,
    // Returning to the workspace's selected pane changes visibility, not layout.
    workspaces: workspace?.activePaneId === paneId ? s.workspaces
      : s.workspaces.map((w) => (w.id === workspaceId ? { ...w, activePaneId: paneId } : w)),
    activeSessionId: pane?.kind === 'chat' ? pane.refId : s.activeSessionId,
  };
}

/**
 * Open a window in the workspace you are looking at, beside the one you are
 * looking at — the same place a tab used to appear, except the chat stays on
 * screen next to it. With no workspace open yet the window becomes one of its
 * own, so an action from the Agent board or a deep link always lands
 * somewhere.
 */
function openInActive(s: UiState, pane: WbPane): Partial<UiState> {
  const active = s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? s.workspaces[0];
  if (!active?.root) return addWorkspace(s, pane);
  // Beside the focused window when that is a chat, otherwise beside the chat
  // the workspace is about: a file opened out of a run shouldn't land inside
  // whatever browser you last clicked on.
  const target =
    active.activePaneId ??
    findPaneByRef(active.root, active.anchor.kind, active.anchor.refId)?.id ??
    null;
  if (!target) return {};
  const dir: Direction = canSplit(active.root, target, 'right') ? 'right' : 'down';
  return {
    view: 'command' as View,
    activeWorkspaceId: active.id,
    workspaces: s.workspaces.map((w) =>
      w.id === active.id
        ? { ...w, root: splitInTree(w.root, target, dir, pane, openingShare(pane.kind)), activePaneId: pane.id }
        : w,
    ),
  };
}

/**
 * The project folder the workspace holding this window is about, read off its
 * anchor. Used so work added inside a workspace inherits its project instead of
 * whichever one happens to be selected globally.
 */
function projectOfPane(s: UiState, paneId: string): string | undefined {
  const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
  if (!ws) return undefined;
  if (ws.anchor.kind === 'chat') return s.sessions.find((x) => x.id === ws.anchor.refId)?.workspaceId;
  if (ws.anchor.kind === 'terminal') return s.terminals.find((t) => t.id === ws.anchor.refId)?.workspaceId;
  return undefined;
}

/**
 * The chat a pane works for: the pane itself when it is a chat, otherwise the
 * chat its workspace was started from. A terminal opened beside a chat should
 * land in that chat's own worktree rather than the shared project checkout.
 */
function chatOfPane(s: UiState, paneId: string): string | undefined {
  const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
  if (!ws) return undefined;
  const pane = allPanes(ws.root).find((p) => p.id === paneId);
  if (pane?.kind === 'chat') return pane.refId;
  return ws.anchor.kind === 'chat' ? ws.anchor.refId : undefined;
}

/** Start a new workspace around one window and switch to it. */
function addWorkspace(s: UiState, pane: WbPane): Partial<UiState> {
  const created: Workspace = {
    id: newWorkspaceId(),
    anchor: { kind: pane.kind, refId: pane.refId },
    root: pane,
    activePaneId: pane.id,
  };
  return {
    view: 'command' as View,
    workspaces: [...s.workspaces, created],
    activeWorkspaceId: created.id,
    activeSessionId: pane.kind === 'chat' ? pane.refId : s.activeSessionId,
  };
}

/** Rewrite one workspace's tree, dropping it entirely once it holds nothing. */
function updateWorkspace(s: UiState, id: string, fn: (w: Workspace) => Workspace): Partial<UiState> {
  let changed = false;
  const mapped = s.workspaces.map((w) => {
    if (w.id !== id) return w;
    const next = fn(w);
    if (next !== w) changed = true;
    return next;
  });
  // Nothing moved: keep the same array so every wall window subscribed to
  // `workspaces` does not re-render (and re-measure) for a no-op.
  if (!changed) return {};
  const workspaces = mapped.filter((w) => w.root !== null);
  return {
    workspaces,
    activeWorkspaceId: workspaces.some((w) => w.id === s.activeWorkspaceId)
      ? s.activeWorkspaceId
      : workspaces[workspaces.length - 1]?.id ?? null,
  };
}

/** Target the active chat, creating one if there isn't a usable session, and show it. */
async function openUsableChat(get: () => UiState, set: (p: Partial<UiState>) => void): Promise<string> {
  let sid = get().activeSessionId;
  if (!sid || !get().sessions.some((s) => s.id === sid)) {
    const s = await createChat(get());
    await get().refreshSessions();
    sid = s.id;
    set({ activeSessionId: sid });
  }
  set({ view: 'command' });
  get().openChatPane(sid);
  return sid;
}

/**
 * Chats this window created, by the session-list request count at the time.
 * A list request issued before (or as) the chat was created can answer
 * without it; `refreshSessions` keeps such a chat until a list includes it.
 */
let sessionListSeq = 0;
const createdAtSeq = new Map<string, number>();

/**
 * Let go of the message box before a new chat replaces the one it belongs to.
 * Removing the focused box made the browser move focus and re-lay out the
 * whole window in the middle of that change: about a quarter of the pause when
 * a new chat opened from the keyboard. The new chat's box takes focus once it
 * shows.
 */
function releaseComposerFocus(): void {
  if (typeof document === 'undefined' || typeof HTMLElement !== 'function') return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('.composer, .composer-drawer')) active.blur();
}

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Put a chat the host just created at the top of the list, safe from a stale in-flight refresh. */
export function addCreatedSession(s: Session): void {
  createdAtSeq.set(s.id, sessionListSeq);
  useStore.setState((state) => ({ sessions: [summarizeSessionWithReplyFollowUps(s), ...state.sessions.filter((x) => x.id !== s.id)] }));
}

/** Every chat shown in a window or pane of the layout. */
export function openChatIds(workspaces: ReadonlyArray<{ anchor: { kind: string; refId: string }; root: Parameters<typeof allPanes>[0] }>): Set<string> {
  const ids = new Set<string>();
  for (const w of workspaces) {
    if (w.anchor.kind === 'chat') ids.add(w.anchor.refId);
    for (const p of allPanes(w.root)) if (p.kind === 'chat') ids.add(p.refId);
  }
  return ids;
}

// Reserve the first-archive tip while its persistent seen flag is being saved.
let archiveTipPending = false;

/** The faces loaded from the fonts folder, dropped on the next reload. */
const loadedFontFaces: FontFace[] = [];

/** Settings > Style's interface scale, in percent: 100 unless a sane number was saved. */
export const textScaleOf = (v: number | undefined): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(150, Math.max(80, Math.round(v))) : 100;

/**
 * The new session list, reusing the previous objects where nothing changed.
 * A summary is the same chat when `id` and `updatedAt` match (the daemon bumps
 * `updatedAt` on every write), so it keeps its identity and subscribers that
 * select one chat, or a filtered few, do not re-render when another chat
 * finishes. When every entry is reused, in order, the previous array is
 * returned as is.
 */
export function reuseSessions(prev: SessionSummary[], next: SessionSummary[]): SessionSummary[] {
  if (!prev.length) return next;
  const before = new Map(prev.map((x) => [x.id, x]));
  let same = prev.length === next.length;
  const merged = next.map((n, i) => {
    const old = before.get(n.id);
    const reused = old && old.updatedAt === n.updatedAt && shallowSame(old, n) ? old : n;
    if (reused !== prev[i]) same = false;
    return reused;
  });
  return same ? prev : merged;
}

function shallowSame(a: SessionSummary, b: SessionSummary): boolean {
  const ak = Object.keys(a) as (keyof SessionSummary)[];
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** First-load retry for settings while the Nekko service starts (see refreshSettings). */
let settingsRetry: ReturnType<typeof setTimeout> | null = null;
let settingsRetries = 0;

/**
 * Another computer's provider as its list gives it out has no `auth` or token
 * reference. ChatGPT is always a plan, so it says so here, its id standing in
 * for the reference (limits read by it, see `limitsKeyFor`).
 */
const asSubscription = (p: ProviderConfig): ProviderConfig =>
  p.kind === 'chatgpt' && !p.tokenKey ? { ...p, auth: 'subscription', tokenKey: p.id } : p;

export const useStore = create<UiState>((set, get) => ({
  archiveTipSessionId: null,
  ciRunnersFocus: false,
  systemAutomationsFocus: false,
  workflowFocus: null,
  memoryFocus: null,
  settings: null,
  view: 'command',
  sessions: [],
  sessionsLoaded: false,
  sessionCtxEstimate: {},
  setSessionCtxEstimate: (sessionId, tokens) => set((state) => {
    if (tokens == null) {
      if (!(sessionId in state.sessionCtxEstimate)) return state;
      const next = { ...state.sessionCtxEstimate };
      delete next[sessionId];
      return { sessionCtxEstimate: next };
    }
    return state.sessionCtxEstimate[sessionId] === tokens
      ? state
      : { sessionCtxEstimate: { ...state.sessionCtxEstimate, [sessionId]: tokens } };
  }),
  activeSessionId: null,
  providers: [],
  computers: [],
  computerCatalogs: {},
  computerChoices: {},
  modelsComputer: null,
  openComputerModels: (id) => set((s) => (viewEnabled('modelserver', s.settings) ? { view: 'modelserver', modelsComputer: id } : {})),
  models: [],
  activeProviderId: null,
  activeModelId: null,
  // Default the context panel closed on small screens (phones).
  contextPanelOpen: typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  planRailOpen: readPlanRailOpen(),
  planRailOpenBySession: readPlanRailSessions(),
  onboardingOpen: false,
  onboardingRun: 0,
  devState: null,
  settingsLoaded: false,
  hasFleet: readHasFleet(),
  providersLoaded: false,
  settingsError: null,
  mascotMood: 'waving',
  toasts: [],
  repoFolderOffer: null,
  setRepoFolderOffer: (offer) => set({ repoFolderOffer: offer }),
  claudePlanSheet: false,
  addProviderKind: null,
  modelsJump: null,
  paletteOpen: false,
  activeProjectId: readLastFolder(),
  terminals: [],
  workspaces: restored.workspaces,
  activeWorkspaceId: restored.activeWorkspaceId,
  prsBySession: {},
  composerInbox: null,
  focusRequest: null,
  composerSeed: null,
  findSeed: null,

  focusChatOnWall: (sessionId, opts) => set({ focusRequest: { sessionId, keepLayout: opts?.keepLayout, replaces: opts?.replaces }, view: 'command' }),
  nextUpRequest: null,
  openNextUp: (tab) => set({ nextUpRequest: { tab }, view: 'command' }),
  libraryRequest: null,
  sharedOpening: null,
  sharedCopies: [],
  loadSharedCopies: async () => {
    const list = await window.nekko?.listSharedCopies?.().catch(() => null);
    if (list) set({ sharedCopies: list });
  },
  openInLibrary: (path, sessionId) => set({ libraryRequest: { path, sessionId }, view: 'artifacts' }),
  showNewChat: (sessionId) => {
    releaseComposerFocus();
    // The wall is where chats live: a new chat must be the selected window
    // there, not one auto-added behind the current one.
    set({ activeSessionId: sessionId });
    get().focusChatOnWall(sessionId, { keepLayout: true });
  },

  setActiveProject: (id) => {
    try { localStorage.setItem(LAST_FOLDER_KEY, JSON.stringify(id)); } catch { /* private mode */ }
    set({ activeProjectId: id });
  },
  pushToast: (kind, message, options) => {
    // The same message again folds into the one already showing: it moves to
    // the newest spot with a count instead of stacking a copy. A toast with its
    // own action or end handler stands alone: each one undoes its own change.
    const own = !!(options?.action || options?.onEnd);
    const context = options?.context;
    const same = own ? undefined : get().toasts.find((t) =>
      t.kind === kind && t.message === message && !t.leaving && !toastHandlers.has(t.id)
      && !!t.context === !!context && t.context?.providerId === context?.providerId);
    const id = same?.id ?? `t_${Date.now().toString(36)}_${(toastSeq++).toString(36)}`;
    const toast: Toast = {
      id, kind, message,
      ...(context ? { context } : {}),
      ...(same ? { count: (same.count ?? 1) + 1 } : {}),
      ...(options?.action ? { action: options.action.label } : {}),
    };
    if (own) toastHandlers.set(id, options!);
    set((s) => ({ toasts: [...s.toasts.filter((t) => t.id !== id), toast] }));
    // At most a few on screen: older ones leave as a new one arrives.
    for (const old of overflowToasts(get().toasts)) get().dismissToast(old, 'overflow');
    if (autoDismisses(kind)) {
      // A repeat restarts the timeout, so it stays 5 s from the latest arrival.
      clearTimeout(toastTimers.get(id));
      toastTimers.set(id, setTimeout(() => { toastTimers.delete(id); get().dismissToast(id, 'timeout'); }, TOAST_MS));
    }
    return id;
  },
  dismissToast: (id, reason = 'dismissed') => {
    if (!get().toasts.some((t) => t.id === id && !t.leaving)) return;
    clearTimeout(toastTimers.get(id));
    toastTimers.delete(id);
    // Mark it leaving so it plays its exit, then drop it.
    set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)) }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), TOAST_EXIT_MS);
    // Exactly once, whatever ended it.
    const handlers = toastHandlers.get(id);
    toastHandlers.delete(id);
    handlers?.onEnd?.(reason);
  },
  runToastAction: (id) => {
    const handlers = toastHandlers.get(id);
    if (!handlers?.action || !get().toasts.some((t) => t.id === id && !t.leaving)) return;
    handlers.action.run();
    get().dismissToast(id, 'action');
  },
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  monitorDockRect: null,
  setMonitorDockRect: (r) =>
    set((s) => {
      const p = s.monitorDockRect;
      // The dock reports on every resize; skip no-op writes so the chip's warp
      // transform isn't recomputed for nothing.
      if (p === r || (p && r && p.x === r.x && p.y === r.y && p.w === r.w && p.h === r.h)) return s;
      return { monitorDockRect: r };
    }),
  localModelFocus: null,
  openLocalModelSettings: (modelId) =>
    set((s) => (viewEnabled('modelserver', s.settings) ? { view: 'modelserver', localModelFocus: modelId } : { view: 'command' })),
  clearLocalModelFocus: () => set({ localModelFocus: null }),
  chatFinderOpen: false,
  newChat: async (workspaceId) => {
    // A provider can be slow or unavailable. Opening an editable chat never
    // needs its catalog; refresh it independently for the model picker.
    void get().refreshProviders().catch(() => {});
    const s = workspaceId ? await createChat(get(), workspaceId) : await startWithSetup(get());
    // The host already returned the full record: seed before opening the pane
    // so its first frame has the session and brain, without a round-trip.
    putCachedSession(s);
    addCreatedSession(s);
    get().showNewChat(s.id);
  },
  continuePrStack: async (sessionId, url) => {
    const s = await window.nekko.continuePrStack(sessionId, url);
    putCachedSession(s);
    addCreatedSession(s);
    get().showNewChat(s.id);
    get().pushToast('success', tx('New chat starts from this PR in its own worktree.'));
  },
  newImageChat: async (modelId, defaults) => {
    const created = await createChat(get());
    const s = (await window.nekko.setSessionOptions(created.id, {
      chatType: 'image',
      imageParams: { ...DEFAULT_IMAGE_CHAT_PARAMS, ...(defaultStartPatch(get().settings, 'image').imageParams ?? {}), ...(modelId ? { modelId } : {}), ...(defaults ?? {}) },
    })) ?? created;
    putCachedSession(s);
    addCreatedSession(s);
    get().showNewChat(s.id);
  },
  setMascotMood: (m) => set({ mascotMood: m }),
  // A destination that's been hidden can't be navigated to: land on the
  // Agent board instead of a dead end.
  // Any way into a page but `openSkillsPage` opens Skills on Installed: the tab a jump asked for is used once.
  // Skills and Connectors are sections of Plugins (#5461, #5464): going to one opens that page there.
  setView: (v) => set((s) => {
    const section: PluginSection = v === 'skills' || v === 'connectors' ? v : 'all';
    return { view: section !== 'all' ? 'plugins' : viewEnabled(v, s.settings) ? v : 'command', pluginPage: null, pluginSection: section, pluginsInstalled: false, skillsTab: 'library' };
  }),
  pluginPage: null,
  setPluginPage: (id) => set({ pluginPage: id }),
  setOnboardingOpen: (open) => set({ onboardingOpen: open }),
  setDevState: (devState) => set({ devState }),
  replayOnboarding: async (step) => {
    try {
      const settings = await window.nekko.updateSettings(replayPatch(get().settings?.onboarding, step));
      set((s) => ({ settings, settingsError: null, onboardingOpen: true, onboardingRun: s.onboardingRun + 1 }));
    } catch (e) { get().pushToast('error', (e as Error).message); }
  },

  refreshSettings: async (autoOpenOnboarding = true) => {
    set({ settingsError: null });
    try {
      const settings = await window.nekko.getSettings();
      if (!settings) throw new Error('Nekko service returned no settings.');
      // A second screen's window never opens the setup wizard; the main window does.
      // Only the first load decides: a later refresh after a saved step must not reopen setup mid-session.
      const firstLoad = !get().settings;
      const onboardingOpen = autoOpenOnboarding && firstLoad && !isScreenWindow ? shouldAutoOpenOnboarding(settings) : get().onboardingOpen;
      set({ settings, onboardingOpen, settingsLoaded: true, settingsError: null });
      settingsRetries = 0;
      for (const t of get().toasts) if (t.message.startsWith(SETTINGS_ERROR)) get().dismissToast(t.id);
      get().applyTheme();
      void get().loadCustomFonts();
      void get().loadPluginThemes();
      void get().loadPluginSurfaces();
      if (!get().activeProviderId && settings.defaultProviderId) {
        set({ activeProviderId: settings.defaultProviderId, activeModelId: settings.defaultModelId ?? null });
      }
      // Refreshing the folder list never chooses a folder for the user.
    } catch (e) {
      // Never leave the app on the loading gate: if settings can't be read,
      // unblock the UI and let surfaces fall back to their empty states.
      const settingsError = e instanceof Error ? e.message : 'Nekko service is unavailable.';
      set({ settingsLoaded: true, settingsError });
      const message = `${SETTINGS_ERROR}${settingsError}`;
      if (!get().toasts.some((t) => t.message === message && !t.leaving)) get().pushToast('error', message);
      get().applyTheme();
      // Nothing loaded yet (a first launch whose service is still starting):
      // keep trying, so setup still opens once the service answers instead of
      // leaving a new user in an empty app.
      if (!get().settings && !settingsRetry) {
        const wait = Math.min(1000 * 2 ** settingsRetries, 15_000);
        settingsRetries += 1;
        settingsRetry = setTimeout(() => {
          settingsRetry = null;
          void get().refreshSettings(autoOpenOnboarding);
        }, wait);
      }
    }
  },

  refreshComputers: async () => {
    const computers = (await window.nekko.listComputers()) ?? [];
    set({ computers });
    // shortcut: read once per run, so a provider added over there shows after a restart; refresh from Settings if that bites.
    for (const c of computers) {
      if (get().computerCatalogs[c.id]) continue;
      const catalog = await window.nekko.computerCatalog(c.id);
      if (catalog) set((s) => ({ computerCatalogs: { ...s.computerCatalogs, [c.id]: { ...catalog, providers: catalog.providers.map(asSubscription) } } }));
    }
  },

  refreshSessions: async () => {
    const asked = ++sessionListSeq;
    const listed = await window.nekko.listSessionSummaries(reviewMigration());
    // A chat created while this list was in flight may be missing from it (it
    // was read before the chat was written). Keep those, or the new window
    // vanishes until the next refresh brings it back.
    const ids = new Set(listed.map((x) => x.id));
    const kept = get().sessions.filter((x) => !ids.has(x.id) && (createdAtSeq.get(x.id) ?? -1) >= asked);
    for (const [id, seq] of createdAtSeq) if (ids.has(id) || seq < asked) createdAtSeq.delete(id);
    const sessions = reuseSessions(get().sessions, kept.length ? [...kept, ...listed] : listed);
    if (sessions !== get().sessions || !get().sessionsLoaded) set({ sessions, sessionsLoaded: true });
    // A restored layout can point at chats that were archived or deleted since
    // (another client, the retention purge). Drop those windows now that the
    // truth is known; terminals are pruned in refreshTerminals.
    const live = new Set(sessions.filter((x) => !x.archivedAt).map((x) => x.id));
    set((s) => {
      const workspaces = pruneLayout(s.workspaces, live, null, removePane);
      if (workspaces.length === s.workspaces.length && workspaces.every((w, i) => w === s.workspaces[i])) return s;
      return {
        workspaces,
        activeWorkspaceId: workspaces.some((w) => w.id === s.activeWorkspaceId) ? s.activeWorkspaceId : workspaces[workspaces.length - 1]?.id ?? null,
      };
    });
    // The default chat to report on is the newest live one: an archived chat
    // is read from the Archived list, never opened as a workspace by default.
    const firstLive = sessions.find((x) => !x.archivedAt);
    const current = get().activeSessionId;
    if ((!current || !live.has(current)) && firstLive ) set({ activeSessionId: firstLive.id });
  },

  installedSkills: [],
  installedSkillDefs: [],
  externalSkillDefs: [],
  refreshSkills: async () => {
    // Fetched independently: an older host without one of the channels keeps
    // whatever the other one returns, and a failure keeps the previous list.
    const [installed, external] = await Promise.allSettled([
      window.nekko.listInstalledSkills(),
      window.nekko.listExternalSkills(),
    ]);
    const installedSkills = installed.status === 'fulfilled' ? installed.value : get().installedSkills;
    const externalSkillDefs = external.status === 'fulfilled' ? external.value : get().externalSkillDefs;
    const marketDefs = installedSkills
      // One installed as a plugin comes with the external skills, while it is on (#5462).
      .filter((r) => normalizeInstallTarget(r.target) === 'nekko-agent' && !r.plugin)
      // Installs from outside the built-in catalog carry their own snapshot on the record.
      .map((r) => r.skill ?? getMarketSkill(r.skillId))
      .filter((m): m is NonNullable<typeof m> => !!m)
      .map(marketToSkillDef);
    set({ installedSkills, externalSkillDefs, installedSkillDefs: [...marketDefs, ...externalSkillDefs] });
  },

  activeSkillsBySession: {},
  setActiveSkills: (sessionId, skills) =>
    set((s) => ({ activeSkillsBySession: { ...s.activeSkillsBySession, [sessionId]: uniqueSkills(skills) } })),
  addActiveSkill: (sessionId, skill) =>
    set((s) => ({ activeSkillsBySession: { ...s.activeSkillsBySession, [sessionId]: uniqueSkills([...(s.activeSkillsBySession[sessionId] ?? []), skill]) } })),
  removeActiveSkill: (sessionId, name) =>
    set((s) => ({ activeSkillsBySession: { ...s.activeSkillsBySession, [sessionId]: (s.activeSkillsBySession[sessionId] ?? []).filter((k) => k.name !== name) } })),
  skillsTab: 'library',
  pluginSection: 'all',
  pluginsInstalled: false,
  setPluginSection: (pluginSection) => set({ pluginSection, pluginsInstalled: false, skillsTab: 'library' }),
  openPlugins: (to = 'all') => set({ view: 'plugins', pluginPage: null, pluginSection: to === 'installed' ? 'all' : to, pluginsInstalled: to === 'installed', skillsTab: 'library' }),
  openSkillsPage: (tab = 'library') => {
    get().setView('skills');
    set({ skillsTab: tab });
  },

  draftBySession: {},
  setSessionDraft: (sessionId, text) =>
    set((s) => (s.draftBySession[sessionId] === text
      ? s
      : { draftBySession: { ...s.draftBySession, [sessionId]: text } })),
  setActiveSession: (id) => set({ activeSessionId: id }),

  refreshProviders: async () => {
    try {
      const listed = await window.nekko.listProviders();
      // An unchanged list keeps its identity: every new chat asks for it, and a
      // fresh copy re-rendered the whole window just before the chat opened.
      const providers = sameJson(listed, get().providers) ? get().providers : listed;
      if (providers !== get().providers) set({ providers });
      // Known as soon as the list is, because the model list below can be a
      // network call to the provider. Only a local setup needs it to tell.
      if (!needsProviderSetup(providers, get().activeModelId)) set({ providersLoaded: true });
      const active = get().activeProviderId ?? providers[0]?.id ?? null;
      if (active) {
        set({ activeProviderId: active });
        // Always populate models for the active provider on startup, guards a
        // race where a saved default provider is already active and would
        // otherwise never have its model list fetched.
        if (get().models.length === 0) await get().selectProvider(active);
      }
    } finally {
      set({ providersLoaded: true });
    }
  },

  selectProvider: async (id) => {
    set({ activeProviderId: id, models: [] });
    const models = await window.nekko.listModels(id);
    // A slower catalog request must not overwrite a newer provider choice.
    if (get().activeProviderId !== id) return;
    set({ models });
    // Keep the current model if this provider serves it, otherwise leave it
    // unset: a chat then asks which model to use instead of inheriting a guess.
    // Picking the provider's first model (as this used to) is worse than asking,
    // because a local server lists more than chat models - LM Studio's first
    // entry is often `whisper-large-v3`, which can't answer a chat turn at all.
    if (!models.some((m) => m.id === get().activeModelId)) set({ activeModelId: null });
    // Loading or browsing a provider is not a model choice. Persist the pair
    // only in selectModel, otherwise the old default model can be associated
    // with an unrelated provider (including during startup).
  },

  reloadModels: async (providerId) => {
    if (get().activeProviderId !== providerId) return;
    const models = await window.nekko.listModels(providerId);
    // An empty list reads as a failed listing: keep what is shown rather than unset the model.
    if (!models.length || get().activeProviderId !== providerId) return;
    set({ models });
    // Same rule as selectProvider: a model the refreshed catalog dropped is
    // unset rather than left pointing at an id that will 400.
    if (!models.some((m) => m.id === get().activeModelId)) set({ activeModelId: null });
  },

  selectModel: (id) => {
    set({ activeModelId: id });
    const defaultProviderId = get().activeProviderId;
    if (!defaultProviderId) return;
    get().rememberModel(defaultProviderId, id);
  },

  // Explicit choices only: catalog loading, Auto resolution and privacy toggles
  // must not rewrite the next window's model. Always save the provider/model pair.
  rememberModel: (defaultProviderId, defaultModelId) => {
    if (!defaultProviderId) return;
    void window.nekko.updateSettings({ defaultProviderId, defaultModelId })
      .then((settings) => set({ settings }))
      .catch((e) => get().pushToast('error', String(e)));
  },

  toggleContextPanel: () => set((s) => ({ contextPanelOpen: !s.contextPanelOpen })),

  setPlanRail: (sessionId, open) =>
    set((s) => {
      const planRailOpenBySession = { ...s.planRailOpenBySession, [sessionId]: open };
      try { localStorage.setItem(PLAN_RAIL_SESSIONS_KEY, JSON.stringify(planRailOpenBySession)); } catch { /* private mode */ }
      return { planRailOpenBySession };
    }),

  pluginThemes: 0,
  pluginThemesReady: false,
  pluginSurfaces: [],
  textsVersion: 0,
  pluginContent: {},
  pluginGrants: {},
  loadPluginSurfaces: async () => {
    try {
      const [registry, plugins] = await Promise.all([window.nekko.pluginSurfaces(), window.nekko.listPlugins()]);
      const grants: Record<string, string[]> = {};
      const content: Record<string, string> = {};
      for (const p of plugins) {
        if (p.enabled && !registry.safeMode) grants[p.id] = [...p.permissions];
        content[p.id] = p.contentHash;
      }
      set({ pluginSurfaces: registry.items.filter((i) => i.from), pluginGrants: grants, pluginContent: content });
    } catch {
      // An engine without the registry (an older one) has no plugin surfaces.
      set({ pluginSurfaces: [], pluginGrants: {} });
    }
  },
  pluginPrompts: [],
  packsVersion: 0,
  loadLanguagePacks: async () => takeLanguagePacks((await window.nekko.pluginLanguages?.()) ?? []),
  loadPluginThemes: async () => {
    try {
      const { items } = await window.nekko.pluginContributions();
      // Their texts are read only when a plugin brings a language, or the last one is gone.
      if (items.some((i) => i.kind === 'language') || hasLanguagePacks()) await get().loadLanguagePacks();
      setPluginThemePresets(items.map(themePresetFromPlugin).filter((p): p is ThemePreset => !!p));
      // A Style plugin's choices of what shows, under the person's own (#4335).
      setPluginPieces(piecesFromPlugins(items));
      set({ pluginPrompts: promptsFromPlugins(items) });
    } catch {
      // An engine without plugins (an older one, a remote one) has no plugin themes.
      setPluginThemePresets([]);
      setPluginPieces({});
      set({ pluginPrompts: [] });
    }
    set((s) => ({ pluginThemes: s.pluginThemes + 1, pluginThemesReady: true }));
    get().applyTheme();
  },

  resolvedPreset: undefined,
  applyTheme: () => {
    const { settings, pluginThemesReady } = get();
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const storage = themeSnapshotStorage();
    const picked = themePresetOf(settings);
    // A plugin theme is not known until the engine's list arrives (#5015): until then the saved look stands.
    const awaitingPlugins = !pluginThemesReady && isPluginThemeId(picked) && !findThemePreset(picked);
    // A plugin theme the engine no longer lists: the default applies and the saved look is forgotten.
    const gone = pluginThemesReady && !!settings && isPluginThemeId(picked) && !findThemePreset(picked);
    const snapshot = !settings || awaitingPlugins ? readThemeSnapshot(storage) : undefined;
    const fromSnapshot = !!snapshot && (!settings || snapshot.presetId === picked);
    const resolved = fromSnapshot ? undefined : resolveThemeAppearance(settings, prefersDark);
    const look: ThemeLook = resolved ? lookOf(resolved) : snapshot!;
    if (gone) clearThemeSnapshot(storage);
    else if (settings && !awaitingPlugins) writeThemeSnapshot(look, storage);

    const root = document.documentElement;
    root.setAttribute('data-theme', look.mode);
    if (look.presetId) root.setAttribute('data-preset', look.presetId);
    else root.removeAttribute('data-preset');
    // A plugin theme's surfaces come inline; the built-in ones are in styles.css.
    for (const [key, cssVar] of PLUGIN_THEME_TOKENS) {
      const value = look.tokens[key];
      if (value) root.style.setProperty(cssVar, value);
      else root.style.removeProperty(cssVar);
    }
    // Its shape (font, corners, density, panes) is fixed choices read by styles.css, only while it is chosen.
    for (const key of Object.keys(THEME_SHAPE_CHOICES)) {
      const value = look.shape[key];
      if (value) root.setAttribute(`data-theme-${key}`, value);
      else root.removeAttribute(`data-theme-${key}`);
    }
    // The arrangement it names (#4960) is read, not saved: the person's own choices stay as they are.
    setArrangement(look.arrangement);
    // A phone's status bar (and an installed PWA's title bar) takes the app's
    // own paper, light or dark, whichever theme is on rather than the OS's.
    const metas = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('meta[name="theme-color"]') : [];
    if (metas.length && typeof getComputedStyle === 'function') {
      const paper = getComputedStyle(root).getPropertyValue('--paper').trim();
      if (paper) metas.forEach((m) => { m.setAttribute('content', paper); m.removeAttribute('media'); });
    }
    if (get().resolvedPreset !== look.presetId) set({ resolvedPreset: look.presetId });

    root.style.setProperty('--accent', look.accent);
    root.style.setProperty('--accent-2', look.accent2);

    // Settings > Style. A chosen family falls back to the bundled one.
    const family = (name: string | undefined, fallback: string) =>
      !name ? '' : name === 'system-ui' || name === 'ui-monospace' ? `${name}, ${fallback}` : `"${name.replace(/["\\]/g, '')}", ${fallback}`;
    const sans = family(settings?.fontSans, "'Geist Variable', system-ui, sans-serif");
    const mono = family(settings?.fontMono, "'Geist Mono Variable', ui-monospace, monospace");
    if (sans) root.style.setProperty('--font-sans', sans);
    else root.style.removeProperty('--font-sans');
    if (mono) root.style.setProperty('--font-mono', mono);
    else root.style.removeProperty('--font-mono');
    const scale = textScaleOf(settings?.textScale);
    // A browser tab has no page zoom to set, so it falls back to CSS zoom.
    root.style.zoom = setPageZoom(scale / 100) || scale === 100 ? '' : `${scale}%`;
    // Settings > Accessibility > Reduce motion.
    applyReduceMotion(settings?.reduceMotion);

    // The native window buttons sit in our title bar, so they have to follow
    // the theme with everything else.
    syncTitleBarOverlay();
    // The next launch's splash shows before settings load, so it reads these.
    if (resolved && get().settingsLoaded) {
      const preset = resolved.preset;
      const splashPreset = resolved.accent && preset && resolved.accent.toLowerCase() !== preset.accent.toLowerCase() ? 'custom' : resolved.presetId;
      rememberSplashColours([resolved.accent ?? preset?.accent, ...(preset?.swatch ?? [])], splashPreset);
    }
  },

  customFonts: null,
  loadCustomFonts: async () => {
    try {
      const { dir, fonts } = await window.nekko.listFonts();
      for (const face of loadedFontFaces) document.fonts.delete(face);
      loadedFontFaces.length = 0;
      const families: string[] = [];
      for (const f of fonts) {
        try {
          const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
          const face = await new FontFace(f.family, bytes).load();
          document.fonts.add(face);
          loadedFontFaces.push(face);
          if (!families.includes(f.family)) families.push(f.family);
        } catch {
          /* not a font the browser can read; leave it out of the list */
        }
      }
      set({ customFonts: { dir, families } });
    } catch {
      /* an older engine without fonts:list */
    }
  },

  refreshTerminals: async () => {
    try {
      const terminals = await window.nekko.listTerminals();
      if (JSON.stringify(get().terminals) !== JSON.stringify(terminals)) set({ terminals });
      // Shells do not outlive the app's backend, so a restored terminal window
      // usually points at nothing; drop it instead of showing a dead pane.
      const ids = new Set(terminals.map((t) => t.id));
      set((s) => {
        // Chats are judged in refreshSessions; here only terminals are, so
        // every chat the layout mentions counts as alive.
        const keep = new Set(s.workspaces.flatMap((w) => [w.anchor.refId, ...allPanes(w.root).map((p) => p.refId)]));
        const workspaces = pruneLayout(s.workspaces, keep, ids, removePane);
        if (workspaces.length === s.workspaces.length && workspaces.every((w, i) => w === s.workspaces[i])) return s;
        return {
          workspaces,
          activeWorkspaceId: workspaces.some((w) => w.id === s.activeWorkspaceId) ? s.activeWorkspaceId : workspaces[workspaces.length - 1]?.id ?? null,
        };
      });
    } catch {
      /* terminals unsupported on this transport */
    }
  },

  newTerminalWorkspace: async (workspaceId, shell) => {
    const t = await window.nekko.createTerminal({ workspaceId: terminalFolder(get(), workspaceId), shell });
    await get().refreshTerminals();
    set((s) => ({ ...addWorkspace(s, { id: newPaneId(), kind: 'terminal', refId: t.id }), view: 'command' }));
  },

  setClaudePlanSheet: (open) => set({ claudePlanSheet: open }),
  openAddProvider: (kind) => {
    get().setView('models');
    set({ addProviderKind: kind });
  },
  openModelsSection: (section) => {
    get().setView('models');
    set({ modelsJump: section });
  },
  clearModelsJump: () => set({ modelsJump: null }),

  // Sign-in stays inside Claude Code: this only starts `claude` in a terminal
  // the user can see and type into; Nekko never touches the login itself.
  openClaudeCodeSignIn: async (account) => {
    try {
      const t = await window.nekko.createTerminal({
        workspaceId: terminalFolder(get()),
        title: account ? `Claude Code sign-in (${account})` : 'Claude Code sign-in',
        ...(account ? { claudeAccount: account } : {}),
      });
      await get().refreshTerminals();
      set({ view: 'command' });
      get().openTerminalPane(t.id);
      await window.nekko.runInTerminal(t.id, 'claude');
    } catch (e) {
      get().pushToast('error', tx('Could not open Claude Code: {error}', { error: String(e) }));
    }
  },

  runInNekkoTerminal: async ({ title, command, workspaceId, cwd, agentEnv }) => {
    try {
      const t = await window.nekko.createTerminal({ title, workspaceId: cwd ? workspaceId : terminalFolder(get(), workspaceId), cwd, agentEnv });
      await get().refreshTerminals();
      set({ view: 'command' });
      get().openTerminalPane(t.id);
      await window.nekko.runInTerminal(t.id, command);
      return true;
    } catch (e) {
      get().pushToast('error', tx('Could not open a terminal: {error}', { error: String(e).replace(/^Error: /, '') }));
      return false;
    }
  },

  newTerminal: async (workspaceId, shell) => {
    const t = await window.nekko.createTerminal({ workspaceId: terminalFolder(get(), workspaceId), shell });
    await get().refreshTerminals();
    set({ view: 'command' });
    get().openTerminalPane(t.id);
  },

  // A chat is what a workspace is usually about, so opening one that has no
  // workspace yet starts a workspace rather than adding a window to whatever
  // was on screen.
  openChatPane: (sessionId) => {
    set((s) => {
      // An archived chat opens read-only in the Archived list instead of as a
      // workspace, so nothing can be sent into it by accident.
      if (s.sessions.find((x) => x.id === sessionId)?.archivedAt) {
        return { view: 'command' as View };
      }
      const hit = locatePane(s.workspaces, 'chat', sessionId);
      if (hit) return { ...focusPane(s, hit.workspaceId, hit.paneId) };
      return { ...addWorkspace(s, { id: newPaneId(), kind: 'chat', refId: sessionId }) };
    });
  },

  openTerminalPane: (terminalId) => {
    set((s) => {
      const hit = locatePane(s.workspaces, 'terminal', terminalId);
      if (hit) return focusPane(s, hit.workspaceId, hit.paneId);
      return openInActive(s, { id: newPaneId(), kind: 'terminal', refId: terminalId });
    });
  },

  openFilePane: (path, sessionId) => {
    path = filePaneRef(path, sessionId, !!get().sessions.find((c) => c.id === sessionId)?.home);
    set((s) => {
      if (sessionId !== undefined) {
        // A file opened from a chat belongs there, even when another chat has
        // the same file open or a different workspace is currently selected.
        let state = s;
        let chat = locatePane(state.workspaces, 'chat', sessionId);
        if (!chat) {
          state = { ...s, ...addWorkspace(s, { id: newPaneId(), kind: 'chat', refId: sessionId }) };
          chat = locatePane(state.workspaces, 'chat', sessionId);
        }
        if (!chat) return {};
        const workspaceId = chat.workspaceId;
        state = { ...state, activeWorkspaceId: workspaceId, activeSessionId: sessionId };
        const workspace = state.workspaces.find((w) => w.id === workspaceId)!;
        const file = findPaneByRef(workspace.root, 'file', path);
        const opened = file
          ? focusPane(state, workspace.id, file.id)
          : openInActive(state, { id: newPaneId(), kind: 'file', refId: path });
        return { ...opened, activeSessionId: sessionId };
      }
      const hit = locatePane(s.workspaces, 'file', path);
      if (hit) return focusPane(s, hit.workspaceId, hit.paneId);
      return openInActive(s, { id: newPaneId(), kind: 'file', refId: path });
    });
  },

  openBrowserPane: (url) => {
    set((s) => {
      const ref = url || 'about:blank';
      const hit = locatePane(s.workspaces, 'browser', ref);
      if (hit) return focusPane(s, hit.workspaceId, hit.paneId);
      return openInActive(s, { id: newPaneId(), kind: 'browser', refId: ref });
    });
  },

  openHypergatePane: (hash) => {
    set((s) => {
      const url = (s.hypergate?.uiUrl ?? `http://localhost:${s.hypergate?.port ?? 7777}/`).replace(/#.*$/, '') + (hash ?? '');
      // One manager, so one window: any existing Hypergate pane is *the* pane,
      // whatever URL it was opened with (the port can change between runs), and
      // it is re-pointed at the current one rather than duplicated.
      const hit = s.workspaces
        .flatMap((w) => allPanes(w.root).map((p) => ({ w, p })))
        .find((x) => x.p.kind === 'hypergate');
      if (hit) {
        return {
          ...focusPane(s, hit.w.id, hit.p.id),
          workspaces: s.workspaces.map((w) =>
            w.id === hit.w.id
              ? { ...w, activePaneId: hit.p.id, root: retargetInTree(w.root, hit.p.id, url) }
              : w,
          ),
        };
      }
      return openInActive(s, { id: newPaneId(), kind: 'hypergate', refId: url });
    });
  },

  hypergate: undefined,
  refreshHypergate: async (port) => {
    try {
      const found = await window.nekko.detectHypergate(port);
      // Probing is anonymous by design, so a re-probe of the same daemon must
      // not forget what connecting to it taught us (which agent we are).
      set((s) => ({
        hypergate: found && s.hypergate?.port === found.port ? { ...s.hypergate, ...found } : found,
      }));
    } catch {
      // An older host (or the Local Web UI talking to one) has no such channel;
      // "no daemon" is the honest answer there, not an error worth showing.
      set({ hypergate: null });
    }
  },
  connectHypergate: async (port) => {
    try {
      const info = await window.nekko.connectHypergate(port);
      if (!info) {
        get().pushToast('error', tx("Hypergate isn't running on port {port}. Start it, then connect again.", { port: port ?? 7777 }));
        set({ hypergate: null });
        return false;
      }
      set({ hypergate: info });
      // The entry now lives in settings; re-read so the MCP list on screen
      // shows it without a manual refresh.
      await get().refreshSettings();
      get().openHypergatePane();
      get().pushToast(
        'success',
        info.servers === 1
          ? tx('Hypergate connected: 1 server, tools now in every chat.')
          : tx('Hypergate connected: {n} servers, tools now in every chat.', { n: info.servers }),
      );
      return true;
    } catch (e) {
      get().pushToast('error', tx('Could not connect Hypergate: {error}', { error: (e as Error).message }));
      return false;
    }
  },

  sendToChat: async (text, run) => {
    const sid = await openUsableChat(get, set);
    set({ composerInbox: { sessionId: sid, text, run } });
  },

  attachSkillToChat: async (skill) => {
    if (skill.kind === 'goal') return get().sendToChat(skill.template, false);
    const sid = await openUsableChat(get, set);
    get().addActiveSkill(sid, skill);
  },

  refreshSessionPrs: async (sessionId, force = false) => {
    try {
      const prs = await window.nekko.listSessionPrs(sessionId, force);
      set((s) => ({ prsBySession: { ...s.prsBySession, [sessionId]: prs } }));
    } catch {
      /* older host without PR channels, or gh/API unavailable */
    }
  },

  refreshSessionPrsMany: async (sessionIds, force = false) => {
    // Another computer's chats are asked of that computer, one call each; this one's go together.
    const local = sessionIds.filter((id) => !computerIdOf(id));
    const many = window.nekko.listSessionPrsMany;
    const batch = typeof many === 'function' && local.length > 1;
    await Promise.all((batch ? sessionIds.filter((id) => computerIdOf(id)) : sessionIds).map((id) => get().refreshSessionPrs(id, force)));
    if (!batch) return;
    // The host answers for at most 64 chats a call.
    for (let i = 0; i < local.length; i += 64) {
      const chunk = local.slice(i, i + 64);
      try {
        const byChat = await many.call(window.nekko, chunk, force);
        set((s) => ({ prsBySession: { ...s.prsBySession, ...byChat } }));
      } catch {
        /* an older host without the batch channel, or gh/API unavailable: read them one by one */
        await Promise.all(chunk.map((id) => get().refreshSessionPrs(id, force)));
      }
    }
  },

  openPrPane: (url) => {
    set((s) => {
      const hit = locatePane(s.workspaces, 'pr', url);
      if (hit) return focusPane(s, hit.workspaceId, hit.paneId);
      return openInActive(s, { id: newPaneId(), kind: 'pr', refId: url });
    });
  },

  openDiffPane: (sessionId) => {
    set((s) => {
      const hit = locatePane(s.workspaces, 'diff', sessionId);
      if (hit) return focusPane(s, hit.workspaceId, hit.paneId);
      return openInActive(s, { id: newPaneId(), kind: 'diff', refId: sessionId });
    });
  },

  openCompanion: (sessionId, kind) => {
    // A chat's own folder companion follows the chat's folder: opening Files
    // for a chat whose folder has since changed points the existing one there.
    if (kind === 'files') {
      const s = get();
      const hit = locatePane(s.workspaces, 'chat', sessionId);
      const ws = hit && s.workspaces.find((w) => w.id === hit.workspaceId);
      const existing = ws && allPanes(ws.root).find((p) => p.kind === 'files');
      const path = chatFolderPath(s, sessionId);
      if (existing && path && existing.refId !== path) get().retargetPane(existing.id, path);
    }
    let opened = false;
    set((s) => {
      // The chat's own workspace, made if the chat has none yet. Never the
      // active one, and never a change of view: the wall stays where it is.
      let workspaces = s.workspaces;
      let hit = locatePane(workspaces, 'chat', sessionId);
      if (!hit) {
        const created = addWorkspace(s, { id: newPaneId(), kind: 'chat', refId: sessionId });
        workspaces = created.workspaces ?? workspaces;
        hit = locatePane(workspaces, 'chat', sessionId);
      }
      const ws = hit && workspaces.find((w) => w.id === hit!.workspaceId);
      if (!hit || !ws?.root) return {};
      const refId = kind === 'diff' ? sessionId : kind === 'browser' ? 'about:blank' : chatFolderPath(s, sessionId);
      // One of each per chat: asking again just keeps the one already there.
      if (allPanes(ws.root).some((p) => p.kind === kind && (kind !== 'diff' || p.refId === sessionId))) {
        opened = true;
        return workspaces === s.workspaces ? {} : { workspaces };
      }
      const dir: Direction | null = canSplit(ws.root, hit.paneId, 'right') ? 'right' : canSplit(ws.root, hit.paneId, 'down') ? 'down' : null;
      if (!dir) return workspaces === s.workspaces ? {} : { workspaces };
      const pane: WbPane = { id: newPaneId(), kind, refId };
      opened = true;
      return { workspaces: workspaces.map((w) => (w.id === ws.id ? { ...w, root: splitInTree(w.root, hit!.paneId, dir, pane, openingShare(pane.kind)) } : w)) };
    });
    return opened;
  },

  setActiveWorkspace: (id) => {
    set((s) => {
      const ws = s.workspaces.find((w) => w.id === id);
      if (!ws) return {};
      // Report on the chat you'd be looking at, which is the focused window when
      // that's a chat and the workspace's own chat otherwise.
      const focused = findPane(ws.root, ws.activePaneId ?? '');
      const chat = focused?.kind === 'chat' ? focused : allPanes(ws.root).find((p) => p.kind === 'chat');
      return {
        view: 'command' as View,
        activeWorkspaceId: id,
        activeSessionId: chat?.refId ?? s.activeSessionId,
      };
    });
  },

  closeWorkspace: (id) => {
    set((s) => {
      const workspaces = s.workspaces.filter((w) => w.id !== id);
      return {
        workspaces,
        activeWorkspaceId:
          s.activeWorkspaceId === id ? workspaces[workspaces.length - 1]?.id ?? null : s.activeWorkspaceId,
      };
    });
  },

  archiveChat: async (sessionId, onlyIfIdle) => {
    if (isDraftChat(get().sessions, sessionId)) {
      if (onlyIfIdle) return;
      return get().discardDraftChat(sessionId);
    }
    // Archiving takes the sub-agents with it and stops them, so one still
    // working blocks it. Checked before the abort below, which stops them too.
    const [running, pending] = await Promise.all([
      window.nekko.runningSessions().catch(() => null),
      window.nekko.pendingInput().catch(() => null),
    ]);
    if (!running || !pending) {
      get().pushToast('error', tx('Could not archive the chat: could not check whether its sub-agents are still working. Try again.'));
      return;
    }
    const busy = new Set([...running, ...Object.keys(pending)]);
    if (onlyIfIdle && busy.has(sessionId)) {
      get().pushToast('error', tx('This chat is active again. Open it to review the latest turn.'));
      return;
    }
    const working = workingSubagents(sessionId, get().sessions, (id) => busy.has(id));
    if (working.length) {
      const openId = await showSubagentsWorking(working);
      if (openId) get().openChatPane(openId);
      return;
    }
    try {
      // Stop a run first: an archived chat is read-only, and a turn still
      // writing to it would contradict that.
      await window.nekko.abortChat(sessionId);
    } catch { /* nothing running */ }
    try {
      const saved = await window.nekko.setSessionOptions(sessionId, { archivedAt: Date.now() });
      if (!saved || !isArchived(saved)) throw new Error('The engine did not save the archive. Restart with an updated engine and try again.');
      // Only close the workspace once the engine confirms the archive was saved.
      // The sub-agents it archived with it (#3958) close with it.
      const gone = new Set(withSubagents([sessionId], get().sessions));
      set((s) => {
        const workspaces = s.workspaces
          .filter((w) => !(w.anchor.kind === 'chat' && gone.has(w.anchor.refId)))
          .map((w) => {
            let root = w.root;
            let activePaneId = w.activePaneId;
            for (const id of gone) {
              const pane = root && findPaneByRef(root, 'chat', id);
              if (pane) { root = removePane(root, pane.id); if (activePaneId === pane.id) activePaneId = null; }
            }
            return root === w.root ? w : { ...w, root, activePaneId };
          })
          .filter((w) => w.root !== null)
          .map((w) => ({ ...w, activePaneId: w.activePaneId ?? allPanes(w.root)[0]?.id ?? null }));
        return {
          workspaces,
          activeWorkspaceId: workspaces.some((w) => w.id === s.activeWorkspaceId) ? s.activeWorkspaceId : workspaces[workspaces.length - 1]?.id ?? null,
          activeSessionId: s.activeSessionId && gone.has(s.activeSessionId) ? null : s.activeSessionId,
        };
      });
      if (!archiveTipPending && get().settings?.showTips !== false && !get().settings?.completionTipSeen) {
        archiveTipPending = true;
        try {
          const settings = await window.nekko.updateSettings({ completionTipSeen: true });
          set({ settings, archiveTipSessionId: sessionId });
        } catch { /* Leave the tip eligible if its seen state could not be saved. */ }
        finally { archiveTipPending = false; }
      }
      get().pushToast('success', tx('Chat archived. Find it under Show archived in the left panel until you delete it.'));
    } catch (e) {
      get().pushToast('error', tx('Could not archive the chat: {error}', { error: (e as Error).message }));
    }
    await get().refreshSessions();
  },

  discardDraftChat: async (sessionId) => {
    const typed = loadDraft(sessionId);
    const unsent = !!typed && (!!typed.text.trim() || typed.images.length > 0 || typed.videos.length > 0 || typed.paths.length > 0);
    await get().deleteChatForever(sessionId, !unsent);
    if (!get().sessions.some((s) => s.id === sessionId)) clearDraft(sessionId);
  },

  autoArchiveIdle: async (now = Date.now()) => {
    const days = autoArchiveDays(get().settings?.autoCompleteAfterDays);
    if (!days) return 0;
    const [running, pending] = await Promise.all([
      window.nekko.runningSessions().catch(() => null),
      window.nekko.pendingInput().catch(() => null),
    ]);
    // Without knowing what is running, archiving anything could stop live work.
    if (!running || !pending) return 0;
    const busy = new Set([...running, ...Object.keys(pending)]);
    const ids = agentsToAutoArchive(get().sessions, days, now, (id) => busy.has(id));
    const done: string[] = [];
    for (const id of ids) {
      try {
        const saved = await window.nekko.setSessionOptions(id, { archivedAt: now });
        if (saved && isArchived(saved)) done.push(id);
      } catch { /* left for the next sweep */ }
    }
    if (!done.length) return 0;
    // Their sub-agents were archived with them (#3958): their windows close too.
    const gone = new Set(withSubagents(done, get().sessions));
    set((s) => {
      const workspaces = s.workspaces
        .filter((w) => !(w.anchor.kind === 'chat' && gone.has(w.anchor.refId)))
        .map((w) => {
          let root = w.root;
          for (const id of gone) { const pane = root && findPaneByRef(root, 'chat', id); if (pane) root = removePane(root, pane.id); }
          return root === w.root ? w : { ...w, root, activePaneId: root ? allPanes(root)[0]?.id ?? null : null };
        })
        .filter((w) => w.root !== null);
      return {
        workspaces,
        activeWorkspaceId: workspaces.some((w) => w.id === s.activeWorkspaceId) ? s.activeWorkspaceId : workspaces[workspaces.length - 1]?.id ?? null,
        activeSessionId: s.activeSessionId && gone.has(s.activeSessionId) ? null : s.activeSessionId,
      };
    });
    const time = { 7: tx('1 week'), 14: tx('2 weeks'), 30: tx('1 month'), 90: tx('3 months') }[days] ?? tx('{n} days', { n: days });
    get().pushToast('info', done.length === 1
      ? tx('Archived 1 agent idle for over {time}. Find it under Show archived.', { time })
      : tx('Archived {n} agents idle for over {time}. Find them under Show archived.', { n: done.length, time }));
    await get().refreshSessions();
    return done.length;
  },

  sweepEmptyChats: async (opts) => {
    const [running, pending] = await Promise.all([
      window.nekko.runningSessions().catch(() => null),
      window.nekko.pendingInput().catch(() => null),
    ]);
    // Without knowing what is running, deleting anything could drop a chat being sent.
    if (!running || !pending) return 0;
    const ids = emptyChatsToDelete({
      sessions: get().sessions,
      openIds: openChatIds(get().workspaces),
      draftIds: draftSessionIds(),
      busyIds: new Set([...running, ...Object.keys(pending)]),
      ...opts,
    });
    let deleted = 0;
    for (const id of ids) {
      try {
        await window.nekko.deleteSession(id, { onlyIfNoComposerDraft: true });
        deleted++;
      } catch { /* left for the next sweep */ }
    }
    if (deleted) {
      set((s) => (s.activeSessionId && ids.includes(s.activeSessionId) ? { activeSessionId: null } : {}));
      await get().refreshSessions();
    }
    return deleted;
  },

  archiveWorkspace: async (id) => {
    const ws = get().workspaces.find((w) => w.id === id);
    if (!ws) return;
    if (ws.anchor.kind !== 'chat') return get().closeWorkspace(id);
    await get().archiveChat(ws.anchor.refId);
    // archiveChat closes the whole anchored workspace only after saving.
  },

  restoreChat: async (sessionId, open = true) => {
    try {
      await window.nekko.setSessionOptions(sessionId, { archivedAt: null });
    } catch (e) {
      get().pushToast('error', tx('Could not restore the chat: {error}', { error: (e as Error).message }));
      return;
    }
    await get().refreshSessions();
    if (open) get().openChatPane(sessionId);
  },

  deleteChatForever: async (sessionId, confirmed = false) => {
    // The engine deletes the chat's sub-agents, at any depth, with it.
    const gone = new Set(withSubagents([sessionId], get().sessions));
    const kids = gone.size - 1;
    const question = kids
      ? `Delete this chat and its ${kids === 1 ? 'sub-agent' : `${kids} sub-agents`} forever? They cannot be recovered.`
      : 'Delete this chat forever? It cannot be recovered.';
    if (!confirmed && !await confirmDeletion(question)) return;
    try {
      await window.nekko.abortChat(sessionId);
    } catch { /* nothing running */ }
    try {
      await window.nekko.deleteSession(sessionId);
    } catch (e) {
      get().pushToast('error', tx('Could not delete the chat: {error}', { error: (e as Error).message }));
      return;
    }
    // Remove open views only after the host confirms permanent deletion.
    for (const ws of get().workspaces) {
      if (ws.anchor.kind === 'chat' && gone.has(ws.anchor.refId)) {
        get().closeWorkspace(ws.id);
      } else {
        for (const pane of allPanes(ws.root)) {
          if (pane.kind === 'chat' && gone.has(pane.refId)) get().closePane(pane.id);
        }
      }
    }
    set((s) => ({
      ...(s.activeSessionId && gone.has(s.activeSessionId) ? { activeSessionId: null } : {}),
    }));
    await get().refreshSessions();
  },


  seedComposer: (sessionId, text, images) => set({ composerSeed: { sessionId, text, images } }),

  splitChat: async (sessionId, beforeMessageId) => {
    let source: Session | null = null;
    try { source = await window.nekko.getSession(sessionId); } catch { /* reported below */ }
    const msg = source?.messages.find((m) => m.id === beforeMessageId);
    const fork = await window.nekko.forkSession(sessionId, beforeMessageId).catch(() => null);
    if (!fork) {
      get().pushToast('error', tx('Could not split this conversation.'));
      return;
    }
    await get().refreshSessions();
    if (msg) get().seedComposer(fork.id, msg.skill ? msg.skill.input : msg.content, msg.images ?? []);
    get().openChatPane(fork.id);
  },

  splitPane: (paneId, dir, kind, refId) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      if (!ws || !canSplit(ws.root, paneId, dir)) return {};
      const pane: WbPane = { id: newPaneId(), kind, refId: refId ?? '' };
      return {
        ...updateWorkspace(s, ws.id, (w) => ({
          ...w,
          root: splitInTree(w.root, paneId, dir, pane, openingShare(kind)),
          activePaneId: pane.id,
        })),
        activeWorkspaceId: ws.id,
        activeSessionId: kind === 'chat' ? pane.refId : s.activeSessionId,
      };
    });
  },

  // Creating a chat or a terminal has to reach the host first, so these can't
  // be folded into `splitPane`. The project comes from the workspace being
  // split rather than the global one: a second agent added to a project's
  // workspace belongs to that project.
  newChatInPane: async (paneId, dir) => {
    const session = await createChat(get(), projectOfPane(get(), paneId));
    await get().refreshSessions();
    get().splitPane(paneId, dir, 'chat', session.id);
  },

  newTerminalInPane: async (paneId, dir) => {
    const project = terminalFolder(get(), projectOfPane(get(), paneId));
    const term = await window.nekko.createTerminal({ workspaceId: project, sessionId: chatOfPane(get(), paneId) });
    await get().refreshTerminals();
    get().splitPane(paneId, dir, 'terminal', term.id);
  },

  retargetPane: (paneId, refId) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      if (!ws) return {};
      return updateWorkspace(s, ws.id, (w) => ({ ...w, root: retargetInTree(w.root, paneId, refId) }));
    });
  },

  swapChat: (fromId, toId) => {
    set((s) => {
      let changed = false;
      const workspaces = s.workspaces.map((w) => {
        let root = w.root;
        for (const p of allPanes(w.root)) {
          if (p.kind === 'chat' && p.refId === fromId) root = retargetInTree(root, p.id, toId);
        }
        const anchor = w.anchor.kind === 'chat' && w.anchor.refId === fromId ? { ...w.anchor, refId: toId } : w.anchor;
        if (root === w.root && anchor === w.anchor) return w;
        changed = true;
        return { ...w, root, anchor };
      });
      const draft = s.draftBySession[fromId];
      return {
        ...(changed ? { workspaces } : {}),
        ...(draft && !s.draftBySession[toId] ? { draftBySession: { ...s.draftBySession, [toId]: draft } } : {}),
        ...(s.activeSessionId === fromId ? { activeSessionId: toId } : {}),
      };
    });
  },

  movePane: (paneId, targetPaneId, dir) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      if (!ws) return {};
      return updateWorkspace(s, ws.id, (w) => ({ ...w, root: moveInTree(w.root, paneId, targetPaneId, dir) }));
    });
  },

  swapPanes: (paneId, targetPaneId) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      if (!ws) return {};
      return updateWorkspace(s, ws.id, (w) => ({ ...w, root: swapInTree(w.root, paneId, targetPaneId) }));
    });
  },

  closePane: (paneId) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      if (!ws) return {};
      return updateWorkspace(s, ws.id, (w) => {
        const root = removePane(w.root, paneId);
        return {
          ...w,
          root,
          activePaneId: w.activePaneId === paneId ? allPanes(root)[0]?.id ?? null : w.activePaneId,
        };
      });
    });
  },

  setActivePane: (paneId) => {
    set((s) => {
      const ws = s.workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
      return ws ? focusPane(s, ws.id, paneId) : {};
    });
  },

  resizePanes: (splitId, index, fraction) => {
    set((s) => {
      if (!s.activeWorkspaceId) return {};
      return updateWorkspace(s, s.activeWorkspaceId, (w) => ({
        ...w,
        root: resizeSplit(w.root, splitId, index, fraction),
      }));
    });
  },

  canSplitPane: (paneId, dir) => {
    const ws = get().workspaces.find((w) => allPanes(w.root).some((p) => p.id === paneId));
    return ws ? canSplit(ws.root, paneId, dir) : false;
  },

  reorderWorkspaces: async (orderedIds) => {
    const s = get().settings;
    if (!s) return;
    const byId = new Map(s.workspaces.map((w) => [w.id, w]));
    const workspaces = orderedIds.map((id) => byId.get(id)).filter((w): w is NonNullable<typeof w> => !!w);
    if (workspaces.length !== s.workspaces.length) return; // guard against a lost entry
    await window.nekko.updateSettings({ workspaces });
    await get().refreshSettings();
  },

  layoutChats: async (targetWorkspaceId, orderedIds, moveId) => {
    if (moveId) await window.nekko.setSessionWorkspace(moveId, targetWorkspaceId);
    await Promise.all(orderedIds.map((id, i) => window.nekko.setSessionOptions(id, { order: i })));
    await get().refreshSessions();
  },

  layoutTerminals: async (targetWorkspaceId, orderedIds, moveId) => {
    if (moveId) await window.nekko.updateTerminal(moveId, { workspaceId: targetWorkspaceId ?? null });
    await Promise.all(orderedIds.map((id, i) => window.nekko.updateTerminal(id, { order: i })));
    await get().refreshTerminals();
  },
}));

// Park the layout whenever it changes, trailing a beat so a divider drag (a
// write per pointer move) costs one write when it settles, plus once on the
// way out so the last change before a quit is never the one that is lost.
if (typeof window !== 'undefined') {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    const s = useStore.getState();
    saveLayout({ workspaces: s.workspaces, activeWorkspaceId: s.activeWorkspaceId }, window.localStorage);
  };
  useStore.subscribe((s, prev) => {
    if (s.workspaces === prev.workspaces && s.activeWorkspaceId === prev.activeWorkspaceId) return;
    clearTimeout(timer);
    timer = setTimeout(persist, 300);
  });
  window.addEventListener?.('beforeunload', persist);

  // A chat that was closed without ever being touched is not kept (emptyChats.ts).
  // Waits a beat: the composer parks its draft as it unmounts. The main window only,
  // so a second screen never deletes a chat the first one still shows.
  if (!isScreenWindow) {
    useStore.subscribe((s, prev) => {
      if (s.workspaces === prev.workspaces) return;
      const closed = closedChatIds(openChatIds(prev.workspaces), openChatIds(s.workspaces));
      if (!closed.size) return;
      setTimeout(() => void useStore.getState().sweepEmptyChats({ only: closed }).catch(() => { /* next sweep */ }), EMPTY_CHAT_SETTLE_MS);
    });
  }
}
