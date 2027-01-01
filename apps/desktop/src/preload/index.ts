import { engineCalls } from '../engineCalls.js';
import { monitorReads } from '../monitorReads.js';
import { setChatOptionsAndDefaults, settingsPatchWithModeReset } from '../chatDefaults.js';
import { BILLING_NOTICE_CHANNEL } from '../billingNotifications.js';
import { NOTIFICATION_VISIBILITY_CHANNEL } from '../notificationVisibility.js';
import { LANGUAGE_CHANNEL } from '../shellTexts.js';
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { homedir, hostname, userInfo } from 'node:os';
import { PREVIEW_CHANNEL } from '../previewPolicy.js';
if (process.isMainFrame) contextBridge.exposeInMainWorld('nekkoPreview', { open: (source: string) => ipcRenderer.invoke(PREVIEW_CHANNEL, source) });
import type {
  AppSettings,
  ConnectorKind,
  GuardrailRule,
  MemoryEntry,
  MemoryScope,
  NekkoApi,
  ProviderConfig,
  SendOptions,
  AgentEvent,
  AgentReplay,
  EngineCrash,
  IndexStatus,
  UpdateInfo,
  TerminalEvent,
  TerminalViewersEvent,
  OAuthStatus,
  SubscriptionLimits,
} from '@nekko-agent/shared';
import { AGENT_REPLAY, chatCallResult, contextBundleOf, ENGINE_LAGGED, HTML_PREVIEW_CHANNELS, IpcChannels, IpcEvents, sessionGetArgs, LIBRARY_THUMBNAIL_CHANNELS, SHARED_FILE_CHANNELS } from '@nekko-agent/shared';
import { ENGINE_ENDPOINT_CHANNEL, PICK_FOLDER_CHANNEL, SERVICE_CONTROL_CHANNEL } from '../engineChannels.js';
import { createEngineSocket, type Listener } from './engine-socket.js';
import { heldWhileHidden, pageHidden } from './hiddenReads.js';
import { MAIN_EVENTS } from './routing.js';
import { withStepUpRetry, type StepUpHandler } from '../stepUpRetry.js';
import { WEBAUTHN_CEREMONY_CHANNEL } from '../webauthnCeremony.js';
import {
  DEEP_LINKS_READY_CHANNEL,
  PAGE_RELOADING_EVENT,
  TITLEBAR_HEIGHT,
  TITLEBAR_OVERLAY_CHANNEL,
  type TitleBarOverlayTheme,
  type WindowChromeBridge,
  SYSTEM_LANGUAGES_ARG,
  FRAME_INPUT_CHANNEL,
} from '../windowChrome.js';
import {
  DISPLAY_ARG, DISPLAYS_CHANGED_EVENT, DISPLAYS_CLAIM_CHANNEL, DISPLAYS_LIST_CHANNEL, DISPLAYS_PLACED_EVENT,
  DISPLAYS_PLACEMENT_CHANNEL, DISPLAYS_REPORT_CHANNEL, DISPLAYS_TOGGLE_CHANNEL, type DisplaysState,
  DISPLAYS_DESKTOP_CHANNEL, DISPLAYS_GO_CHANNEL, DISPLAYS_SPACES_MODE_CHANNEL,
} from '../displayWindows.js';
import { START_FRESH_CHANNEL, STORAGE_CLEAR_CACHES_CHANNEL } from '../storageCaches.js';
import { WEB_TASK_CONTROL_CHANNEL, WEB_TASK_SIGN_OUT_CHANNEL, WEB_TASK_SITES_CHANNEL, WEB_TASK_STATE_CHANNEL } from '../webTaskBrowser.js';
import { SCREEN_ACCESS_NEEDED_EVENT, SCREEN_ACCESS_REQUEST_CHANNEL, SCREEN_ACCESS_SETTINGS_CHANNEL, SCREEN_ACCESS_STATE_CHANNEL, type ScreenAccessNeeded } from '../screenAccess.js';

// Every call goes to the engine's socket (see `routing.ts`).
const engine = createEngineSocket((operation) => ipcRenderer.invoke(ENGINE_ENDPOINT_CHANNEL, operation));

/** The page's step-up sheet (SK-4), set by the renderer through `setStepUpHandler`. */
let stepUpHandler: StepUpHandler | null = null;

/** A call to the engine; a guarded one refused `step-up-required` opens the sheet and runs again once confirmed. */
const inv = monitorReads((channel, ...args) => withStepUpRetry(() => engine.call(channel, args), () => stepUpHandler));

/** Events: main's few from `ipcRenderer`, the rest from the engine. */
const bus = {
  on: (channel: string, listener: Listener) => {
    if (MAIN_EVENTS.has(channel)) ipcRenderer.on(channel, listener);
    else engine.on(channel, listener);
  },
  removeListener: (channel: string, listener: Listener) => {
    if (MAIN_EVENTS.has(channel)) ipcRenderer.removeListener(channel, listener);
    else engine.off(channel, listener);
  },
};

const api: NekkoApi = {
  ...engineCalls(inv),
  prepareDependencies: (request) => inv(IpcChannels.chatPrepareDependencies, request),
  getSettings: (scope) => inv(IpcChannels.settingsGet, ...(scope ? [scope] : [])),
  updateSettings: (patch, expectedPrompts, scope) =>
    inv(
      IpcChannels.settingsUpdate,
      settingsPatchWithModeReset(patch),
      ...(scope ? [expectedPrompts ?? null, scope] : expectedPrompts ? [expectedPrompts] : []),
    ),

  saveProvider: (p: ProviderConfig) => inv(IpcChannels.providersSave, p),

  runtimeAutoFit: (providerId, modelId, budgetFraction, parallelSlots) =>
    inv(IpcChannels.runtimeAutoFit, providerId, modelId, budgetFraction, parallelSlots),
  supportStar: () => inv(IpcChannels.supportStar),
  feedbackInfo: () => inv(IpcChannels.feedbackInfo),
  voiceInstall: (engine) => inv(IpcChannels.voiceInstall, engine),
  voiceCancelInstall: () => inv(IpcChannels.voiceCancelInstall),
  voiceUninstall: (engine) => inv(IpcChannels.voiceUninstall, engine),
  voiceTranscribe: (wav, pair) => inv(IpcChannels.voiceTranscribe, wav, pair),
  voicePermission: (action) => inv(IpcChannels.voicePermission, action),
  engineStatus: heldWhileHidden(() => inv(IpcChannels.engineStatus), pageHidden),
  engineDownloadImageCompanions: (modelId, options) => options === undefined
    ? inv(IpcChannels.engineDownloadImageCompanions, modelId)
    : inv(IpcChannels.engineDownloadImageCompanions, modelId, options),
  apiServerStatus: () => inv(IpcChannels.apiServerStatus),
  apiServerSave: (patch) => inv(IpcChannels.apiServerSave, patch),
  apiServerNewToken: () => inv(IpcChannels.apiServerNewToken),
  cliInstallStatus: () => inv(IpcChannels.cliInstallStatus),
  cliInstall: () => inv(IpcChannels.cliInstall),
  getGpuStats: heldWhileHidden(() => inv(IpcChannels.gpuStats), pageHidden),
  processesList: () => inv(IpcChannels.processesList),
  processesStop: (pid) => inv(IpcChannels.processesStop, { pid }),

  getSession: (id, opts) => inv(IpcChannels.sessionGet, ...sessionGetArgs(id, opts)),
  setSessionSupportingWorkspaces: (sessionId, workspaceIds) => inv(IpcChannels.sessionSetSupportingWorkspaces, sessionId, workspaceIds),
  sendChat: (opts: SendOptions) => inv(IpcChannels.chatSend, opts),
  interruptQueuedPrompt: (sessionId, index, brain) => inv(IpcChannels.chatInterruptQueued, sessionId, index, brain),
  sendQueuedPrompt: (sessionId, index, brain) => inv(IpcChannels.chatSendQueued, sessionId, index, brain),
  suggestReplies: (sessionId) => inv(IpcChannels.chatSuggest, sessionId),

  listTerminals: (filter) => (filter ? inv(IpcChannels.terminalsList, filter) : inv(IpcChannels.terminalsList)),
  terminalSnapshot: (id, opts) => (opts ? inv(IpcChannels.terminalSnapshot, id, opts) : inv(IpcChannels.terminalSnapshot, id)),
  listSshHosts: () => inv(IpcChannels.sshHosts),
  openSsh: (alias, opts) => inv(IpcChannels.sshOpen, alias, opts ?? {}),

  previewContext: (sessionId, attachedPaths) => inv(IpcChannels.contextPreview, sessionId, attachedPaths).then(contextBundleOf),
  toggleContextItem: (sessionId, itemId, included, pinned) =>
    inv(IpcChannels.contextToggle, sessionId, itemId, included, pinned),

  configureSandbox: (id, image) => inv(IpcChannels.sandboxConfigure, id, image),
  cleanupSandbox: (id, identity) => inv(IpcChannels.sandboxCleanup, id, identity),
  sandboxStatus: (id) => inv(IpcChannels.sandboxStatus, id),
  sandboxDiff: (id) => inv(IpcChannels.sandboxDiff, id),
  applySandboxDiff: (id, identity, diffId, paths) => inv(IpcChannels.sandboxApplyDiff, id, identity, diffId, paths) as Promise<never>,
  setSessionOptions: (id, patch, opts) => setChatOptionsAndDefaults({
    setSessionOptions: (id, patch) => inv(IpcChannels.sessionSetOptions, id, patch),
    updateSettings: (patch) => inv(IpcChannels.settingsUpdate, settingsPatchWithModeReset(patch)),
  }, id, patch, opts),
  getHistoryUsage: () => inv(IpcChannels.sessionsHistoryUsage),
  clearHistory: (range) => inv(IpcChannels.sessionsClearHistory, range),

  openFilesDialog: () => inv(IpcChannels.dialogOpenFiles),
  // Electron hides File.path from the sandboxed renderer; webUtils is the
  // sanctioned way to learn where a dropped or pasted file lives on disk.
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  normalizeHeic: process.platform === 'darwin' || process.platform === 'win32' ? (dataUrl) => inv(IpcChannels.attachmentNormalizeHeic, dataUrl) : undefined,
  openPath: (path) => inv(IpcChannels.openPath, path),

  listMemory: (scope: MemoryScope, workspaceId) => inv(IpcChannels.memoryList, scope, workspaceId),
  saveMemory: (entry: MemoryEntry) => inv(IpcChannels.memorySave, entry),

  // The picker is native (the daemon's, owned by this window); adding the folder is the engine's.
  pickFolder: () => inv(PICK_FOLDER_CHANNEL),
  addWorkspace: async () => {
    const path: string | null = await inv(PICK_FOLDER_CHANNEL);
    return path ? inv(IpcChannels.workspaceAddByPath, path) : inv(IpcChannels.workspaceList);
  },
  clearAppCaches: () => ipcRenderer.invoke(STORAGE_CLEAR_CACHES_CHANNEL),
  webTaskSites: () => ipcRenderer.invoke(WEB_TASK_SITES_CHANNEL),
  webTaskSignOut: (site) => ipcRenderer.invoke(WEB_TASK_SIGN_OUT_CHANNEL, site ?? null),
  webTaskState: (sessionId) => ipcRenderer.invoke(WEB_TASK_STATE_CHANNEL, sessionId),
  webTaskControl: (sessionId, op) => ipcRenderer.invoke(WEB_TASK_CONTROL_CHANNEL, sessionId, op),
  startFresh: () => ipcRenderer.invoke(START_FRESH_CHANNEL),

  // The main process serves these on loopback, not the engine (main/htmlPreview.ts).
  serveHtmlPreview: (path, options) => ipcRenderer.invoke(HTML_PREVIEW_CHANNELS.serve, path, options),
  releaseHtmlPreview: (id) => ipcRenderer.invoke(HTML_PREVIEW_CHANNELS.release, id),
  htmlPreviewAlive: (id) => ipcRenderer.invoke(HTML_PREVIEW_CHANNELS.alive, id),
  probePreviewLink: (url) => ipcRenderer.invoke(HTML_PREVIEW_CHANNELS.probe, url),
  // On-disk Library thumbnail cache (main/libraryThumbnails.ts, #3043).
  libraryThumbGet: (path, revision) => ipcRenderer.invoke(LIBRARY_THUMBNAIL_CHANNELS.get, path, revision),
  libraryThumbPut: (path, revision, data) => ipcRenderer.invoke(LIBRARY_THUMBNAIL_CHANNELS.put, path, revision, data),
  libraryThumbCapture: (url) => ipcRenderer.invoke(LIBRARY_THUMBNAIL_CHANNELS.capture, url),
  // A file someone shared with you, kept once it is unlocked (main/sharedFiles.ts, #4720).
  saveSharedCopy: (id, name, bytes, meta) => ipcRenderer.invoke(SHARED_FILE_CHANNELS.save, id, name, bytes, meta),
  listSharedCopies: () => ipcRenderer.invoke(SHARED_FILE_CHANNELS.list),
  removeSharedCopy: (id) => ipcRenderer.invoke(SHARED_FILE_CHANNELS.remove, id),






  pluginCatalog: (refresh?: boolean) => inv(IpcChannels.pluginsCatalog, refresh ?? false),
  inspectCatalogPlugin: (id: string) => inv(IpcChannels.pluginsCatalogInspect, id),
  pluginCatalogImage: (id: string, path: string) => inv(IpcChannels.pluginsCatalogImage, id, path),
  installCatalogPlugin: (id: string, approve?: string) => inv(IpcChannels.pluginsCatalogInstall, id, approve),
  inspectGitPlugin: (url: string, ref?: string) => inv(IpcChannels.pluginsInspectGit, { url, ...(ref ? { ref } : {}) }),
  installGitPlugin: (url: string, ref?: string, approve?: string) =>
    inv(IpcChannels.pluginsInstallGit, { url, ...(ref ? { ref } : {}) }, approve),
  pluginRunTool: (id, call) => inv(IpcChannels.pluginsRunTool, id, call),
  answerPluginToolAsk: async (id, approved) => { await inv(IpcChannels.pluginsAnswerToolAsk, id, approved); },
  // Plain results, not throws: a failure's code must reach the renderer (see ChatCallResult).
  pluginChatGet: (id, chat, key) => chatCallResult(() => inv(IpcChannels.pluginsChatGet, id, chat, key)),
  pluginChatSet: (id, chat, key, value) => chatCallResult(async () => { await inv(IpcChannels.pluginsChatSet, id, chat, key, value); return null; }),
  pluginChatDelete: (id, chat, key) => chatCallResult(async () => { await inv(IpcChannels.pluginsChatDelete, id, chat, key); return null; }),
  pluginChatKeys: (id, chat) => chatCallResult(() => inv(IpcChannels.pluginsChatKeys, id, chat)),
  listExternalSkills: () => inv(IpcChannels.skillsExternal),




  connectConnector: (kind: ConnectorKind, token, settings) => inv(IpcChannels.connectorConnect, kind, token, settings),
  disconnectConnector: (kind: ConnectorKind) => inv(IpcChannels.connectorDisconnect, kind),
  fetchConnector: (kind: ConnectorKind, query) => inv(IpcChannels.connectorFetch, kind, query),
  importConnectorCli: (kind: ConnectorKind) => inv(IpcChannels.connectorImportCli, kind),


  saveGuardrail: async (rule: GuardrailRule) => {
    const settings: AppSettings = await inv(IpcChannels.settingsGet);
    const guardrails = settings.guardrails.filter((g) => g.id !== rule.id);
    guardrails.push(rule);
    const updated: AppSettings = await inv(IpcChannels.settingsUpdate, { guardrails });
    return updated.guardrails;
  },

  getLimits: (tokenKey: string, refresh?: boolean) => inv(IpcChannels.limitsGet, tokenKey, refresh),
  getLimitsProblem: (tokenKey: string) => inv(IpcChannels.limitsProblem, tokenKey),


  // A code for one route (decision 0116) rides as the second argument; none is the old call.
  startRemotePairing: (route) => (route && route !== 'auto' ? inv(IpcChannels.remotePair, null, { route }) : inv(IpcChannels.remotePair)),
  listComputers: () => inv(IpcChannels.computersList),
  refreshConnectedActivity: () => inv(IpcChannels.computersRefresh),
  pairComputer: (link) => inv(IpcChannels.computersPair, link),
  renameComputer: (id, name) => inv(IpcChannels.computersRename, id, name),
  setComputerColor: (id, color) => inv(IpcChannels.computersSetColor, id, color),
  forgetComputer: (id) => inv(IpcChannels.computersForget, id),
  setComputerIcon: (id, icon) => inv(IpcChannels.computersSetIcon, id, icon),
  computerStats: (id) => inv(IpcChannels.computersStats, id),
  computerEngineStatus: (id) => inv(IpcChannels.computersCall, id, 'engine:status', []),
  computerRead: (id, channel, args = []) => inv(IpcChannels.computersCall, id, channel, args),
  computerModelServer: (id, channel, args = []) => inv(IpcChannels.computersCall, id, channel, args),
  computerModels: (id, channel, args = []) => inv(IpcChannels.computersCall, id, channel, args),
  createSessionOn: (computerId, workspaceId, expectedProfile) => expectedProfile
    ? inv(IpcChannels.computersCreateSession, computerId, workspaceId, { expectedProfile })
    : inv(IpcChannels.computersCreateSession, computerId, workspaceId),
  connectFleetComputer: (orgId, deviceId) => inv(IpcChannels.computersConnectFleet, orgId, deviceId),
  nearbyComputers: () => inv(IpcChannels.computersNearby),
  openComputerLobby: (link) => inv(IpcChannels.computersLobbyOpen, link),
  answerComputerLobby: (pair) => inv(IpcChannels.computersLobbyAnswer, pair),
  closeComputerLobby: () => inv(IpcChannels.computersLobbyClose),
  joinComputerLobby: (found) => inv(IpcChannels.computersLobbyJoin, found),
  computerCatalog: (id) => inv(IpcChannels.computersCatalog, id),
  localRelayStatus: () => inv(IpcChannels.localRelayStatus),
  localRelayStart: () => inv(IpcChannels.localRelayStart),
  localRelayStop: () => inv(IpcChannels.localRelayStop),
  localRelaySetLan: (on) => inv(IpcChannels.localRelaySetLan, on),
  networkVisibilityStatus: () => inv(IpcChannels.networkVisibilityStatus),
  networkVisibilityStart: () => inv(IpcChannels.networkVisibilityStart),
  networkVisibilityStop: () => inv(IpcChannels.networkVisibilityStop),
  networkAskStatus: () => inv(IpcChannels.networkAskStatus),
  networkAskAnswer: (ok) => inv(IpcChannels.networkAskAnswer, ok),
  onNetworkAsk: (cb) => {
    const listener = (_: unknown, s: import('@nekko-agent/shared').NetworkAskStatus) => cb(s);
    bus.on(IpcEvents.networkAskChanged, listener);
    return () => bus.removeListener(IpcEvents.networkAskChanged, listener);
  },
  onRemoteAutomations: (cb) => {
    const listener = (_: unknown, change: import('@nekko-agent/shared').RemoteAutomationsChange) => cb(change);
    bus.on(IpcEvents.remoteAutomationsChanged, listener);
    return () => bus.removeListener(IpcEvents.remoteAutomationsChanged, listener);
  },
  // Settings → Security (SK-4): the engine verifies; WebAuthn runs in main's loopback ceremony window.
  webAuthnCeremony: (request) => ipcRenderer.invoke(WEBAUTHN_CEREMONY_CHANNEL, request),
  setStepUpHandler: (handler) => { stepUpHandler = handler; },

  getAppInfo: () => inv(IpcChannels.appInfo),
  getClaudePolicy: () => inv(IpcChannels.claudePolicy),
  getClaudeCapability: (providerId, capability) => inv(IpcChannels.claudeCapability, providerId, capability),
  getClaudePlanUsage: (providerId) => inv(IpcChannels.claudePlanUsage, providerId),
  claudeBackgroundTasks: () => inv(IpcChannels.claudeBackgroundTasks),
  acpApps: () => inv(IpcChannels.acpApps),
  acpSignIn: (appId) => inv(IpcChannels.acpSignIn, appId),
  getClaudeCodeStatus: (providerId, account) => inv(IpcChannels.claudeCodeStatus, providerId, account),
  claudeFolderTrust: (sessionId) => inv(IpcChannels.claudeFolderTrust, sessionId),
  claudeTrustFolder: (sessionId, folder, on) => inv(IpcChannels.claudeTrustFolder, sessionId, folder, on),
  detectHypergate: (port?: number) => inv(IpcChannels.mcpHypergate, port),
  connectHypergate: (port?: number) => inv(IpcChannels.mcpHypergateConnect, port),
  checkHypergate: (port?: number) => inv(IpcChannels.mcpHypergateCheck, port),
  startHypergate: (port?: number) => inv(IpcChannels.mcpHypergateStart, port),
  requestHypergateLogin: (service: string, reason?: string) => inv(IpcChannels.mcpHypergateLogin, service, reason),
  registerPushToken: () => Promise.resolve(), // desktop isn't a relay client
  checkForUpdates: (options) => (options ? inv(IpcChannels.updateCheck, options) : inv(IpcChannels.updateCheck)),
  downloadUpdate: () => inv(IpcChannels.updateDownload),
  quitAndInstall: () => inv(IpcChannels.updateInstall),

  onAgentEvent: (cb: (e: AgentEvent) => void) => {
    const listener = (_: unknown, e: AgentEvent) => cb(e);
    bus.on(IpcEvents.agentEvent, listener);
    return () => bus.removeListener(IpcEvents.agentEvent, listener);
  },
  subscribeAgentEvents: (sessionIds) => engine.subscribe(sessionIds),
  onAgentReplay: (cb) => {
    const listener = (_: unknown, r: AgentReplay) => cb(r);
    bus.on(AGENT_REPLAY, listener);
    return () => bus.removeListener(AGENT_REPLAY, listener);
  },
  onEngineRecovered: (cb) => {
    const listener = (_: unknown, crash: EngineCrash) => cb(crash);
    bus.on(IpcEvents.engineRecovered, listener);
    return () => bus.removeListener(IpcEvents.engineRecovered, listener);
  },
  onEngineDisconnected: (cb) => {
    const listener = () => cb();
    bus.on('daemon:disconnected', listener);
    return () => bus.removeListener('daemon:disconnected', listener);
  },
  onEngineLagged: (cb) => {
    const listener = () => cb();
    bus.on(ENGINE_LAGGED, listener);
    return () => bus.removeListener(ENGINE_LAGGED, listener);
  },
  onCloudStatus: (cb) => {
    const listener = (_: unknown, s: import('@nekko-agent/shared').CloudStatus) => cb(s);
    bus.on(IpcEvents.cloudStatus, listener);
    return () => bus.removeListener(IpcEvents.cloudStatus, listener);
  },
  onOAuthStatus: (cb: (s: OAuthStatus) => void) => {
    const listener = (_: unknown, s: OAuthStatus) => cb(s);
    bus.on(IpcEvents.oauthStatus, listener);
    return () => bus.removeListener(IpcEvents.oauthStatus, listener);
  },
  onConnectorAccountStatus: (cb) => {
    const listener = (_: unknown, s: import('@nekko-agent/shared').AccountSignInStatus) => cb(s);
    bus.on(IpcEvents.connectorAccountStatus, listener);
    return () => bus.removeListener(IpcEvents.connectorAccountStatus, listener);
  },
  onIndexProgress: (cb: (s: IndexStatus) => void) => {
    const listener = (_: unknown, s: IndexStatus) => cb(s);
    bus.on(IpcEvents.indexProgress, listener);
    return () => bus.removeListener(IpcEvents.indexProgress, listener);
  },
  onUpdateEvent: (cb: (u: UpdateInfo) => void) => {
    const listener = (_: unknown, u: UpdateInfo) => cb(u);
    bus.on(IpcEvents.updateEvent, listener);
    return () => bus.removeListener(IpcEvents.updateEvent, listener);
  },
  onTerminalEvent: (cb: (e: TerminalEvent) => void) => {
    const listener = (_: unknown, e: TerminalEvent) => cb(e);
    bus.on(IpcEvents.terminalEvent, listener);
    return () => bus.removeListener(IpcEvents.terminalEvent, listener);
  },
  onTerminalViewers: (cb: (e: TerminalViewersEvent) => void) => {
    const listener = (_: unknown, e: TerminalViewersEvent) => cb(e);
    bus.on(IpcEvents.terminalViewers, listener);
    return () => bus.removeListener(IpcEvents.terminalViewers, listener);
  },
  onChangesUpdated: (cb: (e: { sessionId: string }) => void) => {
    const listener = (_: unknown, e: { sessionId: string }) => cb(e);
    bus.on(IpcEvents.changesUpdated, listener);
    return () => bus.removeListener(IpcEvents.changesUpdated, listener);
  },
  onCustomizationsChanged: (cb) => {
    const listener = (_: unknown, doc: import('@nekko-agent/shared').Customizations) => cb(doc);
    bus.on(IpcEvents.customizationsChanged, listener);
    return () => bus.removeListener(IpcEvents.customizationsChanged, listener);
  },
  onNotebookChanged: (cb) => {
    const listener = (_: unknown, book: import('@nekko-agent/shared').Notebook) => cb(book);
    bus.on(IpcEvents.notebookChanged, listener);
    return () => bus.removeListener(IpcEvents.notebookChanged, listener);
  },
  onPluginsChanged: (cb) => {
    const listener = (_: unknown, e: { id: string }) => cb(e);
    bus.on(IpcEvents.pluginsChanged, listener);
    return () => bus.removeListener(IpcEvents.pluginsChanged, listener);
  },
  onPluginToolAsks: (cb) => {
    const listener = () => cb();
    bus.on(IpcEvents.pluginToolAsk, listener);
    bus.on(IpcEvents.pluginToolAskDone, listener);
    return () => { bus.removeListener(IpcEvents.pluginToolAsk, listener); bus.removeListener(IpcEvents.pluginToolAskDone, listener); };
  },
  onGitChanged: (cb) => {
    const listener = (_: unknown, e: { path: string }) => cb(e);
    bus.on(IpcEvents.gitChanged, listener);
    return () => bus.removeListener(IpcEvents.gitChanged, listener);
  },
  onComputerLobby: (cb) => {
    const listener = (_: unknown, e: import('@nekko-agent/shared').ComputerLobbyEvent) => cb(e);
    bus.on(IpcEvents.computersLobby, listener);
    return () => bus.removeListener(IpcEvents.computersLobby, listener);
  },
  onFleetAllocation: (cb) => {
    const listener = (_: unknown, now: import('@nekko-agent/shared').FleetAllocationEvent) => cb(now);
    bus.on(IpcEvents.fleetAllocationChanged, listener);
    return () => bus.removeListener(IpcEvents.fleetAllocationChanged, listener);
  },
  onComputersUpdated: (cb) => {
    const listener = () => cb();
    bus.on(IpcEvents.computersUpdated, listener);
    return () => bus.removeListener(IpcEvents.computersUpdated, listener);
  },
  onTasksUpdated: (cb) => {
    const listener = (_: unknown, tasks: import('@nekko-agent/shared').AutomationTask[]) => cb(tasks);
    bus.on(IpcEvents.tasksUpdated, listener);
    return () => bus.removeListener(IpcEvents.tasksUpdated, listener);
  },
  onSimulatorsUpdated: (cb) => {
    const listener = (_: unknown, e: import('@nekko-agent/shared').SimulatorsUpdated) => cb(e ?? {});
    bus.on(IpcEvents.simulatorsUpdated, listener);
    return () => bus.removeListener(IpcEvents.simulatorsUpdated, listener);
  },
  onBackgroundUpdated: (cb) => {
    const listener = (_: unknown, state: import('@nekko-agent/shared').BackgroundState) => cb(state);
    bus.on(IpcEvents.backgroundUpdated, listener);
    return () => bus.removeListener(IpcEvents.backgroundUpdated, listener);
  },
  onTrainingUpdated: (cb) => {
    const listener = (_: unknown, runs: import('@nekko-agent/shared').TrainingRun[]) => cb(runs);
    bus.on(IpcEvents.trainingUpdated, listener);
    return () => bus.removeListener(IpcEvents.trainingUpdated, listener);
  },
  onTodosUpdated: (cb) => {
    const listener = (_: unknown, book: import('@nekko-agent/shared').TodoBook) => cb(book);
    bus.on(IpcEvents.todosUpdated, listener);
    return () => bus.removeListener(IpcEvents.todosUpdated, listener);
  },
  onWorkflowsUpdated: (cb) => {
    const listener = (_: unknown, snapshot: import('@nekko-agent/shared').WorkflowsSnapshot) => cb(snapshot);
    bus.on(IpcEvents.workflowsUpdated, listener);
    return () => bus.removeListener(IpcEvents.workflowsUpdated, listener);
  },
  onImageChanged: (cb) => {
    const listener = (_: unknown, view: import('@nekko-agent/shared').ImageView) => cb(view);
    bus.on(IpcEvents.runnerImageChanged, listener);
    return () => bus.removeListener(IpcEvents.runnerImageChanged, listener);
  },
  onLinuxImageChanged: (cb) => {
    const listener = (_: unknown, view: import('@nekko-agent/shared').LinuxImageView) => cb(view);
    bus.on(IpcEvents.runnerLinuxImageChanged, listener);
    return () => bus.removeListener(IpcEvents.runnerLinuxImageChanged, listener);
  },
  onRunnersChanged: (cb) => {
    const listener = (_: unknown, views: import('@nekko-agent/shared').RunnerView[]) => cb(views);
    bus.on(IpcEvents.runnerChanged, listener);
    return () => bus.removeListener(IpcEvents.runnerChanged, listener);
  },
  onGithubSetupChanged: (cb) => {
    const listener = (_: unknown, view: import('@nekko-agent/shared').GithubSetupView) => cb(view);
    bus.on(IpcEvents.runnerGithubChanged, listener);
    return () => bus.removeListener(IpcEvents.runnerGithubChanged, listener);
  },
  onDownloadsUpdated: (cb) => {
    const listener = (_: unknown, jobs: import('@nekko-agent/shared').DownloadJob[]) => cb(jobs);
    bus.on(IpcEvents.downloadsUpdated, listener);
    return () => bus.removeListener(IpcEvents.downloadsUpdated, listener);
  },
  onLimitsUpdated: (cb: (e: { tokenKey: string; limits: SubscriptionLimits }) => void) => {
    const listener = (_: unknown, e: { tokenKey: string; limits: SubscriptionLimits }) => cb(e);
    bus.on(IpcEvents.limitsUpdated, listener);
    return () => bus.removeListener(IpcEvents.limitsUpdated, listener);
  },
  onModelsUpdated: (cb: (e: { providerId: string }) => void) => {
    const listener = (_: unknown, e: { providerId: string }) => cb(e);
    bus.on(IpcEvents.modelsUpdated, listener);
    return () => bus.removeListener(IpcEvents.modelsUpdated, listener);
  },
  openTerminalStream: (id, handlers) => engine.openTerminal(id, handlers),
  onDeepLink: (cb: (url: string) => void) => {
    const listener = (_: unknown, url: string) => cb(url);
    bus.on(IpcEvents.deepLink, listener);
    return () => bus.removeListener(IpcEvents.deepLink, listener);
  },
  onVoiceLockStop: (cb: () => void) => {
    const listener = () => cb();
    bus.on(IpcEvents.voiceLockStop, listener);
    return () => bus.removeListener(IpcEvents.voiceLockStop, listener);
  },
};

contextBridge.exposeInMainWorld('nekko', api);

// Presenter mode (NEKKO_PRESENTER=1): the renderer masks these names, emails
// and key-shaped text outside Settings, for screen recordings.
if (process.env.NEKKO_PRESENTER === '1') {
  contextBridge.exposeInMainWorld('nekkoPresenter', { user: userInfo().username, home: homedir(), host: hostname() });
}

/**
 * The window-chrome bridge, separate from the app API on purpose: `NekkoApi`
 * is the contract the web transport also implements, and a browser tab has no
 * title bar to draw. Its absence is how the renderer knows it isn't in the
 * desktop shell.
 */
const chrome: WindowChromeBridge = {
  serviceControl: (action) => ipcRenderer.invoke(SERVICE_CONTROL_CHANNEL, action),
  reportNotificationVisibility: report => { if (process.isMainFrame) ipcRenderer.send(NOTIFICATION_VISIBILITY_CHANNEL, report); },
  postBillingNotice: (kind, id) => { if (process.isMainFrame) ipcRenderer.send(BILLING_NOTICE_CHANNEL, kind, id); },
  reportLanguage: (lang, pack) => { if (process.isMainFrame) ipcRenderer.send(LANGUAGE_CHANNEL, lang, pack); },
  deepLinksReady: () => { if (process.isMainFrame) ipcRenderer.send(DEEP_LINKS_READY_CHANNEL); },
  platform: process.platform,
  systemLanguages: process.argv.find((a) => a.startsWith(SYSTEM_LANGUAGES_ARG))?.slice(SYSTEM_LANGUAGES_ARG.length).split(',').filter(Boolean) ?? [],
  titleBarHeight: TITLEBAR_HEIGHT,
  setTitleBarOverlay: (theme: TitleBarOverlayTheme) => ipcRenderer.send(TITLEBAR_OVERLAY_CHANNEL, theme),
  setPageZoom: (factor) => { if (Number.isFinite(factor) && factor >= 0.8 && factor <= 1.5) webFrame.setZoomFactor(factor); },
  onPageReloading: (listener) => { ipcRenderer.on(PAGE_RELOADING_EVENT, (_event, fadeMs: number) => listener(fadeMs)); },
  lastFrameInput: () => ipcRenderer.invoke(FRAME_INPUT_CHANNEL),
  spellingSuggestions: (word) => {
    if (!process.isMainFrame || typeof word !== 'string' || word.length > 128 || !/^\p{L}[\p{L}\p{M}'’]*$/u.test(word)) return [];
    return [...new Set(webFrame.getWordSuggestions(word))].filter(suggestion => suggestion && suggestion !== word).slice(0, 3);
  },
  displays: {
    displayId: process.argv.find((a) => a.startsWith(DISPLAY_ARG))?.slice(DISPLAY_ARG.length) ?? null,
    list: () => ipcRenderer.invoke(DISPLAYS_LIST_CHANNEL),
    toggle: (id, on, reducedMotion) => ipcRenderer.invoke(DISPLAYS_TOGGLE_CHANNEL, id, on, reducedMotion),
    setPlacement: (placement) => ipcRenderer.invoke(DISPLAYS_PLACEMENT_CHANNEL, placement),
    toggleDesktop: (id, on) => ipcRenderer.invoke(DISPLAYS_DESKTOP_CHANNEL, id, on),
    setSpacesMode: (mode) => ipcRenderer.invoke(DISPLAYS_SPACES_MODE_CHANNEL, mode),
    go: (target) => ipcRenderer.invoke(DISPLAYS_GO_CHANNEL, target),
    report: (panes) => { if (process.isMainFrame) ipcRenderer.send(DISPLAYS_REPORT_CHANNEL, panes); },
    claim: (sessionId, mode) => ipcRenderer.invoke(DISPLAYS_CLAIM_CHANNEL, sessionId, mode),
    onChange: (cb) => {
      const listener = (_: unknown, state: DisplaysState) => cb(state);
      ipcRenderer.on(DISPLAYS_CHANGED_EVENT, listener);
      return () => { ipcRenderer.removeListener(DISPLAYS_CHANGED_EVENT, listener); };
    },
    onPlaced: (cb) => {
      const listener = (_: unknown, sessionId: string) => cb(sessionId);
      ipcRenderer.on(DISPLAYS_PLACED_EVENT, listener);
      return () => { ipcRenderer.removeListener(DISPLAYS_PLACED_EVENT, listener); };
    },
  },
  screenAccess: {
    state: () => ipcRenderer.invoke(SCREEN_ACCESS_STATE_CHANNEL),
    request: () => ipcRenderer.invoke(SCREEN_ACCESS_REQUEST_CHANNEL),
    openSettings: () => ipcRenderer.invoke(SCREEN_ACCESS_SETTINGS_CHANNEL),
    onNeeded: (cb) => {
      const listener = (_: unknown, needed: ScreenAccessNeeded) => cb(needed);
      ipcRenderer.on(SCREEN_ACCESS_NEEDED_EVENT, listener);
      return () => { ipcRenderer.removeListener(SCREEN_ACCESS_NEEDED_EVENT, listener); };
    },
  },
};

contextBridge.exposeInMainWorld('nekkoChrome', chrome);
