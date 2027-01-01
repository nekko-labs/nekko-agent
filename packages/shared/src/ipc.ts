/** IPC channel contracts between renderer and main. */

import type { AppSettings, Profile, ProfileCopy, ProfileDeleted, ProfilesState, SessionsMoved, SettingsScope, SharedFolder, UsageSummary } from './settings.js';
import type { ProviderConfig, ModelInfo } from './models.js';
import type { Session, SendOptions, AgentEvent, PendingInput, ReplySuggestions, ImportBatch, ImportPreview, ImportReceipt, ImportRequest, ImportUndoResult } from './chat.js';
import type { ChatCallResult } from './chat-store.js';
import type { TerminalInfo, TerminalSnapshot, ShellOption, SshHost } from './terminal.js';
import type { ContextBundle } from './context.js';
import type { MemoryEntry, MemoryScope } from './memory.js';
import type { CreateDependencyProject, DependencyProject, DependencyProjectSetup, WorkspaceFolder, IndexStatus, SearchHit, IndexedFile } from './workspace.js';
import type {
  DirEntry,
  FileContent,
  FileCopy,
  VideoPart,
  FileChange,
  LineComment,
  RemoteImage,
  ScopedFile,
  ScopedListing,
  ScopedRoot,
  ScopedSearch,
  ScopedWriteResult,
} from './files.js';
import type { LogInfo, LogRead, LogReadOptions } from './logs.js';
import type { DesignBoard, DesignPage, GenerateDesignInput } from './design.js';
import type { SharedCopy, SharedCopyMeta } from './shared-files.js';
import type { AutomationTask, NewTask } from './tasks.js';
import type { TrainingRun, NewTrainingRun } from './training.js';
import type { NewWorkflow, Workflow, WorkflowEvent, WorkflowRun, WorkflowsSnapshot } from './workflows.js';
import type { ConnectRequest, ForkApproval, GithubAccounts, GithubSetupView, GithubStartRequest, ImageBuildRequest, ImagePlan, ImageView, JobAction, LinuxImageView, RunnerSettings, RunnerView } from './runners.js';
import type { AccountBeginOptions, AccountChoice, AccountPatch, AccountProvider, AccountProviderAvailability, AccountSignInSession, AccountSignInStatus, ConnectorAccount, ConnectorConfig, ConnectorKind, ConnectorResource, DetectedConnectors, RepoExclusions } from './connectors.js';
import type {
  AgentToolId,
  AgentToolStatus,
  SubagentInstallResult,
  SubagentSnippet,
  SubagentTarget,
} from './integrations.js';
import type { GuardrailRule } from './guardrails.js';
import type { OAuthProvider, OAuthSessionInfo, OAuthStatus } from './oauth.js';
import type { SubscriptionLimits } from './limits.js';
import type { AppInfo, UpdateInfo } from './update.js';
import type { BenchResultsResponse } from './benchmarks.js';

/**
 * The arguments a window's `getSession(id, opts)` sends: the id alone (every
 * picture a data URL), or with `{ pictures: 'refs' }` when asked, so the chat
 * comes back with `nekko-blob:` references (decision 0072). A chat on another
 * computer (`@computer:id`) always sends the id alone: that computer does not
 * keep its pictures here.
 */
export function sessionGetArgs(id: string, opts?: { pictures?: 'refs' | 'inline' }): [string] | [string, { pictures: 'refs' }] {
  return opts?.pictures === 'refs' && !id.startsWith('@') ? [id, { pictures: 'refs' }] : [id];
}

/** Only portable pending media; never attach a device-local path to a draft. */
export interface ComposerDraft {
  text: string;
  images: string[];
  videos: string[];
}

export interface DependencySetupStatus {
  status: 'pending' | 'running' | 'ready' | 'canceled' | 'failed';
  recipeId: string;
  reuse: 'private';
  projectReusePending: boolean;
  steps: { workspaceId: string; cwd: string; command: string }[];
}

export interface DependencyCacheStorage {
  logicalBytes: number;
  maxBytes: number;
}

export type DependencyPilotOption = 'restore' | 'seed' | 'warmRust';

export interface DependencyPilotStatus {
  recipeId: string;
  options: DependencyPilotOption[];
}

type DependencyPreparationScope = { sessionId: string; workspaceId: string };
export type DependencyPreparationRequest = DependencyPreparationScope & (
  | { action: 'status' | 'storage' | 'pilotStatus' }
  | { action: 'run'; recipeId: string; confirm: true }
  | { action: 'cancel'; recipeId: string }
  | { action: 'clearIdle'; confirm: true }
  | { action: 'setBudget'; maxBytes: number; confirm: true }
  | { action: 'pilot'; option: DependencyPilotOption; recipeId: string; confirm: true }
);

type DependencyPreparationResult<A> = A extends 'status' | 'run' | 'cancel' ? DependencySetupStatus
  : A extends 'storage' | 'clearIdle' | 'setBudget' ? DependencyCacheStorage
  : A extends 'pilotStatus' ? DependencyPilotStatus
  : unknown;

/** Invoke (request/response) channels. */
export const IpcChannels = {
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  /** The profile registry (spec/platform/profiles.md): the daemon is its only writer. */
  profilesList: 'profiles:list',
  profilesCreate: 'profiles:create',
  profilesRename: 'profiles:rename',
  profilesRecolor: 'profiles:recolor',
  profilesSetActive: 'profiles:setActive',
  profilesDelete: 'profiles:delete',
  profilesSharedFolders: 'profiles:sharedFolders',
  profilesResolveSharedFolder: 'profiles:resolveSharedFolder',
  /** Move to profile: the user's act only. */
  sessionsMove: 'sessions:move',

  providersList: 'providers:list',
  providersSave: 'providers:save',
  providersRemove: 'providers:remove',
  providersDiscover: 'providers:discover',
  providersProbe: 'providers:probe',
  providersTest: 'providers:test',
  providersTestConfig: 'providers:testConfig',
  /** Provider setup from a phone (decision 0016): the computer's sealing key, a sealed save, one provider's switch. */
  providersSealKey: 'providers:sealKey',
  providersSaveSealed: 'providers:saveSealed',
  providersSetEnabled: 'providers:setEnabled',

  modelsList: 'models:list',
  modelsListStatus: 'models:listStatus',
  modelPull: 'model:pull',
  modelLoad: 'model:load',
  modelRecover: 'model:recover',
  modelUnload: 'model:unload',
  lmsProbe: 'lms:probe',
  serverStop: 'server:stop',
  runtimeStatus: 'runtime:status',
  runtimeStart: 'runtime:start',
  runtimeStop: 'runtime:stop',
  runtimeLoad: 'runtime:load',
  runtimeFacts: 'runtime:facts',
  runtimePlan: 'runtime:plan',
  runtimeAutoFit: 'runtime:autoFit',
  runtimePlace: 'runtime:place',
  runtimeRecommend: 'runtime:recommend',

  engineStatus: 'engine:status',
  engineInstallPreview: 'engine:installPreview',
  engineGenerateImage: 'engine:generateImage',
  engineInstall: 'engine:install',
  engineInstallLatest: 'engine:installLatest',
  engineUninstall: 'engine:uninstall',
  engineSettingsSave: 'engine:settings',
  engineModelSetup: 'engine:modelSetup',
  engineModels: 'engine:models',
  engineImportModel: 'engine:importModel',
  engineDeleteModel: 'engine:deleteModel',
  engineSaveModelPreset: 'engine:saveModelPreset',
  engineCatalog: 'engine:catalog',
  engineCatalogModel: 'engine:catalogModel',
  engineCatalogDetail: 'engine:catalogDetail',
  engineCatalogChecks: 'engine:catalogChecks',
  /** The curated run-option combos for a model (or all models when unfiltered). */
  engineRunOptions: 'engine:runOptions',
  /** Queue the base + drafter downloads for a pinned run-option combo. */
  engineDownloadRunOption: 'engine:downloadRunOption',
  engineDownloadModel: 'engine:downloadModel',
  engineDownloadCompanions: 'engine:downloadCompanions',
  engineVisionFile: 'engine:visionFile',
  engineImageCompanions: 'engine:imageCompanions',
  engineDownloadImageCompanions: 'engine:downloadImageCompanions',
  decisionsCatalog: 'decisions:catalog',
  decisionsModels: 'decisions:models',
  decisionsDownload: 'decisions:download',
  decisionsDelete: 'decisions:delete',
  decisionsAddFolder: 'decisions:addFolder',
  decisionsStatus: 'decisions:status',
  decisionsLoad: 'decisions:load',
  decisionsUnload: 'decisions:unload',
  decisionsRun: 'decisions:run',
  decisionsCheckTypesafe: 'decisions:checkTypesafe',
  engineSetResidentTtl: 'engine:residentTtl',
  engineSetAutoload: 'engine:autoload',
  engineFolders: 'engine:folders',
  engineFoldersSave: 'engine:foldersSave',
  apiServerStatus: 'apiServer:status',
  apiServerSave: 'apiServer:save',
  apiServerNewToken: 'apiServer:newToken',
  apiServerRevokeToken: 'apiServer:revokeToken',
  cliInstallStatus: 'cli:installStatus',
  cliInstall: 'cli:install',

  engineDownloads: 'engine:downloads',
  engineCancelDownload: 'engine:cancelDownload',
  engineDismissDownload: 'engine:dismissDownload',

  machineReadiness: 'machine:readiness',
  machineProfile: 'machine:profile',
  /** One phone-safe read for a computer's page: version, hardware, live stats, the model server (2026-10-24). */
  machineSummary: 'machine:summary',
  machineRecommendations: 'machine:recommendations',
  /** Background automations on a local model, and how many are paused for the user. */
  backgroundState: 'background:state',
  machineDismissNudge: 'machine:dismissNudge',
  /** How fast each build on a model's page runs here: decode, prefill and the average reply (2026-12-05). */
  machineSpeedEstimates: 'machine:speedEstimates',
  /** Whether memory is low, which app holds the most, and what Nekko holds (the tray's low-memory prompt). */
  memoryState: 'memory:state',
  /** Ask an app to close as a person would, so it can still ask to save. Never Nekko's own or the system's. */
  memoryCloseApp: 'memory:closeApp',
  /** Shut down every loaded local model, mid-reply or kept resident: the low-memory prompt's "Shut down Nekko's local models". */
  engineUnloadAll: 'engine:unloadAll',
  /** The loaded local models, how many are replying, and what their processes hold: what shutting them down frees. */
  engineMemory: 'engine:memory',
  /** What Nekko knows about an app's config file, and what it has changed there (#3774). */
  appConfigStatus: 'appconfig:status',
  /** The change Nekko would make to an app's config, with a diff. Writes nothing. */
  appConfigPlan: 'appconfig:plan',
  /** Write a reviewed change (backup first), or `undo:<action>` to put it back. */
  appConfigApply: 'appconfig:apply',
  /** Which agent apps are installed, and their versions (the Agent apps page, #3775). Never installs. */
  agentAppsDetect: 'agentapps:metadata',
  gpuStats: 'gpu:stats',
  /** Whether someone is using this computer (input, a chat they started), for background work and New chat's machine pick. */
  activityState: 'activity:state',
  systemStats: 'system:stats',
  /** The web pages served on this computer (dev servers), for the Agents panel's Browsers view (#2824). Local only. */
  serversList: 'servers:list',
  /** Booted iOS simulators and Android emulators, their CPU and the chat that last used each (#2814). */
  simulatorsState: 'simulators:state',
  /** Every process Nekko started, grouped by the chat, terminal, model or connector it was started for, and the app's own (#4008). */
  processesList: 'processes:list',
  /** End one of Nekko's processes and everything under it. */
  processesStop: 'processes:stop',
  /** Shut a booted simulator down; iOS can be booted again (`simulators:boot`) as the Undo. */
  simulatorsShutdown: 'simulators:shutdown',
  simulatorsBoot: 'simulators:boot',
  /** Bring Simulator.app forward on a device. */
  simulatorsOpen: 'simulators:open',
  /** A screenshot of a device's screen, read on demand for the chat's Simulator panel. */
  simulatorsScreenshot: 'simulators:screenshot',
  /** The phone's Monitors pane (FD-1): answered by the phone gate from the other monitor, chat and automation reads. */
  monitorSummary: 'monitor:summary',
  // #5832: a phone's own reads, answered by its gate (phone-automations.ts). The desktop reads `workflows:list`.
  automationsAccess: 'automations:access',
  automationsFile: 'automations:file',
  automationsFlow: 'automations:flow',
  automationsWaiting: 'automations:waiting',

  sessionsList: 'sessions:list',
  sessionNextWatch: 'session:nextWatch',
  sessionWatches: 'session:watches',
  sessionCancelWatch: 'session:cancelWatch',
  sessionsSummaries: 'sessions:summaries',
  /** The chat finder's index: chats' searchable text only, kept per file version by the daemon. */
  sessionsFinderText: 'sessions:finderText',
  sessionCreate: 'session:create',
  sessionGet: 'session:get',
  /** One picture a chat names as `nekko-blob:<name>`, as a data URL (`session:blob`). */
  sessionBlob: 'session:blob',
  sessionDelete: 'session:delete',
  sessionGetComposerDraft: 'session:getComposerDraft',
  sessionSetComposerDraft: 'session:setComposerDraft',
  sessionSetWorkspace: 'session:setWorkspace',
  sessionSetSupportingWorkspaces: 'session:setSupportingWorkspaces',
  chatSend: 'chat:send',
  chatPrepareDependencies: 'chat:prepareDependencies',
  localClipFrame: 'chat:localClipFrame',
  photoFields: 'chat:photoFields',
  photoReceipts: 'chat:photoReceipts',
  chatGenerateImage: 'chat:generateImage',
  chatNarrate: 'chat:narrate',
  chatNarrateRedo: 'chat:narrateRedo',
  chatNarrateRedoAll: 'chat:narrateRedoAll',
  chatNarrateVersion: 'chat:narrateVersion',
  chatVoiceOverRedo: 'chat:voiceOverRedo',
  chatVoiceOverRedoAll: 'chat:voiceOverRedoAll',
  chatVoiceOverVersion: 'chat:voiceOverVersion',
  chatVoiceOverFit: 'chat:voiceOverFit',
  chatTranscribe: 'chat:transcribe',
  chatConvert: 'chat:convert',
  chatEditRecording: 'chat:editRecording',
  chatVoiceOver: 'chat:voiceOver',
  /** A phone's voice turn: the computer picks the chat's own attachment (phone-access-voice.ts). */
  chatVoiceTurn: 'chat:voiceTurn',
  sessionImages: 'session:images',
  /** A chat of another computer read a page at a time, newest first (`session:page`, #3439; served by the daemon). */
  sessionPage: 'session:page',
  /** The rest of a tool's output that arrived cut (`session:toolOutput`, of a chat on another computer). */
  sessionToolOutput: 'session:toolOutput',
  /** A phone opening one photo a user attached, full size (`session:photo`, served by the daemon). */
  sessionPhoto: 'session:photo',
  chatAbort: 'chat:abort',
  taskStop: 'chat:task-stop',
  taskBackground: 'chat:task-background',
  chatCompact: 'chat:compact',
  chatCancelCompaction: 'chat:cancelCompaction',
  chatQueue: 'chat:queue',
  chatDequeue: 'chat:dequeue',
  /** Change or remove a queued prompt, checked against the text the editor showed (a phone's queue). */
  chatEditQueued: 'chat:editQueued',
  chatInterruptQueued: 'chat:interruptQueued',
  chatSendQueued: 'chat:sendQueued',
  chatSteer: 'chat:steer',
  chatSuggest: 'chat:suggest',
  resourceQueue: 'resource:queue',
  chatFillPrompt: 'chat:fillPrompt',
  nextUpBrief: 'nextUp:brief',
  /** The person's to-dos and notes (todos.rs): read, save on a revision, bring in the old browser lists once. */
  todosGet: 'todos:get',
  todosSave: 'todos:save',
  todosImport: 'todos:import',
  toolApprove: 'tool:approve',
  chatAnswer: 'chat:answer',
  chatProvideSecret: 'chat:provideSecret',
  /** A reply's secure run card (secure_run.rs): read its block, poll it, run it, end it. */
  chatSecureRunCard: 'chat:secureRunCard',
  chatSecureRunState: 'chat:secureRunState',
  chatSecureRun: 'chat:secureRun',
  chatSecureRunEnd: 'chat:secureRunEnd',
  chatSecureRunKey: 'chat:secureRunKey',
  chatSecureRunTrash: 'chat:secureRunTrash',
  chatPending: 'chat:pending',
  chatRunning: 'chat:running',
  chatSubscriptionLoad: 'chat:subscriptionLoad',
  /** Working chats by agent-loop phase, for the `npm run dev` status line. */
  chatActivity: 'chat:activity',

  terminalsList: 'terminals:list',
  terminalShells: 'terminal:shells',
  terminalCreate: 'terminal:create',
  terminalSnapshot: 'terminal:snapshot',
  terminalUpdate: 'terminal:update',
  terminalWrite: 'terminal:write',
  terminalResize: 'terminal:resize',
  terminalRun: 'terminal:run',
  terminalSignal: 'terminal:signal',
  terminalClose: 'terminal:close',
  /** The last N bytes of scroll-back (64 KB by default, 512 KB at most), cut cleanly. */
  terminalTail: 'terminal:tail',
  /** Host aliases from the computer's ~/.ssh/config, for display. */
  sshHosts: 'ssh:hosts',
  /** A terminal running the system `ssh` to one of those aliases. */
  sshOpen: 'ssh:open',

  contextPreview: 'context:preview',
  contextToggle: 'context:toggle',
  contextSetPrefs: 'context:setPrefs',
  contextPromptProfiles: 'context:promptProfiles',
  sessionSetAttachments: 'session:setAttachments',
  specBuild: 'spec:build',
  specBuildDoc: 'spec:buildDoc',
  specReadDocs: 'spec:readDocs',
  specSetMethodology: 'spec:setMethodology',
  specToggleTask: 'spec:toggleTask',
  specSetLinked: 'spec:setLinked',
  specPath: 'spec:path',
  sessionSetOptions: 'session:setOptions',
  sessionTruncate: 'session:truncate',
  sessionsClear: 'sessions:clear',
  sessionsPurgeArchived: 'sessions:purgeArchived',
  sessionsPreviewImport: 'sessions:previewImport',
  sessionsImport: 'sessions:import',
  sessionsUndoImport: 'sessions:undoImport',
  sessionsImportBatches: 'sessions:importBatches',
  sessionsHistoryUsage: 'sessions:historyUsage',
  sessionsClearHistory: 'sessions:clearHistory',
  sessionFork: 'session:fork',
  settingsReset: 'settings:reset',
  fontsList: 'fonts:list',
  dataWipe: 'data:wipe',
  toolsList: 'tools:list',

  // Transport-local (handled by Electron main / web-client, not the host dispatcher)
  dialogOpenFiles: 'dialog:openFiles',
  openPath: 'shell:openPath',

  memoryList: 'memory:list',
  memorySave: 'memory:save',
  memoryDelete: 'memory:delete',

  dependencyProjectSetup: 'dependencyProjects:setup',
  dependencyProjectCreate: 'dependencyProjects:create',
  workspaceList: 'workspace:list',
  workspaceAdd: 'workspace:add',
  workspaceAddByPath: 'workspace:addByPath',
  reposList: 'repos:list',
  reposClone: 'repos:clone',
  reposSetSandbox: 'repos:setSandbox',
  reposSuggestFolder: 'repos:suggestFolder',
  /** Saved modes for a paired phone (decision 0187): the computer builds the chat's settings and edits the list. */
  /** Saved Voice, Photo and Video configurations for a paired phone: the computer builds the chat's settings. */
  mediaConfigurationsApply: 'mediaConfigurations:apply',
  mediaConfigurationsDelete: 'mediaConfigurations:delete',
  mediaConfigurationsSave: 'mediaConfigurations:save',
  mediaConfigurationsSetDefault: 'mediaConfigurations:setDefault',
  savedModesApply: 'savedModes:apply',
  savedModesEdit: 'savedModes:edit',
  workspaceRemove: 'workspace:remove',
  workspaceIndex: 'workspace:index',
  workspaceIndexStatus: 'workspace:indexStatus',
  workspaceSearch: 'workspace:search',
  workspaceFiles: 'workspace:files',
  workspaceGitStatus: 'workspace:gitStatus',
  workspaceIcon: 'workspace:icon',
  workspaceProjectKey: 'workspace:projectKey',
  repoLocate: 'repo:locate',
  workspaceChatProject: 'workspace:chatProject',
  workspacePreviewProjectIconPublish: 'workspace:previewProjectIconPublish',
  workspacePublishProjectIcon: 'workspace:publishProjectIcon',
  sandboxConfigure: 'sandbox:configure',
  sandboxStatus: 'sandbox:status',
  sandboxCleanup: 'sandbox:cleanup',
  sandboxDiff: 'sandbox:diff',
  sandboxApplyDiff: 'sandbox:applyDiff',
  chatWorktreesList: 'chatWorktrees:list',
  chatWorktreesRemove: 'chatWorktrees:remove',
  storageUsage: 'storage:usage',
  storageDisk: 'storage:disk',
  storageIdleWorktrees: 'storage:idleWorktrees',
  storageWorktreeOutputs: 'storage:worktreeOutputs',
  storageMergedReminder: 'storage:mergedReminder',
  storageRemoveWorktrees: 'storage:removeWorktrees',
  storageRunnerImages: 'storage:runnerImages',
  storageRemoveRunnerImage: 'storage:removeRunnerImage',
  storageDevTools: 'storage:devTools',
  storageCleanDevTool: 'storage:cleanDevTool',
  storageDockerPrune: 'storage:dockerPrune',
  storageCompactDocker: 'storage:compactDocker',
  storageAgentItems: 'storage:agentItems',
  storageRemoveAgentItem: 'storage:removeAgentItem',

  fileRead: 'file:read',
  fileImageThumbnail: 'file:imageThumbnail',
  fileImageThumbnails: 'file:imageThumbnails',
  fileVideoPart: 'file:videoPart',
  fileWrite: 'file:write',
  dirList: 'dir:list',
  /** Files in a chat's or saved folder, relative to it, secrets hidden (IO-33 FA-1). */
  filesList: 'files:list',
  filesSearch: 'files:search',
  filesRead: 'files:read',
  filesWrite: 'files:write',
  /** The app's, the engine's and each chat's agent logs, redacted (IO-33 FA-5). */
  logsList: 'logs:list',
  logsRead: 'logs:read',
  /** What the agent linked in a chat, for a phone (#1095): a linked file or a page's asset, and a linked local preview server. */
  artifactRead: 'artifact:read',
  previewFetch: 'preview:fetch',
  /** What Privacy Shield would hide from a cloud model in a chat and its draft. */
  privacyPreview: 'privacy:preview',
  attachmentImport: 'attachment:import',
  attachmentInspect: 'attachment:inspect',
  ocrStatus: 'ocr:status',
  ocrInstall: 'ocr:install',
  ocrCancelInstall: 'ocr:cancel',
  ocrUninstall: 'ocr:uninstall',
  ocrRead: 'ocr:read',
  attachmentNormalizeHeic: 'attachment:normalizeHeic',
  /** A phone's clip, in pieces (#2777); the daemon answers it. */
  attachmentUpload: 'attachment:upload',
  imageFetch: 'image:fetch',

  changesList: 'changes:list',
  auditRead: 'audit:read',
  changeAccept: 'changes:accept',
  changeAcceptAll: 'changes:acceptAll',

  prSessionList: 'pr:sessionList',
  /** `pr:sessionList` for several chats at once: `{ [chatId]: PrInfo[] }`. */
  prSessionListMany: 'pr:sessionListMany',
  prDiff: 'pr:diff',
  prAction: 'pr:action',
  prContinueStack: 'pr:continueStack',
  prLinkStack: 'pr:linkStack',
  prCreate: 'pr:create',
  prChecks: 'pr:checks',
  prInfo: 'pr:info',

  // The Git panel (`git-panel.ts`): open PRs across hosts, merge, comments, cleanup.
  gitPanelPrs: 'gitPanel:prs',
  gitPanelThreads: 'gitPanel:threads',
  gitPanelComment: 'gitPanel:comment',
  gitPanelResolve: 'gitPanel:resolve',
  gitPanelMerge: 'gitPanel:merge',
  gitPanelHygiene: 'gitPanel:hygiene',
  gitPanelCleanup: 'gitPanel:cleanup',
  gitPanelUndoCleanup: 'gitPanel:undoCleanup',

  gitDiff: 'git:diff',
  gitLog: 'git:log',
  gitShow: 'git:show',
  gitBranches: 'git:branches',
  gitCompare: 'git:compare',
  gitStage: 'git:stage',
  gitUnstage: 'git:unstage',
  gitCommit: 'git:commit',
  gitCommitMessage: 'git:commitMessage',
  gitPush: 'git:push',
  gitSwitch: 'git:switch',
  gitMergeAbort: 'git:mergeAbort',

  commentsList: 'comments:list',
  commentAdd: 'comment:add',
  commentResolve: 'comment:resolve',

  designGet: 'design:get',
  designAddPage: 'design:addPage',
  designUpdatePage: 'design:updatePage',
  designRemovePage: 'design:removePage',
  designAddNote: 'design:addNote',
  designResolveNote: 'design:resolveNote',
  designGenerate: 'design:generate',

  skillsInstalled: 'skills:installed',
  skillsExternal: 'skills:external',
  skillsTargets: 'skills:targets',
  /** Every skill a chat can run by name, with templates (a phone receives them without). */
  skillsRunnable: 'skills:runnable',
  skillInstall: 'skill:install',
  skillUninstall: 'skill:uninstall',

  /** Plugins (#4324 to #4326): the engine owns them. */
  pluginsList: 'plugins:list',
  pluginsInspect: 'plugins:inspect',
  pluginsInstall: 'plugins:install',
  pluginsSetEnabled: 'plugins:setEnabled',
  pluginsRemove: 'plugins:remove',
  pluginsContributions: 'plugins:contributions',
  pluginsLanguages: 'plugins:languages',
  pluginsLog: 'plugins:log',
  pluginsClaudeCode: 'plugins:claudeCode',
  pluginsCatalog: 'plugins:catalog',
  pluginsCatalogInspect: 'plugins:catalogInspect',
  pluginsCatalogImage: 'plugins:catalogImage',
  pluginsCatalogInstall: 'plugins:catalogInstall',
  pluginsRefreshKillList: 'plugins:refreshKillList',
  /** From a Git URL (#4825): `{ url, ref? }`, then `approve?`. Not offered to phones. */
  pluginsInspectGit: 'plugins:inspectGit',
  pluginsInstallGit: 'plugins:installGit',
  pluginsSurfaces: 'plugins:surfaces',
  /** tools:run (#4334): a plugin's tool run, its folders and policy, and the questions waiting. */
  pluginsRunTool: 'plugins:runTool',
  pluginsToolAccess: 'plugins:toolAccess',
  pluginsSetToolAccess: 'plugins:setToolAccess',
  pluginsToolAsks: 'plugins:toolAsks',
  pluginsAnswerToolAsk: 'plugins:answerToolAsk',
  /** A chat panel's data for one chat (#5069): the engine keeps it in the plugin's data folder. */
  pluginsChatGet: 'plugins:chatData:get',
  pluginsChatSet: 'plugins:chatData:set',
  pluginsChatDelete: 'plugins:chatData:delete',
  pluginsChatKeys: 'plugins:chatData:keys',
  /** One customizations document (#4335): what shows, theme, rail, placements; and its export as a Style plugin. */
  customizationsGet: 'customizations:get',
  customizationsUpdate: 'customizations:update',
  pluginsExportStyle: 'plugins:exportStyle',
  pluginsExportPrompt: 'plugins:exportPrompt',

  benchResults: 'bench:results',

  skillSourcesList: 'skillSources:list',
  skillSourcesPreview: 'skillSources:preview',
  skillSourcesFetch: 'skillSources:fetch',
  skillSourcesSearch: 'skillSources:search',
  /** The Marketplace's Trending ranking (#5150): cached, downloaded at most every 6 hours when opened. */
  skillRanking: 'skills:ranking',

  tasksList: 'tasks:list',
  taskCreate: 'task:create',
  taskUpdate: 'task:update',
  taskDelete: 'task:delete',
  taskRunNow: 'task:runNow',

  trainingList: 'training:list',
  trainingCreate: 'training:create',
  trainingUpdate: 'training:update',
  trainingDelete: 'training:delete',
  trainingStart: 'training:start',
  trainingPause: 'training:pause',
  trainingStop: 'training:stop',
  trainingHint: 'training:hint',

  workflowsList: 'workflows:list',
  workflowCreate: 'workflow:create',
  workflowUpdate: 'workflow:update',
  workflowDelete: 'workflow:delete',
  workflowDuplicate: 'workflow:duplicate',
  workflowRun: 'workflow:run',
  workflowCancel: 'workflow:cancel',
  workflowRuns: 'workflow:runs',
  workflowCheckSetup: 'workflow:checkSetup',
  workflowAnswer: 'workflow:answer',
  workflowLook: 'workflow:look',
  workflowSkillDefs: 'workflow:skillDefs',
  /**
   * Feed an external event to the listeners. One door for every transport: the
   * CLI calls it directly, and the Local Web UI's generic `/api/:channel` route
   * makes it the endpoint a Slack app or a git provider webhook posts to.
   */
  workflowEvent: 'workflow:event',
  /** The CI runner image builder (T226), served by nekkod; never by a phone. */
  runnerImageStatus: 'runner:imageStatus',
  runnerImagePlan: 'runner:imagePlan',
  runnerImageBuild: 'runner:imageBuild',
  runnerImageResume: 'runner:imageResume',
  runnerImageCancel: 'runner:imageCancel',
  /** The Linux runner image (decision 0053), served by nekkod; never by a phone. */
  runnerLinuxImageStatus: 'runner:linuxImageStatus',
  runnerLinuxImageBuild: 'runner:linuxImageBuild',
  runnerLinuxImageCancel: 'runner:linuxImageCancel',
  /** CI runners (T213), served by nekkod's runner supervisor; never by a phone. */
  runnerList: 'runner:list',
  runnerConnect: 'runner:connect',
  runnerUpdate: 'runner:update',
  runnerApproveNetwork: 'runner:approveNetwork',
  runnerRemove: 'runner:remove',
  runnerSetEnabled: 'runner:setEnabled',
  /** The end of a recent job's log, from GitHub or GitLab. */
  runnerJobLog: 'runner:jobLog',
  /** What a recent job's VM wrote to its console, kept by nekkod. */
  runnerVmLog: 'runner:vmLog',
  /** The end of a running VM's console: its boot, then the job's output as it runs. */
  runnerLiveLog: 'runner:liveLog',
  /** Decline, accept or undo a queued job; cancel or restart a running one; re-run a recent one. */
  runnerJob: 'runner:job',
  /** The click-through GitHub connect, confirmed through `runner:connect`. */
  runnerGithubAccounts: 'runner:githubAccounts',
  runnerGithubStart: 'runner:githubStart',
  runnerGithubStatus: 'runner:githubStatus',
  runnerGithubCancel: 'runner:githubCancel',
  runnerSetForkApproval: 'runner:setForkApproval',

  connectorsList: 'connectors:list',
  connectorConnect: 'connector:connect',
  connectorDisconnect: 'connector:disconnect',
  connectorFetch: 'connector:fetch',
  /** Next up: the open tasks assigned to the connected account itself, with due dates. */
  connectorAssigned: 'connector:assigned',
  /** Next up's opt-in write-back: mark a task done or comment on it. */
  connectorAct: 'connector:act',
  /** Next up's own to-dos and notes, kept by the engine (#5366). */
  notebookGet: 'notebook:get',
  notebookUpdate: 'notebook:update',
  connectorsDetect: 'connectors:detect',
  connectorImportCli: 'connector:importCli',
  /** Every repository a git connector reaches, removed ones included (#2562). */
  connectorRepos: 'connector:repos',
  /** Save which repositories and owners a git connector leaves out (#2562). */
  connectorExclude: 'connector:exclude',
  /** Connector accounts (#4973, decision 0183): sign in with the service, several accounts each. */
  connectorAccountsList: 'connectorAccounts:list',
  connectorAccountsProviders: 'connectorAccounts:providers',
  connectorAccountBegin: 'connectorAccount:begin',
  connectorAccountCancel: 'connectorAccount:cancel',
  connectorAccountChoices: 'connectorAccount:choices',
  connectorAccountUpdate: 'connectorAccount:update',
  connectorAccountRemove: 'connectorAccount:remove',

  integrationsDetect: 'integrations:detect',
  integrationsInstall: 'integrations:install',
  integrationsSnippet: 'integrations:snippet',

  guardrailsClassify: 'guardrails:classify',

  billingConnect: 'billing:connect',
  billingRead: 'billing:read',
  billingDisconnect: 'billing:disconnect',
  usageSummary: 'usage:summary',
  limitsGet: 'limits:get',
  limitsProblem: 'limits:problem',

  oauthBegin: 'oauth:begin',
  oauthFinish: 'oauth:finish',
  oauthCancel: 'oauth:cancel',
  oauthStatus: 'oauth:status',
  oauthSignOut: 'oauth:signout',
  providersImportCliAuth: 'providers:importCliAuth',

  remoteEnable: 'remote:enable',
  remoteDisable: 'remote:disable',
  remoteStatus: 'remote:status',
  messagingStatus: 'messaging:status',
  remotePairing: 'remote:pairing',
  remotePair: 'remote:pair',
  remotePairComputer: 'remote:pairComputer',
  computersList: 'computers:list',
  computersRefresh: 'computers:refresh',
  computersPair: 'computers:pair',
  computersRename: 'computers:rename',
  computersSetColor: 'computers:setColor',
  computersForget: 'computers:forget',
  computersCall: 'computers:call',
  computersCatalog: 'computers:catalog',
  computersSetIcon: 'computers:setIcon',
  computersCreateSession: 'computers:createSession',
  computersStats: 'computers:stats',
  computersConnectFleet: 'computers:connectFleet',
  computersNearby: 'computers:nearby',
  computersLobbyOpen: 'computers:lobbyOpen',
  computersLobbyAnswer: 'computers:lobbyAnswer',
  computersLobbyClose: 'computers:lobbyClose',
  computersLobbyJoin: 'computers:lobbyJoin',
  remoteDevices: 'remote:devices',
  remoteRevoke: 'remote:revoke',
  remoteRename: 'remote:rename',
  remoteRotate: 'remote:rotate',
  // IO-33: a paired phone's Read and Change switches, and its Change activity. Never phone-callable.
  remoteSetAccess: 'remote:setAccess',
  remoteActivity: 'remote:activity',
  // #5832: the owner's yes for one phone to change automations, and taking it back (or *Not now*). Never phone-callable.
  remoteAllowAutomations: 'remote:allowAutomations',
  remoteStopAutomations: 'remote:stopAutomations',
  /** Decision 0116: limit a paired device to Nekko Cloud Relay or to direct routes, or allow both. */
  remoteSetRoute: 'remote:setRoute',
  /** Decision 0116: the relays this computer is also reachable through (Nekko Cloud Relay beside Tailscale). */
  remoteSetRelays: 'remote:setRelays',
  remoteSetAccountDevices: 'remote:setAccountDevices',
  // Desktop only: the relay this computer can run on its Tailscale address.
  localRelayStatus: 'localRelay:status',
  localRelayStart: 'localRelay:start',
  localRelayStop: 'localRelay:stop',
  localRelaySetLan: 'localRelay:setLan',
  networkVisibilityStatus: 'networkVisibility:status',
  networkVisibilityStart: 'networkVisibility:start',
  networkVisibilityStop: 'networkVisibility:stop',
  networkAskStatus: 'networkAsk:status',
  networkAskAnswer: 'networkAsk:answer',

  appInfo: 'app:info',
  /** SK-2: a single-use step-up challenge; from a phone the daemon's gate answers it (step-up.ts). */
  securityChallenge: 'security:challenge',
  /** SK-4/SK-5: Settings → Security (step-up-desktop.ts). Desktop and Local Web UI only, never phone-callable. */
  securityStatus: 'security:status',
  securityConfirm: 'security:confirm',
  securityRegisterBegin: 'security:registerBegin',
  securityRegisterKey: 'security:registerKey',
  securityTotpBegin: 'security:totpBegin',
  securityTotpConfirm: 'security:totpConfirm',
  securityEnable: 'security:enable',
  securityDisable: 'security:disable',
  securityRemoveMethod: 'security:removeMethod',
  securityRenameMethod: 'security:renameMethod',
  securityRecoveryCodes: 'security:recoveryCodes',
  /** SK-3 safety exits, phone only: the daemon's phone gate answers them (phone-access.ts). */
  appQuit: 'app:quit',
  deviceSignOut: 'device:signOut',
  remoteStop: 'remote:stop',
  // The Claude policy nekkod enforces, and why a feature is off (claude-policy.ts).
  claudePolicy: 'claude:policy',
  claudeCapability: 'claude:capability',
  claudePlanUsage: 'claude:planUsage',
  claudeBackgroundTasks: 'claude:backgroundTasks',
  /** The agent apps that can run in a chat over ACP, and whether each is installed here. */
  acpApps: 'acp:apps',
  acpSignIn: 'acp:signIn',
  claudeCodeStatus: 'claude:codeStatus',
  /** Folders whose own Claude Code settings wait for the user's trust (crates/nekkod/src/folder_trust.rs). Never a phone's or an agent's to answer. */
  claudeFolderTrust: 'claude:folderTrust',
  claudeTrustFolder: 'claude:trustFolder',
  mcpStatus: 'mcp:status',
  mcpHypergate: 'mcp:hypergate',
  mcpHypergateConnect: 'mcp:hypergate:connect',
  mcpHypergateCheck: 'mcp:hypergate:check',
  mcpHypergateStart: 'mcp:hypergate:start',
  mcpHypergateLogin: 'mcp:hypergate:login',
  // Narrow capability-driven service controls for paired devices.
  serviceStatus: 'service:status',
  serviceRestart: 'service:restart',
  serviceUpdateState: 'service:updateState',
  serviceUpdateCheck: 'service:updateCheck',
  serviceUpdateDownload: 'service:updateDownload',
  serviceUpdateInstall: 'service:updateInstall',
  // Transport-local native updater controls; raw update:* stays denied to phones.
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  // Host-side refresh checks (Settings → Updates "Check now"): model lists + skills.
  updatesCheck: 'updates:check',

  cloudStatus: 'cloud:status',
  cloudRefresh: 'cloud:refresh',
  cloudSendCode: 'cloud:sendCode',
  cloudVerifyCode: 'cloud:verifyCode',
  cloudBeginOAuth: 'cloud:beginOAuth',
  cloudCancelOAuth: 'cloud:cancelOAuth',
  cloudProviders: 'cloud:providers',
  cloudAvailability: 'cloud:availability',
  cloudSignOut: 'cloud:signOut',
  cloudDeleteAccount: 'cloud:deleteAccount',
  cloudProjectIcons: 'cloud:projectIcons',
  cloudSetProjectIcon: 'cloud:setProjectIcon',
  cloudBillingPlans: 'cloud:billingPlans',
  cloudBillingCheckout: 'cloud:billingCheckout',
  cloudBillingPortal: 'cloud:billingPortal',
  cloudReferral: 'cloud:referral',
  cloudReferralAttribute: 'cloud:referralAttribute',
  cloudTeamFeatures: 'cloud:teamFeatures',
  cloudSetTeamFeature: 'cloud:setTeamFeature',
  // Generic account/billing/referral/offers API proxy (Floop #4585).
  cloudApi: 'cloud:api',
  syncTurnOn: 'sync:turnOn',
  syncConfirmRecoveryKey: 'sync:confirmRecoveryKey',
  syncRestore: 'sync:restore',
  syncRequestJoin: 'sync:requestJoin',
  syncDevices: 'sync:devices',
  syncApprove: 'sync:approve',
  syncRevoke: 'sync:revoke',
  syncNow: 'sync:now',
  chatGroupsList: 'chatGroups:list',
  chatGroupsChange: 'chatGroups:change',
  syncSetEnabled: 'sync:setEnabled',
  syncSetKind: 'sync:setKind',
  syncDeleteAll: 'sync:deleteAll',
  // The files Library lists on this computer, for Library sync (crates/nekko-cloud, #2748).
  librarySync: 'library:sync',
  libraryPreviews: 'library:previews',
  // Nekko Cloud organizations and the shared computer fleet (crates/nekko-cloud).
  orgList: 'org:list',
  orgCreate: 'org:create',
  orgGet: 'org:get',
  orgInvite: 'org:invite',
  orgRevokeInvite: 'org:revokeInvite',
  orgAcceptInvite: 'org:acceptInvite',
  orgRemoveMember: 'org:removeMember',
  orgRename: 'org:rename',
  orgDelete: 'org:delete',
  fleetSetSharing: 'fleet:setSharing',
  fleetList: 'fleet:list',
  fleetStatus: 'fleet:status',
  fleetRunners: 'fleet:runners',
  /** Fleet's Allocation as it stands, for the phones (#6197): `FleetAllocationView`, or null while Fleet is off. */
  fleetAllocation: 'fleet:allocation',
  /** Change one computer's part or who goes first (`FleetAllocationChange`); answers with the setting. */
  fleetSetAllocation: 'fleet:setAllocation',
  /** A phone asks this computer to show Fleet setup (#5794); answered with what was shown. */
  fleetOpenSetup: 'fleet:openSetup',
  /** Main tells the engine what it showed for a `fleet:setupAsked`: `(id, 'window' | 'notice' | 'muted')`. */
  fleetSetupShown: 'fleet:setupShown',
  // Settings > Connections (crates/nekkod/src/connections.rs).
  connectionsStatus: 'connections:status',
  connectionsEvents: 'connections:events',
  connectionsClear: 'connections:clear',
  // Opt-in usage and crash reports (crates/nekkod/src/telemetry.rs).
  telemetryCapture: 'telemetry:capture',
  telemetryStatus: 'telemetry:status',
  // Send feedback (crates/nekkod/src/feedback.rs): no sign-in needed.
  supportStarStatus: 'support:starStatus',
  supportStar: 'support:star',
  feedbackInfo: 'feedback:info',
  feedbackSend: 'feedback:send',
  // Setup's optional email: joins Nekko Cloud's `app` list (crates/nekkod/src/feedback.rs).
  updatesJoin: 'updates:join',
  // Nekko Cloud's "Join the waitlist" form: joins the `cloud` list (crates/nekkod/src/feedback.rs).
  waitlistJoin: 'waitlist:join',
  voiceStatus: 'voice:status',
  voicePhoneOptions: 'voice:phoneOptions',
  voiceResultFetch: 'voice:resultFetch',
  voiceSystemVoices: 'voice:systemVoices',
  voicePacks: 'voice:packs',
  voicePackInstall: 'voice:packInstall',
  voicePackCancel: 'voice:packCancel',
  voicePackRemove: 'voice:packRemove',
  voiceConvertVoices: 'voice:convertVoices',
  voiceMake: 'voice:voiceMake',
  voiceRename: 'voice:voiceRename',
  voiceDelete: 'voice:voiceDelete',
  voiceInstall: 'voice:install',
  voiceCancelInstall: 'voice:cancel',
  voiceUninstall: 'voice:uninstall',
  voiceTranscribe: 'voice:transcribe',
  voiceWords: 'voice:words',
  voicePermission: 'voice:permission',
} as const;

/** Push (main → renderer) channels. */
export const IpcEvents = {
  agentEvent: 'agent:event',
  oauthStatus: 'oauth:status',
  /** A connector account sign-in moved on (`AccountSignInStatus`). */
  connectorAccountStatus: 'connectorAccount:status',
  cloudStatus: 'cloud:status',
  indexProgress: 'index:progress',
  updateEvent: 'update:event',
  terminalEvent: 'terminal:event',
  /** A terminal's remote viewers changed (`TerminalViewersEvent`). */
  terminalViewers: 'terminal:viewers',
  /** What waits for an OK before Windows asks about network access (`NetworkAskStatus`). */
  networkAskChanged: 'networkAsk:changed',
  changesUpdated: 'changes:updated',
  /** A git change the daemon made (stage, commit, push, switch, PR create) invalidated its cached status of `{ path }`. */
  gitChanged: 'git:changed',
  tasksUpdated: 'tasks:updated',
  /** `BackgroundState` changed: a background turn started, ended, paused or resumed. */
  backgroundUpdated: 'background:updated',
  /** Booted simulators changed, or a chat started on one (`SimulatorsUpdated`). */
  simulatorsUpdated: 'simulators:updated',
  trainingUpdated: 'training:updated',
  workflowsUpdated: 'workflows:updated',
  /** The image builder's `ImageView`, after any change. */
  runnerImageChanged: 'runner:imageChanged',
  /** The Linux image builder's `LinuxImageView`, after any change. */
  runnerLinuxImageChanged: 'runner:linuxImageChanged',
  /** Every runner's `RunnerView`, after any change. */
  runnerChanged: 'runner:changed',
  /** The GitHub connect moved on: a `GithubSetupView`. */
  runnerGithubChanged: 'runner:githubChanged',
  limitsUpdated: 'limits:updated',
  /** A connected computer's state changed, or the list did. */
  computersUpdated: 'computers:updated',
  computersLobby: 'computers:lobby',
  /** The look a paired phone mirrors changed: the theme fields of the settings, never anything else. */
  appearanceUpdated: 'appearance:updated',
  downloadsUpdated: 'downloads:updated',
  /** A provider's model list changed in a background refresh. */
  modelsUpdated: 'models:updated',
  deepLink: 'app:deepLink',
  /** The screen locked or the computer is going to sleep: stop listening (desktop only). */
  voiceLockStop: 'voice:lockStop',
  /** Main: the engine exited on its own and is answering again; the payload is an `EngineCrash`. */
  engineRecovered: 'engine:recovered',
  /** SK-4: a phone signed itself out, stopped remote access or quit the app (`RemoteSafetyExit`). */
  remoteSafetyExit: 'remote:safetyExit',
  /** #5832: a phone asked to change automations, or the owner answered or took it back (`RemoteAutomationsChange`). */
  remoteAutomationsChanged: 'remote:automationsChanged',
  /** Decision 0064: another Mac in an organization went offline mid-job, or a runner went into Error. */
  runnersFleetAlert: 'runners:fleetAlert',
  /** A phone asked for Fleet setup here (`{ id, open }`): main opens it, or shows a notification when someone is at the computer. */
  fleetSetupAsked: 'fleet:setupAsked',
  /** Fleet's Allocation changed, here or from a phone (a `FleetAllocation`). */
  fleetAllocationChanged: 'fleet:allocationChanged',
  /** The to-dos or notes changed (a `TodoBook`), from the panel, an agent or a reminder rolling on. */
  todosUpdated: 'todos:updated',
  /** A to-do's reminder came due (`TodoReminder`): main shows a notification. */
  todosReminder: 'todos:reminder',
  /** A plugin's tool run is waiting for the person (`PluginToolAsk`). */
  pluginToolAsk: 'plugins:toolAsk',
  /** A plugin's question was answered, timed out or dropped: `{ id, approved }`. */
  pluginToolAskDone: 'plugins:toolAskDone',
  /** The customizations document changed, from any window, app or sync: the whole `Customizations`. */
  customizationsChanged: 'customizations:changed',
  /** Next up's to-dos or notes changed, from any window, a phone or sync: the whole `Notebook`. */
  notebookChanged: 'notebook:changed',
  /** A plugin was installed, updated, switched or removed: `{ id }` (#4342). Reload what plugins add. */
  pluginsChanged: 'plugins:changed',
} as const;

/**
 * What the engine daemon sends a socket that just added a chat to its agent
 * event subscription (`daemon:subscribe`) while the chat's turn runs. Not a
 * host event, so not in `IpcEvents`.
 */
export const AGENT_REPLAY = 'agent:replay';
/**
 * The engine dropped events this socket had not read yet (it fell a whole hub
 * ring behind). The engine follows it with the running turns of the socket's
 * chats again (`agent:replay`); a turn that ended in the gap has no replay, so
 * the client asks `chat:running` and ends it (#2269).
 */
export const ENGINE_LAGGED = 'daemon:lagged';

/** A running turn's events so far: text and reasoning deltas joined, oldest dropped past 4 MB. */
export interface AgentReplay {
  sessionId: string;
  events: AgentEvent[];
  /** When each event arrived (ms since the epoch), parallel to `events`. */
  at: number[];
  /** The oldest events were dropped. */
  truncated: boolean;
}

/**
 * How the engine went down, as main tells the windows once it answers again
 * (`engine:recovered`). The crash offer (renderer/crashHelp.ts) writes the
 * feedback note's description from it.
 */
export interface EngineCrash {
  /** How it exited (`exitName`): the signal, the code, or a Windows status in hex. */
  exit: string;
  /** The last error it printed before it stopped (a panic's place and message), home folder shown as `~`. */
  lastError?: string;
  /** How long it had been running when it stopped. */
  ranForMs?: number;
}

/** The typed API the preload bridge exposes as window.nekko. */
/** Who answered an approval or decided a permission (`audit.rs`). */
export interface AuditBy {
  via: string;
  device?: string;
  /** The device's current name in Paired devices, added by `audit:read`; never stored in the trail. */
  deviceName?: string;
}

/**
 * One event of a chat's audit trail, as the engine writes it: value-free by
 * design (no arguments, URLs, reasons, output or message text).
 */
export type AuditEvent = { at: number; turnId?: string } & (
  | { type: 'turn'; mode?: string; provider?: string | null; model?: string | null; claudeCode?: boolean }
  | { type: 'tool'; callId?: string; tool: string; isError?: boolean; ms?: number; outputChars?: number; detail?: Record<string, unknown> }
  | { type: 'approval'; callId?: string; tool?: string; severity?: string; answer: 'approved' | 'denied' | 'unanswered'; by: AuditBy | null }
  | { type: 'permission'; tool: string; executedBy?: string; decision: string; by: AuditBy | null; detail?: Record<string, unknown> }
  | { type: 'taint'; callId?: string; by: string }
  | { type: 'redactions'; counts: Record<string, number> }
  /** The person ran an agent's command from a secure run card. `command` shows its blanks, never a value. */
  | { type: 'secure_run'; title: string; command: string; fields: string[]; keys?: string[]; exitCode: number | null; stopped: boolean }
);

export type ChatGroupDefinition = { id: string; name?: string; color: string | number };
export type ChatGroupChange = { import?: ChatGroupDefinition[]; upsert?: ChatGroupDefinition[]; remove?: string[] };

/** A to-do on Next up's own list. Times are ms since 1970. */
export interface NotebookTodo { id: string; text: string; done: boolean; createdAt: number; doneAt?: number }
/** A note in Next up's own notes. */
export interface NotebookNote { id: string; text: string; createdAt: number; updatedAt: number }
export interface Notebook { todos: NotebookTodo[]; notes: NotebookNote[] }
/** One change to the notebook: an item added or replaced by id, or one removed. */
export type NotebookOp =
  | { op: 'put'; item: ({ kind: 'todo' } & NotebookTodo) | ({ kind: 'note' } & NotebookNote) }
  | { op: 'remove'; kind: 'todo' | 'note'; id: string };
/** The longest to-do and note the engine keeps, in UTF-8 bytes (`nekko_cloud::reusable`). */
export const NOTEBOOK_LIMITS = { todo: 2_000, note: 20_000 } as const;

/** What `computerModels` may call on a computer of this account (`COMPUTER_ACCESS.ownerRead`, `ownerChange`, `ownerSettings`). */
export type ComputerModelsChannel =
  | 'engine:models' | 'engine:catalog' | 'engine:catalogDetail' | 'engine:downloads'
  | 'engine:downloadModel' | 'engine:cancelDownload' | 'engine:dismissDownload' | 'engine:deleteModel'
  | 'settings:get' | 'settings:update';

export interface NekkoApi {
  /** Nekko Cloud sign-in and end-to-end encrypted sync (crates/nekko-cloud). */
  cloudStatus(): Promise<import('./cloud.js').CloudStatus>;
  cloudRefresh(): Promise<import('./cloud.js').CloudStatus>;
  cloudSendCode(email: string): Promise<{ sent: boolean }>;
  cloudVerifyCode(email: string, code: string): Promise<import('./cloud.js').CloudStatus>;
  cloudBeginOAuth(provider: import('./cloud.js').CloudOAuthProvider): Promise<{ authUrl: string }>;
  cloudCancelOAuth(): Promise<import('./cloud.js').CloudStatus>;
  /** The OAuth sign-in providers switched on in Supabase; empty (email code only) when unknown. */
  cloudProviders(): Promise<import('./cloud.js').CloudOAuthProvider[]>;
  /** Whether Nekko Cloud sign-up is open or waitlist-only; defaults to "open" on network failure. */
  cloudAvailability(): Promise<{ signups: 'waitlist' | 'open' }>;
  cloudSignOut(): Promise<import('./cloud.js').CloudStatus>;
  /** Erase the Nekko Cloud account (`DELETE /v1/account`), then forget it on this device. */
  getPersonalProjectIcons(): Promise<import('./cloud.js').PersonalProjectIcons | null>;
  setPersonalProjectIcon(accountId: string, projectKey: string, pngDataUrl: string | null): Promise<import('./cloud.js').PersonalProjectIcons>;
  cloudDeleteAccount(): Promise<import('./cloud.js').CloudStatus>;
  /** Plans on sale (#2724); refused unless billing is on for this account. */
  cloudBillingPlans(): Promise<{ plans: import('./cloud.js').BillingPlan[] }>;
  /** A Stripe Checkout page for `plan`, to open in the browser; `code` is an offer code from a discount link, `interval` defaults to month. */
  cloudBillingCheckout(plan: 'pro', code?: string, interval?: 'month' | 'year'): Promise<import('./cloud.js').BillingCheckout>;
  /** Invite friends: this account's referral link and what it earned; refused unless billing is on. */
  cloudReferral(): Promise<import('./cloud.js').ReferralInfo>;
  /** Attribute this account to the friend whose invite link it came from (a saved `r-` code). */
  cloudReferralAttribute(code: string): Promise<{ result: string }>;
  /** Stripe's Customer Portal for this account, to open in the browser. */
  cloudBillingPortal(): Promise<{ url: string }>;
  /** Nekko team accounts only (decision 0092): each unreleased feature's switch. */
  cloudTeamFeatures(): Promise<import('./cloud.js').TeamFeatures>;
  cloudSetTeamFeature(key: import('./cloud.js').TeamFeatureKey, state: import('./cloud.js').TeamFeatureState): Promise<import('./cloud.js').TeamFeatures>;
  /**
   * Generic account/billing/referral/offers API proxy (Floop #4585).
   * Forwards the request with the device token; path must start with
   * /v1/account/, /v1/billing/, /v1/referrals/, /v1/offers/, or be exactly /v1/account.
   */
  cloudApi(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
  /** Settings > Connections: the switch and each connection's counts. */
  connectionsStatus(): Promise<import('./connections.js').ConnectionsStatus>;
  /** A connection's recent events, newest first. */
  connectionsEvents(id: string, limit?: number): Promise<import('./connections.js').ConnectionEvent[]>;
  /** Forget every logged event. */
  connectionsClear(): Promise<import('./connections.js').ConnectionsStatus>;
  /** Opt-in reports: queue a UI event (`screen_viewed`, `feature_used`, `feedback_opened`, `error`); ignored while reports are off. */
  telemetryCapture(event: 'screen_viewed' | 'click' | 'feature_used' | 'feature_rated' | 'feedback_opened' | 'app_opened' | 'app_closed' | 'error', props: Record<string, string | number | boolean>): Promise<null>;
  /** Whether reports are on, whether this build has a project to send to, and how many events wait. */
  /** `supportCode`: this install's, while reports are on (`supportCode` in telemetry.ts). */
  telemetryStatus(): Promise<{ enabled: boolean; configured: boolean; queued: number; supportCode?: string | null }>;
  /** Send feedback: the app facts the sheet may share (app, version, OS, CPU type; nothing identifying). */
  supportStarStatus(): Promise<import('./support.js').SupportStarStatus>;
  supportStar(): Promise<import('./support.js').SupportStarStatus>;
  feedbackInfo(): Promise<import('./feedback.js').FeedbackAppInfo>;
  /** Send feedback's quick note to Nekko Cloud, with the facts above only when `includeAppInfo`, any screenshots, and where it came from. */
  feedbackSend(message: string, includeAppInfo: boolean, screenshots?: import('./feedback.js').FeedbackScreenshot[], origin?: import('./feedback.js').FeedbackOrigin): Promise<{ ok: true }>;
  /** Setup's optional email (and the name given, if any) joins Nekko Cloud's update list; one confirmation email follows. */
  updatesJoin(email: string, name?: string): Promise<{ ok: true }>;
  /** Nekko Cloud's waitlist: the address joins the `cloud` list, with product news only when `marketing`. */
  waitlistJoin(email: string, marketing: boolean): Promise<{ ok: true }>;
  syncTurnOn(): Promise<import('./cloud.js').SyncTurnOnResult>;
  syncConfirmRecoveryKey(text: string): Promise<import('./cloud.js').CloudStatus>;
  syncRestore(text: string): Promise<import('./cloud.js').CloudStatus>;
  syncRequestJoin(): Promise<{ joinCode: string; status: import('./cloud.js').CloudStatus }>;
  /** Reads the sync device list again (one call); the Nekko Cloud page polls it while open. */
  syncDevices(): Promise<import('./cloud.js').CloudStatus>;
  /** Approve a device that asked to join, with the join code its screen shows. */
  syncApprove(deviceId: string, joinCode: string): Promise<import('./cloud.js').CloudStatus>;
  syncRevoke(deviceId: string): Promise<import('./cloud.js').CloudStatus>;
  syncNow(): Promise<import('./cloud.js').CloudStatus>;
  chatGroupsList(): Promise<ChatGroupDefinition[]>;
  chatGroupsChange(change: ChatGroupChange): Promise<ChatGroupDefinition[]>;
  syncSetEnabled(on: boolean): Promise<import('./cloud.js').CloudStatus>;
  /** Turn one kind of record (Chats, Library) on or off for this computer's sync (#3089). */
  syncSetKind(kind: import('./cloud.js').SyncKind, on: boolean): Promise<import('./cloud.js').CloudStatus>;
  syncDeleteAll(): Promise<import('./cloud.js').CloudStatus>;
  /**
   * Tell the engine which files Library lists here, so they sync to Nekko Cloud
   * when Library sync is open to the account (`status.library` is not null).
   * Merged with what it already knows; a file leaves only when it is gone from disk.
   */
  libraryPreviews?(items: import('./cloud.js').LibraryPreviewRequest[]): Promise<Record<string, string>>;
  librarySync(files: import('./cloud.js').LibrarySyncFile[]): Promise<import('./cloud.js').CloudStatus>;
  /** Organizations you belong to and invites waiting for you. */
  orgList(): Promise<import('./cloud.js').OrgList>;
  /** Create an organization (needs an unlocked account on Pro or Enterprise); this device creates its key. */
  orgCreate(name: string): Promise<import('./cloud.js').Org>;
  orgGet(orgId: string): Promise<import('./cloud.js').OrgDetail>;
  orgInvite(orgId: string, email: string, role?: 'admin' | 'member'): Promise<unknown>;
  orgRevokeInvite(orgId: string, inviteId: string): Promise<unknown>;
  orgAcceptInvite(inviteId: string): Promise<unknown>;
  orgRemoveMember(orgId: string, userId: string): Promise<unknown>;
  orgRename(orgId: string, name: string): Promise<unknown>;
  orgDelete(orgId: string): Promise<unknown>;
  /** Share this computer with an organization, or stop. Off by default. */
  fleetSetSharing(orgId: string, on: boolean): Promise<import('./cloud.js').FleetSharingResult>;
  /** The computers shared with an organization, decrypted on this device. */
  fleetList(orgId: string): Promise<import('./cloud.js').FleetList>;
  fleetStatus(): Promise<import('./cloud.js').FleetStatus>;
  /** Each organization's computers that run CI runners (decision 0064). */
  fleetRunners(): Promise<import('./cloud.js').FleetRunners>;
  onCloudStatus(cb: (s: import('./cloud.js').CloudStatus) => void): () => void;
  voiceStatus(): Promise<import('./voice.js').VoiceStatus>;
  /** Names picked up from this profile's projects and chats, without the user's own and ignored ones. */
  voiceWords(): Promise<{ learned: import('./voice.js').LearnedWord[] }>;
  /** The computer's own voices, for narration. */
  voiceSystemVoices(): Promise<{ engine: 'system' | 'kokoro'; kokoro?: boolean; voices: import('./chat.js').SystemVoice[] }>;
  /** The voice downloads and their state. */
  voicePacks(): Promise<{ packs: import('./chat.js').VoicePackStatus[]; ffmpeg?: import('./chat.js').VoiceFfmpeg | null }>;
  /** Start downloading a voice pack; returns at once with its status. */
  voicePackInstall(id: string): Promise<import('./chat.js').VoicePackStatus>;
  voicePackCancel(id: string): Promise<void>;
  voicePackRemove(id: string): Promise<import('./chat.js').VoicePackStatus>;
  /** The voices made here, the consent statements, and whether Convert is ready. */
  voiceConvertVoices(): Promise<import('./chat.js').ConvertVoices>;
  /** Make a voice from a clip after its consent is confirmed. Never from a phone. */
  voiceMake(opts: import('./chat.js').MakeVoiceOptions): Promise<import('./chat.js').MadeVoice>;
  voiceRename(id: string, name: string): Promise<import('./chat.js').MadeVoice>;
  /** Removes the voice's clip, embedding and consent record. */
  voiceDelete(id: string): Promise<void>;
  voiceInstall(engine?: import('./voice.js').VoiceEngine): Promise<import('./voice.js').VoiceStatus>;
  voiceCancelInstall(): Promise<void>;
  voiceUninstall(engine?: import('./voice.js').VoiceEngine): Promise<void>;
  /** `pair`: a translating chat's two languages; the recording may be in either. */
  voiceTranscribe(wav: number[], pair?: import('./voice.js').Interpret | null): Promise<string>;
  voicePermission(action?: 'status' | 'request' | 'settings'): Promise<import('./voice.js').VoicePermission>;
  /** The active profile's settings, or `profileId`'s (spec/platform/profiles.md); an unknown profile is refused. */
  getSettings(scope?: SettingsScope): Promise<AppSettings>;
  /** The profile list (`profiles:list`). */
  profilesList(): Promise<ProfilesState>;
  /** A new profile, with a fresh id and, in folders, its own folder; `copy` copies those settings from the active profile once. */
  profilesCreate(draft: Pick<Profile, 'name' | 'color' | 'icon'>, opts?: { copy?: ProfileCopy[] }): Promise<ProfilesState & { profile: Profile }>;
  profilesRename(id: string, name: string): Promise<ProfilesState>;
  profilesRecolor(id: string, look: Partial<Pick<Profile, 'color' | 'icon'>>): Promise<ProfilesState>;
  profilesSetActive(id: string): Promise<ProfilesState>;
  /** Delete a profile: in folders, its chats, settings, keys and folder go. The last profile cannot be deleted. */
  profilesDelete(id: string): Promise<ProfileDeleted>;
  /** Folders chats of more than one profile used before the move, not yet asked about. */
  profilesSharedFolders(): Promise<SharedFolder[]>;
  /** Answer one: `share` adds it to every profile that used it; otherwise it stays in the first only. */
  profilesResolveSharedFolder(workspaceId: string, share: boolean): Promise<boolean>;
  /** Move to profile, with sub-agents; drops folders and connector choices. `restore` (an Undo) puts back what a move dropped. */
  moveSessions(ids: string[], profileId: string, opts?: { restore?: Record<string, Record<string, unknown>> }): Promise<SessionsMoved>;
  updateSettings(
    patch: Partial<AppSettings>,
    expectedPrompts?: NonNullable<AppSettings['prompts']>,
    scope?: SettingsScope,
  ): Promise<AppSettings>;

  listProviders(): Promise<ProviderConfig[]>;
  saveProvider(p: ProviderConfig): Promise<ProviderConfig[]>;
  removeProvider(id: string): Promise<ProviderConfig[]>;
  discoverProviders(): Promise<ProviderConfig[]>;
  /**
   * Probe well-known localhost ports for running model servers WITHOUT saving
   * anything, unlike discoverProviders which merges hits into settings. The
   * onboarding wizard uses this so a skipped step stays non-destructive and the
   * user picks which detected server to add.
   */
  probeProviders(): Promise<ProviderConfig[]>;
  testProvider(id: string): Promise<{ ok: boolean; message: string }>;
  /** Test an unsaved provider config (used by the add form before saving). */
  testProviderConfig(cfg: ProviderConfig): Promise<{ ok: boolean; message: string }>;

  listModels(providerId: string): Promise<ModelInfo[]>;
  /** listModels plus why it failed: `error` is set when the provider could not list (bad key, timeout). */
  listModelsStatus(providerId: string): Promise<{ models: ModelInfo[]; error?: string }>;
  pullModel(providerId: string, model: string): Promise<{ ok: boolean; message: string }>;
  loadModel(providerId: string, model: string): Promise<{ ok: boolean; message?: string }>;
  unloadModel(providerId: string, model: string): Promise<{ ok: boolean; message?: string }>;
  /** Whether per-model load/unload is available for an LM Studio provider (via `lms`). */
  lmsAvailable(providerId: string): Promise<import('./models.js').LmsProbe>;
  /** Stop the local model server backing a provider (ollama/lmstudio/vllm/…). */
  stopServer(providerId: string): Promise<{ ok: boolean; message: string }>;

  /** Live state of a local runtime: health, ownership, resident models, metrics. */
  runtimeStatus(providerId: string): Promise<import('./runtimes.js').RuntimeStatus | null>;
  /** Start a local runtime we are able to start. Returns the reason when we are not. */
  runtimeStart(
    providerId: string,
  ): Promise<import('./runtimes.js').RuntimeStatus | { error: string }>;
  /**
   * Stop a local runtime. Without `force` this refuses a process Nekko Agent did
   * not start, returning `needsConfirmation` so the UI can ask first.
   */
  runtimeStop(providerId: string, force?: boolean): Promise<import('./runtimes.js').StopResult>;
  /** Load a model with explicit parameters (context, GPU layers, TTL). */
  runtimeLoad(
    providerId: string,
    modelId: string,
    params: import('./runtimes.js').LoadParams,
  ): Promise<import('./runtimes.js').LoadResult>;
  /** Model metadata normalized for the fit planner. */
  runtimeFacts(providerId: string): Promise<import('./capacity.js').ModelFacts[]>;
  /** Project whether a model fits at the given context/parallelism, and why. */
  runtimePlan(
    providerId: string,
    modelId: string,
    req: import('./capacity.js').FitRequest,
  ): Promise<import('./capacity.js').FitPlan | null>;
  /**
   * The simple surface's answer: solve context, GPU layers and KV cache type
   * from one "how much of this machine may it use" fraction, and say in plain
   * words what was chosen and what it costs.
   */
  runtimeAutoFit(
    providerId: string,
    modelId: string,
    budgetFraction: number,
    parallelSlots?: number,
  ): Promise<import('./capacity.js').AutoFitSummary | null>;
  /** Where a load's bytes land: graphics memory, system memory or the SSD. */
  runtimePlace(
    providerId: string,
    modelId: string,
    req: import('./capacity.js').PlacementRequest,
  ): Promise<import('./capacity.js').PlacementPlan | null>;
  /**
   * The fastest setup that fits (`speed`), the most context (`context`), or the
   * lightest split that keeps `request`'s context (`fill`), each choice explained.
   */
  runtimeRecommend(
    providerId: string,
    modelId: string,
    opts?: { goal?: import('./capacity.js').RecommendGoal; request?: import('./capacity.js').PlacementRequest },
  ): Promise<import('./capacity.js').Recommendation | null>;

  /** The built-in engine: install state, server state, resident models. */
  engineStatus(): Promise<import('./engine.js').EngineStatus>;
  /** Download and unpack a llama.cpp build. Always user-initiated. */
  engineInstall(buildId?: string, runtime?: import('./engine.js').EngineRuntime): Promise<{ ok: boolean; message: string; jobId?: string }>;
  /** Install the newest published llama.cpp release (GitHub /releases/latest). */
  engineInstallLatest(runtime?: import('./engine.js').EngineRuntime): Promise<{ ok: boolean; message: string; jobId?: string }>;
  engineInstallPreview(runtime: import('./engine.js').EngineRuntime, buildId?: string): Promise<import('./engine.js').EngineInstallPreview | null>;
  engineGenerateImage(request: import('./engine.js').ImageGenerationRequest): Promise<import('./engine.js').ImageGenerationResult>;
  /** Remove a managed engine install. An external binary is never touched. */
  engineUninstall(runtime?: import('./engine.js').EngineRuntime): Promise<{ ok: boolean; message: string }>;
  /** Change the engine's server settings; a port or binding change restarts it. */
  engineSettingsSave(
    patch: Partial<import('./engine.js').EngineSettings>,
  ): Promise<import('./engine.js').EngineSettings>;
  /** The local model library, with load state and the planner's residency verdict folded in. */
  engineModels(): Promise<
    Array<import('./engine.js').LocalModel & { loaded: boolean; gpuFit?: import('./engine.js').GpuFit; gpuFitIdle?: import('./engine.js').GpuFit }>
  >;
  /** Adopt a GGUF that lives elsewhere on disk, without copying it. */
  engineImportModel(
    path: string,
  ): Promise<{ ok: boolean; message: string; model?: import('./engine.js').LocalModel }>;
  /** Delete a model file and its library row. */
  engineDeleteModel(id: string, confirmedPath?: string): Promise<{ ok: boolean; message: string }>;
  /** Save per-model load settings, applied every time it loads. */
  engineSaveModelPreset(id: string, preset: import('./engine.js').EngineLoadPreset): Promise<void>;
  /** The starter list, or search results when a query is given. */
  /** `format` `mlx` searches MLX checkpoints, `safetensors` original Hugging Face weights (for AirLLM), instead of GGUF repos. */
  /** `sort` is what a search asks Hugging Face for; absent means `best`. */
  engineCatalog(query?: string, format?: import('./engine.js').ModelFormat, sort?: import('./engine.js').CatalogSort): Promise<import('./engine.js').CatalogModel[]>;
  /** One catalog repo's detail, including every quantization it publishes. */
  engineCatalogModel(id: string): Promise<import('./engine.js').CatalogModel | null>;
  /** The same, plus the model card, for a model's own page. */
  engineCatalogDetail(id: string): Promise<import('./engine.js').CatalogModelDetail | null>;
  /**
   * What the engine in use makes of each build of a repo, keyed by file: the
   * library rows' `loadCheck`, for builds not yet downloaded. Without `file` it
   * answers from headers already known and fetches nothing; with it, that one
   * build's header is read first (a few MB, once ever per file content).
   */
  engineCatalogChecks(id: string, file?: string): Promise<Record<string, import('./engine.js').ModelLoadCheck>>;
  /** Where the library looks for models, and what a scan found in each folder. */
  engineFolders(): Promise<import('./engine.js').ModelFolderReport>;
  /** Replace the folder list. The folder downloads land in is not part of it. */
  engineFoldersSave(
    folders: import('./engine.js').ModelFolder[],
  ): Promise<import('./engine.js').ModelFolderReport>;
  /** Start downloading one quantization. Returns immediately; follow the job. */
  engineDownloadModel(
    modelId: string,
    quantLabel: string,
    choice?: { file: string; base?: import('./engine.js').CatalogBaseArtifact },
  ): Promise<{ ok: boolean; message: string; jobId?: string }>;
  /**
   * Fetch the files a model already on disk is missing: its projector (vision)
   * and small config sidecars, into a Nekko-owned companions dir. Borrowed
   * folders stay read-only; the engine finds the sidecars at load time.
   */
  engineDownloadCompanions(modelId: string): Promise<{ ok: boolean; message: string }>;
  /**
   * The file a vision model on disk still needs to see photos: its download
   * size, and whether the user cancelled it (`held`). Null when there is none to fetch.
   */
  engineVisionFile(modelId: string): Promise<{ bytes: number; held: boolean } | null>;
  /** An image model's text encoders and VAE: which it has, which it lacks, and their size. */
  engineImageCompanions(modelId: string): Promise<import('./engine.js').ImageCompanionStatus | null>;
  /** Fetch the text encoders and VAE an image model is missing. */
  engineDownloadImageCompanions(modelId: string, options?: { acceptOfficialDecoderLicense: boolean }): Promise<{ ok: boolean; message: string }>;
  /**
   * The curated run-option combos for a model (or all when no key is given).
   * Each combo names the base download, an optional drafter download, the
   * engine it runs on, and a short label.
   */
  engineRunOptions(modelKey?: string): Promise<import('./run_options.js').RunOption[]>;
  /**
   * Queue the base model and drafter for a run-option combo, skipping files
   * already on disk or already in the queue.
   */
  engineDownloadRunOption(comboId: string): Promise<{ ok: boolean; message: string }>;
  /* Decision models: Laya locally, TypeSafe Jev hosted. */
  decisionsCatalog(): Promise<import('./decisions.js').DecisionCatalogEntry[]>;
  decisionsModels(): Promise<import('./decisions.js').InstalledDecisionModel[]>;
  decisionsDownload(catalogId: string, precision?: import('./decisions.js').DecisionPrecision): Promise<{ ok: boolean; message: string }>;
  decisionsDelete(id: string): Promise<{ ok: boolean; message: string }>;
  decisionsAddFolder(path: string): Promise<{ ok: boolean; message: string }>;
  decisionsStatus(): Promise<import('./decisions.js').DecisionStatus>;
  decisionsLoad(id: string, precision?: import('./decisions.js').DecisionPrecision): Promise<{ ok: boolean; message: string }>;
  decisionsUnload(): Promise<{ ok: boolean; message: string }>;
  decisionsRun(provider: import('./decisions.js').DecisionProvider, request: import('./decisions.js').DecisionRequest): Promise<import('./decisions.js').DecisionResponse>;
  decisionsCheckTypesafe(): Promise<{ ok: boolean; message: string }>;
  /** Set a resident model's idle TTL in seconds (0 keeps it loaded). */
  engineSetResidentTtl(modelId: string, ttlSeconds: number): Promise<{ ok: boolean; message: string }>;
  /** Add or remove a model from the list loaded when the engine starts. */
  engineSetAutoload(modelId: string, enabled: boolean): Promise<import('./engine.js').EngineSettings>;
  /** Everything downloading or recently downloaded. */
  engineDownloads(): Promise<import('./engine.js').DownloadJob[]>;
  engineCancelDownload(id: string): Promise<void>;
  engineDismissDownload(id: string): Promise<void>;

  /**
   * The local API server: this app, reachable by the CLI, an MCP client, or
   * anything else that speaks the same `/api/:channel` surface. Desktop only —
   * the web and self-hosted editions already are that server.
   */
  apiServerStatus(): Promise<import('./api-server.js').ApiServerStatus>;
  /** Save and apply; a change to the port, binding or token restarts it. */
  apiServerSave(
    patch: Partial<import('./api-server.js').ApiServerSettings>,
  ): Promise<import('./api-server.js').ApiServerStatus>;
  /** Roll the bearer token, invalidating whatever was using the old one. */
  apiServerNewToken(): Promise<import('./api-server.js').ApiServerStatus>;

  /**
   * Whether the `nekko-agent` command is installed and reachable. The desktop
   * app links its bundled CLI at first run; this is how the Server tab says
   * whether that worked. Web/self-hosted report `available: false`.
   */
  cliInstallStatus(): Promise<import('./cli-link.js').CliInstallStatus>;
  /** (Re)write the CLI launcher and put its folder on PATH. */
  cliInstall(): Promise<import('./cli-link.js').CliInstallStatus>;

  /**
   * The AN9 machine-readiness report: probe this machine, evaluate it against
   * the versioned offline-stack catalog, and return per-role picks plus a
   * combined verdict. `unverified` means a needed probe did not answer.
   */
  machineReadiness(
    language?: string,
  ): Promise<import('./readiness.js').ReadinessReport>;
  /**
   * This machine's hardware profile: saved and reused for a week, probed
   * again when the engine build changes or `refresh` is set.
   */
  machineProfile(opts?: { refresh?: boolean }): Promise<import('./recommendations.js').HardwareProfile>;
  /** Which model to run for each task here, with expected speed and memory headroom, before any download. */
  machineRecommendations(opts?: { refresh?: boolean }): Promise<import('./recommendations.js').Recommendations>;
  /** Background automations on a local model, and how many are paused for the user (`background:state`). */
  backgroundState(): Promise<import('./background.js').BackgroundState>;
  /** Keep a task's current pick as seen (every task with none), so its upgrade nudge goes. */
  machineDismissNudge(task?: string): Promise<{ ok: boolean }>;
  /** How fast each build of a model runs on this machine, before it is downloaded (`machine:speedEstimates`). */
  machineSpeedEstimates?(query: import('./recommendations.js').SpeedEstimatesQuery): Promise<import('./recommendations.js').SpeedEstimates>;
  /** GPU/VRAM stats for the metrics bar + Agent board (null if unavailable). */
  getGpuStats(): Promise<import('./models.js').GpuStats | null>;
  /** CPU load + RAM use for the monitor surfaces (null if unavailable). */
  fleetActivity?(): Promise<unknown>;
  /** Lay a change over Fleet's Allocation (`fleet:setAllocation`). */
  fleetAllocationSupported?(): Promise<boolean>;
  fleetSetAllocation?(change: import('./fleet-allocation.js').FleetAllocationChange): Promise<import('./fleet-allocation.js').FleetAllocation>;
  onFleetAllocation?(cb: (now: import('./fleet-allocation.js').FleetAllocationEvent) => void): () => void;
  getSystemStats(): Promise<import('./monitor.js').SystemStats | null>;
  /** The web pages served on this computer (`servers:list`). Absent where the host cannot look. */
  serversList?(): Promise<import('./servers.js').ServedSites>;
  /** Booted simulators and emulators (`simulators:state`). Absent where the host has none to show. */
  simulatorsState?(): Promise<import('./simulators.js').SimulatorsState>;
  /** What Nekko is running and who started it (processes:list). Absent where the host does not report it. */
  processesList?(): Promise<import('./processes.js').ProcessesState>;
  /** End one of Nekko's processes and what it started (processes:stop). */
  processesStop?(pid: number): Promise<{ ok: boolean; stopped: number }>;
  simulatorsShutdown?(id: string): Promise<{ ok: boolean; canUndo: boolean }>;
  simulatorsBoot?(id: string): Promise<{ ok: boolean }>;
  simulatorsOpen?(id: string): Promise<{ ok: boolean }>;
  simulatorsScreenshot?(id: string): Promise<import('./simulators.js').SimulatorShot>;

  listSessions(): Promise<Session[]>;
  /** Earliest deadline of this chat's active durable watches, or null. */
  nextAgentWatchAt(sessionId: string): Promise<number | null>;
  /** This chat's durable watches as the UI shows them; never their continuation prompts. */
  cancelAgentWatch(sessionId: string, id: string): Promise<void>;
  listAgentWatches(sessionId: string): Promise<import('./chat.js').AgentWatchView[]>;
  /**
   * Every chat without its transcript: what the sidebar, the board and the
   * insights read. Cheap enough to call on every refresh; `getSession` fetches
   * a transcript when a chat is opened.
   */
  markReplyViewed?(id: string, reply: { id: string; at: number }): Promise<boolean>;
  listSessionSummaries(review?: { start: number; seen?: Record<string, unknown> }): Promise<import('./session-summary.js').SessionSummary[]>;
  configureSandbox(sessionId: string, image: string): Promise<import('./chat.js').SandboxStatus>;
  cleanupSandbox(sessionId: string, identity: string): Promise<void>;
  sandboxStatus(sessionId: string): Promise<import('./chat.js').SandboxStatus>;
  sandboxDiff(sessionId: string): Promise<import('./chat.js').SandboxDiff>;
  applySandboxDiff(sessionId: string, identity: string, diffId: string, paths: string[]): Promise<never>;
  createSession(workspaceId?: string, expectedProfile?: string): Promise<Session>;
  /**
   * A chat. Its pictures are data URLs, unless `pictures: 'refs'` leaves each
   * one the `nekko-blob:<name>` reference the chat file holds (a long agent
   * chat is megabytes of screenshots otherwise); resolve one with `sessionPicture`.
   * A chat on another computer (`@computer:id`) is always inline.
   */
  getSession(id: string, opts?: { pictures?: 'refs' | 'inline' }): Promise<Session | null>;
  /**
   * A chat of another computer a page at a time: its newest messages with the chat's own fields, or
   * with `before` (a message id) only `{ id, messages }` older than it. `omittedMessages` counts those older still.
   */
  getSessionPage(id: string, before?: string | null, limit?: number): Promise<Session | null>;
  /** Part of a tool's output that arrived `truncated`, from `offset`; `next` is where the following part starts. */
  readToolOutput(id: string, messageId: string, offset: number): Promise<{ text: string; next: number; total: number } | null>;
  /** The data URL of a picture a `pictures: 'refs'` chat names, or null when this computer does not have it. */
  sessionPicture(reference: string): Promise<string | null>;
  /**
   * The searchable text of up to 200 chats at once, by id (a missing chat is
   * `null`): what the chat finder and the command palette index, without
   * pictures, reasoning or tool output.
   */
  finderChatText(ids: string[]): Promise<Record<string, import('./session-summary.js').FinderChatText | null>>;
  /** Unsent composer state on the chat host, separate from the transcript. */
  getComposerDraft(sessionId: string): Promise<{ revision: string; draft: ComposerDraft | null }>;
  /** Compare-and-swap. Rejects a stale revision with `composer-draft-conflict`. */
  setComposerDraft(sessionId: string, revision: string, draft: ComposerDraft | null): Promise<{ revision: string }>;
  /** A sweep should pass `onlyIfNoComposerDraft` to protect drafts newer than its summary. */
  deleteSession(id: string, opts?: { onlyIfNoComposerDraft: true }): Promise<void>;
  setSessionWorkspace(sessionId: string, workspaceId?: string): Promise<Session | null>;
  setSessionSupportingWorkspaces(sessionId: string, workspaceIds: string[]): Promise<Session | null>;
  setSessionAttachments(sessionId: string, paths: string[]): Promise<Session | null>;
  sendChat(opts: SendOptions): Promise<void>;
  /** One image-generation turn: the prompt and the picture are appended to the chat. */
  localClipFrame?(): Promise<boolean>;
  photoFields?(): Promise<boolean>;
  photoSettings?(id: string): Promise<Pick<Session, 'chatType' | 'imageParams'> | null>;
  photoReceiptIds?(id: string): Promise<string[] | undefined>;
  photoReceipts?(): Promise<boolean>;
  generateImageTurn(opts: import('./chat.js').ImageTurnOptions): Promise<void | { duplicate: true }>;
  /** Read a script aloud in a voice chat; the reply arrives as turn events. */
  narrateTurn(opts: import('./chat.js').NarrateTurnOptions): Promise<void>;
  /** Read one part of a narration again (a new version); answers with the updated reply. */
  narrateRedo(opts: import('./chat.js').NarrateRedoOptions): Promise<import('./chat.js').ChatMessage>;
  /** Read every part again with one voice and speed; answers with the updated reply. */
  narrateRedoAll(opts: import('./chat.js').NarrateRedoAllOptions): Promise<import('./chat.js').ChatMessage>;
  /** Speak one line of a voice over again (a new version) and mix again; answers with the updated reply. */
  voiceOverRedo(opts: import('./chat.js').VoiceOverRedoOptions): Promise<import('./chat.js').ChatMessage>;
  /** Speak every line of a voice over again with one voice and speed. */
  voiceOverRedoAll(opts: import('./chat.js').VoiceOverRedoAllOptions): Promise<import('./chat.js').ChatMessage>;
  /** Make an earlier version of a voice over line the one in the mix. */
  voiceOverVersion(opts: import('./chat.js').VoiceOverVersionOptions): Promise<import('./chat.js').ChatMessage>;
  /** Fix lines of a voice over that run long: shorten the words, speed up, or let them run over. */
  voiceOverFit(opts: import('./chat.js').VoiceOverFitOptions): Promise<import('./chat.js').ChatMessage>;
  /** Make an earlier version of a part the active one; answers with the updated reply. */
  narrateVersion(opts: import('./chat.js').NarrateVersionOptions): Promise<import('./chat.js').ChatMessage>;
  /** Transcribe a recording or video in a voice chat; the reply arrives as turn events. */
  transcribeTurn(opts: import('./chat.js').TranscribeTurnOptions): Promise<void>;
  /** Change the voice in an attached recording or video; the reply arrives as turn events. */
  convertTurn(opts: import('./chat.js').ConvertTurnOptions): Promise<void>;
  editRecordingTurn(opts: import('./chat.js').EditRecordingOptions): Promise<void>;
  voiceOverTurn(opts: import('./chat.js').VoiceOverOptions): Promise<void>;
  /** The newest pictures an image chat made, newest last, keyed by message id. */
  sessionImages(sessionId: string, limit: number): Promise<Array<{ messageId: string; src: string }>>;
  abortChat(sessionId: string): Promise<void>;
  stopTask(sessionId: string, toolUseId: string): Promise<void>;
  backgroundTask(sessionId: string, toolUseId: string): Promise<void>;
  compactSession(sessionId: string, opts?: { newChat?: boolean; preserveLastTurn?: boolean }): Promise<Session>;
  cancelSessionCompaction(sessionId: string): Promise<void>;
  /** Append a prompt to a chat's run-queue (runs when the current turn ends). */
  queuePrompt(sessionId: string, input: string | import('./chat.js').QueuePayload): Promise<Session | null>;
  /** Remove a queued prompt by index. */
  dequeuePrompt(sessionId: string, index: number): Promise<Session | null>;
  /**
   * Steer the reply that is running: the text joins the transcript at the next
   * tool boundary, so the model sees it without the turn being stopped. A chat
   * that is not running queues it instead.
   */
  steerChat(sessionId: string, text: string): Promise<Session | null>;
  /** Stop active work, then start the selected queued prompt on the chosen model. Resolves when its turn ends. */
  interruptQueuedPrompt(sessionId: string, index: number, brain?: { providerId: string; modelId: string }): Promise<void>;
  sendQueuedPrompt(sessionId: string, index: number, brain?: { providerId: string; modelId: string }): Promise<void>;
  /**
   * Model-written next-step ideas for a chat that just answered: a few short
   * follow-ups for one-click chips plus the single most likely next message
   * (shown as composer ghost text). A sideband call on the chat's own provider
   * and model; null when there is nothing to suggest from (no reply yet,
   * unattended run, no usable provider). Never persists anything.
   */
  suggestReplies(sessionId: string): Promise<ReplySuggestions | null>;
  resourceQueue(action: string, input?: Record<string, unknown>): Promise<unknown>;
  /**
   * Model-drafted snippet for a prompt part the composer is missing (the
   * analyzer's click-to-fill chips). A sideband call on the chat's own provider
   * and model; null when there is no usable provider or the model returns
   * nothing usable, in which case the deterministic starter text is the
   * fallback. Never persists anything.
   */
  fillPromptPart(sessionId: string, part: string, draft: string): Promise<string | null>;
  /**
   * Next up's brief in a model's words (`nextUp:brief`): two or three
   * sentences from `facts`, on the default provider and model. `null` when
   * there is no usable model or the call failed.
   */
  writeBrief(facts: string): Promise<string | null>;
  /** The person's to-dos and notes, from the daemon (`todos:get`). */
  todos(): Promise<import('./todos.js').TodoBook>;
  /** Saves the whole book made on `book.rev`; an older revision is refused with the current book. */
  saveTodos(book: import('./todos.js').TodoBook): Promise<import('./todos.js').TodoSaveResult>;
  /** Brings in the panel's old browser-storage lists, once per profile. */
  importTodos(old: { todos: unknown[]; notes: unknown[] }): Promise<{ book: import('./todos.js').TodoBook } | { error: string }>;
  /** `scope` on "Allow all this session" / "Always allow all": the chat's folder boundary goes off too. */
  approveTool(sessionId: string, toolCallId: string, approved: boolean, scope?: 'session' | 'always' | { via: 'this computer'; /** Why not, for a web task's prompt (`DECLINE_REASONS`). */ reason: import('./web-task.js').DeclineReason }): Promise<void>;
  /**
   * Answer an `ask_user` call, which unblocks the turn that asked. Passing no
   * answers is a refusal to answer: the agent is told to pick and carry on
   * rather than left waiting.
   */
  answerQuestion(
    sessionId: string,
    callId: string,
    answers: import('./ask.js').AskAnswer[],
  ): Promise<boolean | null>; // false if already answered; older engines return null.
  /**
   * Answer a `request_secret` call from the chat's secret box (#2594): the
   * value goes to the engine, which sets it for the chat's commands and tells
   * the agent only that it was given. `null` skips it. Resolves false when
   * no turn waits on that call any more.
   */
  provideSecret(sessionId: string, callId: string, value: string | null): Promise<boolean>;
  /**
   * A reply's `secure-run` block as the engine reads it from the saved message,
   * or why it can't run. `body` is the block's text, which names the card.
   */
  secureRunCard(sessionId: string, messageId: string, body: string): Promise<import('./chat.js').SecureRunView>;
  secureRunState(sessionId: string, messageId: string, body: string): Promise<import('./chat.js').SecureRunState>;
  /** Run the card's command with these values. A field left out keeps what a failed run left. Resolves once it has started. */
  secureRun(sessionId: string, messageId: string, body: string, values: Record<string, import('./chat.js').SecureRunValue>, save?: string[]): Promise<import('./chat.js').SecureRunState>;
  /** Stop the run, skip the card, or claim its outcome to send. True for the one caller that did it. */
  secureRunEnd(sessionId: string, messageId: string, body: string, how: 'stop' | 'skip' | 'tell'): Promise<boolean>;
  /** Ask for a key the card needs. Answers where in Hypergate's manager to go, or null when it is ready. */
  secureRunKey(sessionId: string, messageId: string, body: string, use: string): Promise<string | null>;
  /** Move the file `field` was filled from to the Trash, if it is still the file the run used. */
  secureRunTrash(sessionId: string, messageId: string, body: string, field: string): Promise<import('./chat.js').SecureRunState>;
  /**
   * Every session currently waiting on a person, keyed by session id. The board
   * reads this on mount so a question asked while it was closed is still there.
   */
  pendingInput(): Promise<Record<string, PendingInput>>;
  /** The chats whose turn is running right now, so a screen that opens mid-run shows them working at once. */
  runningSessions(): Promise<string[]>;
  /** Active-profile counts keyed by opaque sign-in reference, excluding this chat. */
  subscriptionLoad?(sessionId: string): Promise<Record<string, number>>;

  /** Live terminal sessions (in-memory; they don't persist across restarts); `sessionId` narrows to one chat's. */
  listTerminals(filter?: { sessionId?: string }): Promise<TerminalInfo[]>;
  /** Shells the host detected as available to launch. */
  listShells(): Promise<ShellOption[]>;
  /** Spawn a PTY-backed shell, optionally scoped to a project / cwd / shell. */
  /** `claudeAccount`: run `claude` there on that Claude Code account (sets `CLAUDE_CONFIG_DIR`; a checked name, never a path). */
  createTerminal(opts?: { workspaceId?: string; sessionId?: string; cwd?: string; title?: string; shell?: string; cols?: number; rows?: number; claudeAccount?: string;
    /** An agent app opened on Nekko's models: the catalog's env templates, filled by the daemon from the Model Server and set on this terminal only (#3775). */
    agentEnv?: { vars: Record<string, string>; model?: string } }): Promise<TerminalInfo>;
  /** Fetch current info + retained raw scrollback (for reattaching a renderer); `maxBytes` keeps only the tail. */
  terminalSnapshot(id: string, opts?: { maxBytes?: number }): Promise<TerminalSnapshot | null>;
  /** Host aliases from the computer's ~/.ssh/config (display fields only). */
  listSshHosts?(): Promise<SshHost[]>;
  /** Open a terminal running `ssh <alias>` for a host from `listSshHosts`. */
  openSsh?(alias: string, opts?: { cols?: number; rows?: number; sessionId?: string; workspaceId?: string }): Promise<TerminalInfo>;
  /** Update a terminal's project/order (sidebar drag-and-drop). */
  updateTerminal(id: string, patch: { workspaceId?: string | null; order?: number; title?: string }): Promise<void>;
  /** Write raw input (keystrokes) to the PTY. */
  writeTerminal(id: string, data: string): Promise<void>;
  /** Tell the PTY its new viewport size so the shell reflows. */
  resizeTerminal(id: string, cols: number, rows: number): Promise<void>;
  /** Convenience: write a command line followed by Enter. */
  runInTerminal(id: string, command: string): Promise<void>;
  /** Send a control signal (e.g. interrupt → Ctrl-C). */
  signalTerminal(id: string, signal: 'interrupt'): Promise<void>;
  /** Kill the shell and forget the terminal. */
  closeTerminal(id: string): Promise<void>;

  /** Null when there is no estimate. Another computer's chat comes as totals per kind of source (`contextBundleOf`). */
  previewContext(sessionId: string, attachedPaths: string[]): Promise<ContextBundle | null>;
  toggleContextItem(sessionId: string, itemId: string, included: boolean, pinned: boolean): Promise<ContextBundle>;
  setContextPrefs(sessionId: string, prefs: import('./chat.js').ContextPrefs): Promise<void>;
  /** The built-in system prompt text of each profile (decision 0095). */
  promptProfileTexts(): Promise<Record<import('./context.js').PromptProfileName, string>>;

  /** Build/refresh the primary spec doc in the chat's workspace from the conversation. */
  buildSpec(sessionId: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  /** Build/refresh one artifact (by id) of the chat's spec methodology. */
  buildSpecDoc(sessionId: string, docId?: string, workspaceId?: string): Promise<{ ok: boolean; path?: string; docId?: string; message?: string }>;
  /** Read the live status of every artifact in the chat's spec methodology. */
  readSpecDocs(sessionId: string, workspaceId?: string): Promise<{ methodologyId: string; docs: import('./spec.js').SpecDocStatus[] }>;
  /** Set the spec methodology for a chat. */
  setSpecMethodology(sessionId: string, methodologyId: string): Promise<void>;
  /** Toggle a checklist item in the chat's tasks artifact. */
  toggleSpecTask(sessionId: string, lineIndex: number, workspaceId?: string): Promise<{ ok: boolean; message?: string }>;
  setSpecLinked(sessionId: string, linked: boolean): Promise<Session | null>;
  specPath(sessionId: string): Promise<string | null>;
  setSessionOptions(
    id: string,
    patch: Partial<Pick<Session, 'title' | 'pinned' | 'tags' | 'chatGroup' | 'order' | 'mode' | 'disabledTools' | 'effort' | 'disabledMcpServers' | 'disabledConnectors' | 'memory' | 'guidance' | 'readOtherChats' | 'toolApproach' | 'savedModeId' | 'orchestrate' | 'orchestrationMode' | 'offline' | 'cloudOnly' | 'incognito' | 'syncOff' | 'executionMode' | 'gitIsolation' | 'autoModel' | 'autoQuality' | 'autoProviderSwitch' | 'fusionPrimary' | 'approachSkills' | 'savedPromptIds' | 'thinking' | 'providerId' | 'modelId' | 'chatType' | 'imageParams' | 'voiceParams' | 'configurationsOpen' | 'interpret' | 'archivedAt' | 'privacy' | 'turnFailure' | 'allowedMcpTools' | 'knownRecipients' | 'automationAnswers'>> & { imageShape?: { width: number; height: number }; imageFields?: Partial<Omit<NonNullable<Session['imageParams']>, 'modelId'>> & { modelId?: string | null } },
    /** `chatOnly` leaves the new-chat defaults alone, for a change the app made rather than the user. */
    opts?: { chatOnly?: boolean },
  ): Promise<Session | null>;
  truncateSession(id: string, messageId: string): Promise<Session | null>;
  /** Delete chats within a window; returns how many were removed. */
  clearSessions(scope: import('./chat.js').ChatClearScope): Promise<number>;
  /** Compatibility no-op: archived history is retained indefinitely. */
  purgeExpiredArchives(): Promise<number>;
  /** What an export file holds, read on this computer. Writes nothing. The file says whose export it is; `provider` is only for a caller that already knows. */
  previewImport(request: { path: string; provider?: string }): Promise<ImportPreview>;
  /** Bring another provider's export file in as read-only chats (#2259). `path` is a file the person picked.
   *  `only`: the source chat ids to bring in; without it, every chat in the file. `memories`: the saved-memory entries to bring in; without it, none. */
  importExport(request: ImportRequest): Promise<ImportReceipt>;
  /** Take one import back out; chats changed since stay. */
  undoImport(batchId: string): Promise<ImportUndoResult>;
  /** Every import whose chats or notes are still here, newest first. */
  importBatches(): Promise<ImportBatch[]>;
  /** All local chat JSON and command-log bytes; count is archived chats only. Symlinks are not followed. */
  getHistoryUsage(): Promise<{ bytes: number; count: number }>;
  /** Delete archived chats in the selected updatedAt range; returns how many were removed. */
  clearHistory(range: 'today' | 'last-week' | 'older-2-weeks' | 'older-1-month' | 'older-6-months'): Promise<number>;
  /** A new chat with this one's conversation before `beforeMessageId` (all of it when omitted). */
  forkSession(id: string, beforeMessageId?: string): Promise<Session | null>;
  /** Reset all settings to defaults (keeps chats). */
  resetSettings(): Promise<AppSettings>;
  /** The fonts folder (created if missing) and the font files in it, base64 (Settings > Style). */
  listFonts(): Promise<{ dir: string; fonts: { family: string; file: string; data: string }[] }>;
  /** Delete everything: chats, settings, memory, and usage. */
  /** Delete everything this app keeps on this computer; `models` also deletes downloaded models and runtimes. */
  wipeAllData(opts?: { models?: boolean }): Promise<AppSettings>;
  listTools(): Promise<Array<{ name: string; description: string }>>;

  /** Open a native file picker (desktop) → chosen paths; browser → prompt. */
  openFilesDialog(): Promise<string[]>;
  /**
   * The on-disk path of a File the user dropped or pasted, when the OS handed
   * one over (a file copied in Explorer or Finder). Empty for a pasted blob
   * with no home, such as an image copied from a browser; see importAttachment.
   */
  pathForFile(file: File): string;
  /**
   * Save pasted bytes under the app's data dir so they can be attached like any
   * other file. Returns the saved path. `dataUrl` is a `data:<mime>;base64,` URL.
   */
  importAttachment(sessionId: string, name: string, dataUrl: string): Promise<string>;
  /** One base64 piece of a file for a chat on another computer, which attaches it once `total` bytes arrived. */
  uploadAttachment(sessionId: string, uploadId: string, name: string, offset: number, total: number, chunk: string): Promise<{ received: number; done: boolean }>;
  /** What reading an attached PDF gives, for its chip; null for any other file. Never its contents. */
  inspectAttachment(path: string): Promise<import('./attachments.js').AttachmentInspection | null>;
  ocrStatus(): Promise<import('./attachments.js').OcrStatus>;
  /** Starts the download and answers at once. `auto`: a file needs it and nobody was asked, so only with `installForFiles` on and nothing `held`. */
  ocrInstall(opts?: { auto?: boolean }): Promise<import('./attachments.js').OcrStatus>;
  ocrCancelInstall(): Promise<void>;
  ocrUninstall(): Promise<import('./attachments.js').OcrStatus>;
  /** Read an attached scan or photo now, so the turn does not wait for it. */
  ocrRead(path: string): Promise<import('./attachments.js').AttachmentInspection>;
  /** Decode supplied photo bytes on the local computer, with no arbitrary path reads. */
  normalizeHeic?(dataUrl: string): Promise<string>;
  /** Reveal/open a path with the OS (desktop) or a URL (web). */
  openPath(path: string): Promise<void>;

  listMemory(scope: MemoryScope, workspaceId?: string): Promise<MemoryEntry[]>;
  saveMemory(entry: MemoryEntry): Promise<MemoryEntry[]>;
  deleteMemory(id: string): Promise<void>;

  /** Explicit desktop controls only; not available through the browser bridge or as an agent tool. */
  prepareDependencies?<R extends DependencyPreparationRequest>(input: R): Promise<DependencyPreparationResult<R['action']>>;
  dependencyProjectSetup(): Promise<DependencyProjectSetup>;
  createDependencyProject(input: CreateDependencyProject): Promise<DependencyProject>;
  listWorkspaces(): Promise<WorkspaceFolder[]>;
  /** Ask the user for a folder; null when cancelled. Registers nothing. */
  pickFolder(): Promise<string | null>;
  addWorkspace(): Promise<WorkspaceFolder[]>;
  addWorkspaceByPath(path: string): Promise<WorkspaceFolder[]>;
  removeWorkspace(id: string): Promise<WorkspaceFolder[]>;
  /** Repositories the connected GitHub/GitLab accounts can reach, matching `query`. */
  listRepos(query?: string): Promise<import('./workspace.js').RemoteRepoList>;
  /**
   * Add a listed repository: the copy already on this computer, else a clone
   * into the repositories folder; for a sandbox chat (`sessionId`), its sandbox.
   */
  cloneRepo(repo: Pick<import('./workspace.js').RemoteRepo, 'provider' | 'fullName' | 'cloneUrl' | 'webUrl'>, opts?: { sessionId?: string }): Promise<import('./workspace.js').RepoCloneResult>;
  /** A sandbox chat's sandbox repositories, before the sandbox is set up (#2561). */
  setSandboxRepos(sessionId: string, repos: import('./chat.js').SandboxRepo[]): Promise<Session>;
  /**
   * After `path` is added: the folder to offer as the repositories folder (it,
   * or its parent, holds several repositories), or null. Null once a
   * repositories folder is chosen or the offer was made.
   */
  suggestRepoFolder(path: string): Promise<{ suggested: string } | null>;
  indexWorkspace(id: string): Promise<IndexStatus>;
  getIndexStatus(id: string): Promise<IndexStatus | null>;
  searchWorkspace(id: string, query: string): Promise<SearchHit[]>;
  listFiles(id: string): Promise<IndexedFile[]>;
  /**
   * Which branch a workspace folder is on, how dirty it is, and how far it has
   * drifted from its upstream. A folder that is not a repository answers
   * `repo: false` rather than failing. Cached host-side, so polling it per
   * sidebar card is cheap; pass `force` to bypass that cache.
   */
  getGitStatus(id: string, force?: boolean): Promise<import('./workspace.js').GitStatus>;
  /** A saved folder's own icon, read from the repo (`ICON_FILES` in crates/nekko-workspace/src/icon.rs), or null. */
  getWorkspaceIcon(id: string): Promise<import('./workspace.js').WorkspaceIcon | null>;
  getWorkspaceProjectKey(id: string): Promise<string | null>;
  /** A file a link names that its folder no longer has: another worktree of its repo, or git (read only, no network). */
  locateInRepo(request: { path: string; made: boolean }): Promise<import('./git.js').LocatedFile>;
  getChatProject(id: string): Promise<import('./workspace.js').ChatProject | null>;
  previewProjectIconPublish(request: import('./workspace.js').ProjectIconPublishRequest): Promise<import('./workspace.js').ProjectIconPublishPreview>;
  publishProjectIcon(request: import('./workspace.js').ProjectIconPublishRequest, confirmation: string): Promise<import('./workspace.js').ProjectIconPublication>;
  /** Every chat's isolated worktree across the configured projects, including deleted chats'. */
  listChatWorktrees(): Promise<import('./workspace.js').ChatWorktreeInfo[]>;
  /**
   * Remove a chat worktree's folder. Refused while the chat runs or the folder
   * has uncommitted changes; the branch is deleted only when fully merged.
   */
  removeChatWorktree(root: string): Promise<{ branchDeleted: boolean }>;
  /** The last storage measurement at once; starts a new one when it is over 10 minutes old or `refresh`. */
  getStorageUsage(refresh?: boolean): Promise<import('./storage.js').StorageUsage>;
  /** Total and free bytes of the data folder's volume; no folder walk. */
  getDiskSpace(): Promise<import('./storage.js').DiskSpace | null>;
  hasOldMergedWorktrees(): Promise<boolean>;
  /** What "Remove idle worktrees" would remove (clean, quiet 3 days, fully pushed or merged), and what it keeps. */
  worktreeOutputs?: import('./storage.js').WorktreeOutputsAction;
  scanIdleWorktrees(request: import('./storage.js').IdleScanRequest): Promise<import('./storage.js').IdleScanProgress | null>;
  /** Remove these worktrees, each checked again first; branches are always kept. */
  removeWorktrees(targets: import('./storage.js').RemoveWorktreeTarget[]): Promise<import('./storage.js').RemoveWorktreesResult>;
  /** The CI runner image folders and which are in use. */
  listRunnerImages(): Promise<import('./storage.js').RunnerImage[]>;
  /** Remove one leftover runner image (refused for any in use). */
  removeRunnerImage(name: string): Promise<{ freed: number }>;
  /** Docker and package manager caches on this computer; the last measurement unless over 10 minutes old or `refresh`. */
  listDevTools?(refresh?: boolean): Promise<import('./storage.js').DevToolsUsage>;
  /** Empty one package manager's cache with its own command. */
  cleanDevTool?(id: 'npm' | 'pnpm' | 'uv' | 'pip'): Promise<{ freed: number }>;
  /** Remove one kind of unused Docker data with Docker's own prune. */
  pruneDocker?(kind: import('./storage.js').DockerPartId): Promise<{ freed: number }>;
  /** Windows: stop Docker Desktop and WSL, compact its disk image (asks Windows for permission), start Docker again. */
  compactDocker?(): Promise<{ freed: number }>;
  /** Folders and Docker data that chats' commands made outside Nekko's folder, read from their command logs. */
  listAgentItems?(): Promise<import('./storage.js').AgentItems>;
  /** Remove one unused item from that list (checked again first; only Docker data and temp folders). */
  removeAgentItem?(item: { kind: import('./storage.js').AgentItemKind; name: string }): Promise<{ freed: number }>;
  /** Desktop only: the sites the browser that keeps web task sign-ins holds something for. Absent in the Local Web UI. */
  webTaskSites?(): Promise<string[]>;
  /** Desktop only: forget one site's sign-in in that browser, or every site's. */
  webTaskSignOut?(site?: string): Promise<void>;
  /** Desktop only: what a chat's web task is doing, for the strip above the composer. */
  webTaskState?(sessionId: string): Promise<import('./web-task.js').WebTaskState>;
  /** Desktop only: the person pauses or resumes the chat's web task, takes its window or hands it back. */
  webTaskControl?(sessionId: string, op: import('./web-task.js').WebTaskControl): Promise<import('./web-task.js').WebTaskState>;
  /** Desktop only: clear the app's browser caches (not sign-ins, local storage or chats). Absent in the Local Web UI. */
  clearAppCaches?(): Promise<void>;
  /** Desktop only: clear all the app's windows keep, and open it as on a new computer. The page goes away. */
  startFresh?(): Promise<void>;

  /** Read a file as text (for the in-app viewer/editor). */
  readFile(path: string): Promise<FileContent>;
  /** `kept`: the copy kept when a reply showed the file, once the file itself is gone. For a card in a chat. */
  readFile(path: string, opts: { kept: true }): Promise<FileContent>;
  readFile(path: string, opts: { copy: true }): Promise<FileCopy>;
  /** A bounded local raster preview; never returns the original bytes. */
  readImageThumbnail?(path: string): Promise<FileContent>;
  readImageThumbnails?(items: { path: string; chat: string }[]): Promise<(FileContent | null)[]>;
  /** A part of a local video from byte `from`, for the player in a chat. Absent from older hosts. */
  readVideoPart?(path: string, from: number): Promise<VideoPart>;
  /**
   * Serve a local .html page with its folder so it renders with its own
   * stylesheets, scripts and images (answered by the host, not the engine).
   * Absent, or rejecting, where nothing can serve it (a relayed browser):
   * the preview then falls back to the page's text in a scriptless frame.
   */
  serveHtmlPreview?(path: string, options: import('./html-preview.js').HtmlPreviewOptions): Promise<import('./html-preview.js').HtmlPreviewServed>;
  /** Stop serving a page `serveHtmlPreview` returned. */
  releaseHtmlPreview?(id: string): Promise<void>;
  /** Whether a page `serveHtmlPreview` returned is still served; false once the server let it go. */
  htmlPreviewAlive?(id: string): Promise<boolean>;
  /** Whether a loopback `http(s)` address (a dev server a reply linked to) accepts connections. Loopback only. */
  probePreviewLink?(url: string): Promise<boolean>;
  /**
   * Read a Library thumbnail from the on-disk cache (main/libraryThumbnails.ts, #3043).
   * Returns a data URL (`data:image/webp;base64,...`) or null when not cached.
   */
  libraryThumbGet?(path: string, revision: string | number): Promise<string | null>;
  /**
   * Keep an unlocked shared file as the copy for that share (main/sharedFiles.ts, #4720) and
   * answer its path, so Library opens it like any other file. The desktop app only.
   */
  saveSharedCopy?(id: string, name: string, bytes: Uint8Array, meta?: SharedCopyMeta): Promise<string>;
  /** Every shared copy kept, for Library's Shared with you files (#4728). The desktop app only. */
  listSharedCopies?(): Promise<SharedCopy[]>;
  /** Forget one share's kept copy. The desktop app only. */
  removeSharedCopy?(id: string): Promise<void>;
  /** Write a Library thumbnail to the on-disk cache. `data` is a data URL. */
  libraryThumbPut?(path: string, revision: string | number, data: string): Promise<void>;
  /**
   * Render a served HTML URL in a hidden off-screen window and return a PNG
   * data URL (or null when the page did not produce a frame). The URL must be
   * on `http://127.0.0.1`.
   */
  libraryThumbCapture?(url: string): Promise<string | null>;
  /** Write text to a file (in-app editor save). */
  writeFile(path: string, content: string): Promise<void>;
  /** List a directory's immediate entries (file explorer). */
  listDir(path: string): Promise<DirEntry[]>;
  /**
   * Scoped file access for remote callers (IO-33 FA-1): the folder is named
   * by chat or saved-folder id, paths are relative to it, escapes and
   * secret-looking files are refused. See {@link ScopedRoot}.
   */
  listScopedFiles(root: ScopedRoot, relPath: string): Promise<ScopedListing>;
  /** Files whose name (then path) holds `query`; gitignored files left out. */
  searchScopedFiles(root: ScopedRoot, query: string, limit?: number): Promise<ScopedSearch>;
  readScopedFile(root: ScopedRoot, relPath: string, opts?: { maxBytes?: number }): Promise<ScopedFile>;
  readScopedFile(root: ScopedRoot, relPath: string, opts: { copy: true }): Promise<FileCopy>;
  /** A file the agent linked in this chat, by its absolute path on the chat's computer. Nothing else can be read this way. */
  readLinkedFile(sessionId: string, path: string): Promise<import('./files.js').LinkedFile>;
  /**
   * Save text only if the file still has `expectHash` (null: only if it does
   * not exist yet); otherwise `{ ok: false, error: 'conflict', hash }`.
   */
  writeScopedFile(root: ScopedRoot, relPath: string, content: string, opts: { expectHash: string | null }): Promise<ScopedWriteResult>;
  /** The computer's logs: app, engine and each chat's agent run log (IO-33 FA-5). */
  listLogs(): Promise<LogInfo[]>;
  /** A log's redacted tail, or its redacted lines that hold `query`. */
  readLog(id: string, opts?: LogReadOptions): Promise<LogRead>;
  /** What Privacy Shield would replace before this chat's next request reaches a cloud model. */
  previewPrivacy(sessionId: string, draft: string): Promise<import('./privacy.js').PrivacyPreview>;
  /**
   * Fetch a remote photo for the chat through the host: public http(s) only,
   * size-capped and type-sniffed, returned as an inert data URL.
   */
  fetchRemoteImage(url: string): Promise<RemoteImage>;

  /** The chat's audit trail: what the agent did and who allowed it, never the data (crates/nekkod/src/audit.rs). */
  readAudit(sessionId: string): Promise<AuditEvent[]>;
  /** Files the agent changed this session (diff/approve). */
  listChanges(sessionId: string): Promise<FileChange[]>;
  /** Keep a file's changes, stop tracking it. */
  acceptChange(sessionId: string, path: string): Promise<void>;
  /** Keep all of a session's changes. */
  acceptAllChanges(sessionId: string): Promise<void>;

  /** Live PR state for every GitHub PR URL referenced in a chat's transcript. */
  listSessionPrs(sessionId: string, force?: boolean): Promise<import('./pr.js').PrInfo[]>;
  /** [`listSessionPrs`] for several of this computer's chats in one call (a board of cards), keyed by chat id. At most 64 chats. */
  listSessionPrsMany(sessionIds: string[], force?: boolean): Promise<Record<string, import('./pr.js').PrInfo[]>>;
  /** A PR's changed files + patches (for the diff pane). */
  getPrDiff(url: string): Promise<import('./pr.js').PrDiff>;
  /** Approve / decline / merge / reopen a PR. Always user-initiated. */
  prAction(url: string, action: import('./pr.js').PrAction): Promise<import('./pr.js').PrActionResult>;
  continuePrStack(sessionId: string, url: string): Promise<Session>;
  linkPrStack(sessionId: string, url: string): Promise<import('./pr.js').PrActionResult>;
  /** Open a PR from the workspace's current (pushed) branch, with gh or the GitHub token. */
  createPr(workspaceId: string, opts: import('./pr.js').PrCreateOptions): Promise<import('./pr.js').PrCreateResult>;
  /** Each check on a PR's head commit, and their rollup. */
  getPrChecks(url: string): Promise<import('./pr.js').PrCheckList>;
  /** Live state of any GitHub PR by URL (cached for a minute), or null when unreadable. */
  getPrInfo(url: string): Promise<import('./pr.js').PrInfo | null>;
  /** A GitHub issue's live state (open, completed, not planned), cached like a PR. */
  getIssueInfo(url: string): Promise<import('./pr.js').IssueInfo | null>;

  /** Git panel: every open PR/MR you authored on the connected hosts (cached; `force` reads afresh). */
  gitPanelPrs(force?: boolean): Promise<import('./git-panel.js').GitPrList>;
  /** Git panel: a PR's review threads and conversation. */
  gitPanelThreads(url: string): Promise<import('./git-panel.js').GitThreads>;
  /** Git panel: comment on a PR, or reply in one of its threads. */
  gitPanelComment(req: import('./git-panel.js').GitCommentRequest): Promise<import('./git-panel.js').GitActionResult>;
  /** Git panel: resolve or reopen a review thread. */
  gitPanelResolve(req: import('./git-panel.js').GitResolveRequest): Promise<import('./git-panel.js').GitActionResult>;
  /** Git panel: merge now, turn on auto-merge, or merge as admin. */
  gitPanelMerge(req: import('./git-panel.js').GitMergeRequest): Promise<import('./git-panel.js').GitActionResult>;
  /** Git panel: the background branch and worktree cleanup check (starts one when none ran, or with `force`). */
  gitPanelHygiene(force?: boolean): Promise<import('./git-panel.js').GitHygiene>;
  /** Git panel: delete these cleanup items (ids from the check). */
  gitPanelCleanup(ids: string[]): Promise<import('./git-panel.js').GitCleanupResult>;
  /** Git panel: put back what a cleanup removed. */
  gitPanelUndoCleanup(token: string): Promise<import('./git-panel.js').GitActionResult>;

  /**
   * Git in a workspace's folder (IO-33 FA-2). `workspaceId` is a saved folder's
   * id or `session:<chatId>`. Paths are relative to the folder. Changes answer
   * `{ ok: false, message }` when git refuses; nothing force-pushes, amends or
   * skips hooks. Each change drops the folder's cached `getGitStatus`.
   */
  gitDiff(workspaceId: string, opts?: import('./git.js').GitDiffOptions): Promise<import('./git.js').GitDiff>;
  gitLog(workspaceId: string, opts?: import('./git.js').GitLogOptions): Promise<import('./git.js').GitCommit[]>;
  gitShow(workspaceId: string, sha: string): Promise<import('./git.js').GitCommitDetail>;
  gitBranches(workspaceId: string): Promise<import('./git.js').GitBranches>;
  gitCompare(workspaceId: string, base: string, head: string): Promise<import('./git.js').GitCompare>;
  gitStage(workspaceId: string, paths: string[]): Promise<import('./git.js').GitResult>;
  gitUnstage(workspaceId: string, paths: string[]): Promise<import('./git.js').GitResult>;
  gitCommit(workspaceId: string, opts: import('./git.js').GitCommitOptions): Promise<import('./git.js').GitCommitResult>;
  /** A commit message for what is staged, from the default provider and model. */
  gitCommitMessage(workspaceId: string): Promise<import('./git.js').GitCommitMessage>;
  gitPush(workspaceId: string, opts?: import('./git.js').GitPushOptions): Promise<import('./git.js').GitPushResult>;
  gitSwitch(workspaceId: string, branch: string, opts?: import('./git.js').GitSwitchOptions): Promise<import('./git.js').GitSwitchResult>;
  /** Back out of a conflicted merge; `ok: false` when none is in progress. */
  gitMergeAbort(workspaceId: string): Promise<import('./git.js').GitResult>;

  /** Inline editor comments on a file (gutter "+" annotations the agent picks up). */
  listComments(path: string): Promise<LineComment[]>;
  addComment(path: string, line: number, lineText: string, comment: string): Promise<LineComment[]>;
  resolveComment(path: string, id: string): Promise<LineComment[]>;

  /** Design board: a workspace's UI page snapshots + persistent notes. */
  getDesignBoard(workspaceId: string): Promise<DesignBoard>;
  addDesignPage(workspaceId: string, label: string, url: string): Promise<DesignBoard>;
  updateDesignPage(workspaceId: string, pageId: string, patch: Partial<Pick<DesignPage, 'label' | 'url' | 'html'>>): Promise<DesignBoard>;
  removeDesignPage(workspaceId: string, pageId: string): Promise<DesignBoard>;
  addDesignNote(workspaceId: string, pageId: string, text: string): Promise<DesignBoard>;
  resolveDesignNote(workspaceId: string, pageId: string, noteId: string): Promise<DesignBoard>;
  /** Generate (or refine) an AI design concept from a prompt and/or a sketch. */
  generateDesign(workspaceId: string, input: GenerateDesignInput): Promise<DesignBoard>;

  /** Skills marketplace: what's installed, where installs can go, install/remove. */
  listInstalledSkills(): Promise<import('./skills-market.js').InstalledSkillRecord[]>;
  listExternalSkills(): Promise<import('./skills.js').SkillDef[]>;
  skillTargets(): Promise<import('./skills-market.js').InstallTargetInfo[]>;
  /** Plugins: the engine reads, checks and installs them; the Plugins page only shows what it answers. */
  listPlugins(): Promise<import('./plugins.js').InstalledPlugin[]>;
  inspectPlugin(pkg: import('./plugins.js').PluginPackageRef): Promise<import('./plugins.js').PluginInspection>;
  /** `approve` is the fingerprint the person was shown; without it a new plugin comes back as `needsApproval`. */
  installPlugin(pkg: import('./plugins.js').PluginPackageRef, approve?: string): Promise<import('./plugins.js').PluginInstallOutcome>;
  setPluginEnabled(id: string, enabled: boolean): Promise<import('./plugins.js').InstalledPlugin>;
  removePlugin(id: string): Promise<import('./plugins.js').InstalledPlugin>;
  /** The languages the plugins that are on bring, with their texts (#5467). An older engine has none. */
  pluginLanguages?(): Promise<import('./plugins.js').PluginLanguagePack[]>;
  pluginContributions(): Promise<import('./plugins.js').PluginContributions>;
  pluginLog(limit?: number): Promise<import('./plugins.js').PluginLogEvent[]>;
  /** The Claude Code plugins installed on the engine's computer, to add as Nekko plugins (#4331). */
  claudeCodePlugins(): Promise<import('./plugins.js').ClaudeCodePlugin[]>;
  /** Nekko's plugin catalog (#4338, #4339); `refresh` fetches it now instead of using a copy up to 6 hours old. */
  pluginCatalog?(refresh?: boolean): Promise<import('./plugins.js').PluginCatalog>;
  /** What installing a catalog plugin would do; its files are fetched and checked first. */
  inspectCatalogPlugin?(id: string): Promise<import('./plugins.js').CatalogInspection>;
  /** One of a catalog plugin's listed pictures (its `preview` or a `screenshots` path) as a data URL, checked against the release. */
  pluginCatalogImage?(id: string, path: string): Promise<import('./plugins.js').CatalogImage>;
  /** Installs or updates a catalog plugin; `approve` is the fingerprint the person was shown. */
  installCatalogPlugin?(id: string, approve?: string): Promise<import('./plugins.js').PluginInstallOutcome>;
  /** What installing a plugin from a Git repository would do (#4825): https URLs only, `ref` a branch, tag or commit. The repository is fetched and checked first. */
  inspectGitPlugin?(url: string, ref?: string): Promise<import('./plugins.js').GitInspection>;
  /** Installs or updates a plugin from a Git repository; `approve` is the fingerprint the person was shown. */
  installGitPlugin?(url: string, ref?: string, approve?: string): Promise<import('./plugins.js').PluginInstallOutcome>;
  /** The surface registry: official surfaces, then plugins' panels, monitors and commands (#4332). */
  pluginSurfaces(): Promise<import('./plugins.js').PluginSurfaces>;
  /** Runs an agent tool for a plugin with `tools:run`, as the plugin, in its folders only (#4334). */
  pluginRunTool(id: string, call: { tool: string; input: Record<string, unknown> }): Promise<import('./plugins.js').PluginToolResult>;
  pluginToolAccess(id: string): Promise<import('./plugins.js').PluginToolAccess>;
  /** Only from Settings or the CLI: never reachable from a plugin's frame. */
  setPluginToolAccess(id: string, access: import('./plugins.js').PluginToolAccess): Promise<import('./plugins.js').PluginToolAccess>;
  pluginToolAsks(): Promise<import('./plugins.js').PluginToolAsk[]>;
  answerPluginToolAsk(id: string, approved: boolean): Promise<void>;
  /** A chat panel's own data for one chat (#5069). The renderer names the plugin and the chat its panel sits under; the engine checks both. */
  pluginChatGet(id: string, chat: string, key: string): Promise<ChatCallResult<unknown>>;
  pluginChatSet(id: string, chat: string, key: string, value: unknown): Promise<ChatCallResult<null>>;
  pluginChatDelete(id: string, chat: string, key: string): Promise<ChatCallResult<null>>;
  pluginChatKeys(id: string, chat: string): Promise<ChatCallResult<string[]>>;
  /** A plugin's question arrived or went away: re-read `pluginToolAsks()`. */
  onPluginToolAsks?(cb: () => void): () => void;
  /** A plugin was installed, updated, switched or removed, from any app (`plugin dev` too). */
  onPluginsChanged?(cb: (e: { id: string }) => void): () => void;
  /** The person's customizations, as one document the engine keeps (#4335). */
  getCustomizations(): Promise<import('./customizations.js').Customizations>;
  updateCustomizations(patch: import('./customizations.js').CustomizationsPatch): Promise<import('./customizations.js').Customizations>;
  onCustomizationsChanged?(cb: (doc: import('./customizations.js').Customizations) => void): () => void;
  /** Next up's own to-dos and notes (`notebook:get`), kept by the engine for every window, phone and synced computer. */
  notebook?(): Promise<Notebook>;
  /** Add, replace or remove to-dos and notes by id (`notebook:update`); answers the whole notebook. */
  updateNotebook?(ops: NotebookOp[]): Promise<Notebook>;
  onNotebookChanged?(cb: (book: Notebook) => void): () => void;
  /** Writes what shows and a theme as a Style plugin package. */
  exportStylePlugin(opts: { name: string; theme?: import('./customizations.js').StyleTheme | null; author?: string }): Promise<import('./customizations.js').StyleExport>;
  /** Writes one saved prompt as a Style plugin package (#5463). An older engine has no such channel. */
  exportPromptPlugin?(prompt: { name: string; text: string }): Promise<import('./customizations.js').StyleExport>;
  /** An app's config file and what Nekko has changed in it (OpenClaw first, #3774). */
  appConfigStatus(app: string): Promise<import('./app-config.js').AppConfigStatus>;
  appConfigPlan(app: string, action: import('./app-config.js').AppConfigAction, options?: import('./app-config.js').UseNekkoOptions): Promise<import('./app-config.js').AppConfigPlan>;
  appConfigApply(app: string, action: import('./app-config.js').AppConfigAction, options?: import('./app-config.js').UseNekkoOptions, fingerprint?: string): Promise<import('./app-config.js').AppConfigApplied>;
  /** Whether each agent app's binary is installed, with its version (the Agent apps page, #3775). */
  detectAgentApps(apps: { id: string; bin: string }[]): Promise<import('./agent-apps.js').AgentAppDetection[]>;
  installSkill(
    skillId: string,
    target: import('./skills-market.js').InstallTarget,
    payload?: import('./skills-market.js').MarketplaceSkill,
  ): Promise<{ ok: boolean; message?: string; installed: import('./skills-market.js').InstalledSkillRecord[] }>;
  uninstallSkill(
    skillId: string,
    target: import('./skills-market.js').InstallTarget,
  ): Promise<import('./skills-market.js').InstalledSkillRecord[]>;

  /** Benchmarks feed from nekko-bench (cached, with bundled snapshot fallback). */
  benchResults(refresh?: boolean): Promise<BenchResultsResponse>;
  /**
   * Skills from GitHub. `listSkillSources` shows the default shelves from the
   * daily index (one download, refreshed on open at most every 6 hours) and the
   * user's own shelves from their cache unless `refresh` (true = every shelf, a
   * repo = that one); preview/fetch/search use the network.
   */
  listSkillSources(refresh?: boolean | string): Promise<import('./skill-sources.js').SkillSourceListing[]>;
  previewSkillUrl(input: string): Promise<import('./skill-sources.js').SkillPreview>;
  fetchRemoteSkill(skill: import('./skill-sources.js').RemoteSkill): Promise<import('./skill-sources.js').SkillFetchResult>;
  searchSkills(query: string): Promise<import('./skill-sources.js').SkillSearchResult>;
  /** The Trending ranking. Downloads only when called (the Marketplace opening), at most every 6 hours unless `refresh`. */
  skillRanking(refresh?: boolean): Promise<import('./skill-ranking.js').SkillRankingResult>;

  /** Automation tasks: scheduled, recurring, and long-running background agents. */
  listTasks(): Promise<AutomationTask[]>;
  createTask(task: NewTask): Promise<AutomationTask[]>;
  updateTask(id: string, patch: Partial<AutomationTask>): Promise<AutomationTask[]>;
  deleteTask(id: string): Promise<AutomationTask[]>;
  runTaskNow(id: string): Promise<void>;

  /** Training/goal runs: the data-scientist agent + experiment tree engine. */
  listTrainingRuns(): Promise<TrainingRun[]>;
  createTrainingRun(input: NewTrainingRun): Promise<TrainingRun>;
  updateTrainingRun(id: string, patch: Partial<TrainingRun>): Promise<TrainingRun[]>;
  deleteTrainingRun(id: string): Promise<TrainingRun[]>;
  startTrainingRun(id: string): Promise<TrainingRun[]>;
  pauseTrainingRun(id: string): Promise<TrainingRun[]>;
  stopTrainingRun(id: string): Promise<TrainingRun[]>;
  /** Inject a hint / new approach / new-data pointer into the next turn. */
  addTrainingHint(id: string, text: string): Promise<TrainingRun[]>;

  /** Workflows: GitHub-Actions-style automation with routed steps and triggers. */
  listWorkflows(): Promise<WorkflowsSnapshot>;
  createWorkflow(input: NewWorkflow): Promise<Workflow | undefined>;
  updateWorkflow(id: string, patch: Partial<Workflow>): Promise<Workflow | undefined>;
  deleteWorkflow(id: string): Promise<WorkflowsSnapshot>;
  duplicateWorkflow(id: string): Promise<Workflow | undefined>;
  /** Start a workflow by hand; resolves when the run finishes. */
  runWorkflow(id: string): Promise<WorkflowRun | undefined>;
  /** Stop a run in progress (aborts whatever step is mid-flight). */
  cancelWorkflowRun(runId: string): Promise<void>;
  /** Run history, newest first, for one workflow or all of them. */
  listWorkflowRuns(workflowId?: string): Promise<WorkflowRun[]>;
  /** Look at what an automation still needs, now; kept on it as `needs`. */
  checkWorkflowSetup(id: string): Promise<import('./workflows.js').WorkflowNeed[]>;
  /** The chat that looks into why a run stopped. `output`: it is new, and this is what the run said, to send with the question. */
  lookIntoRun(runId: string): Promise<{ sessionId: string; output?: string }>;
  /** Answer what a waiting run asks. The first answer wins. */
  answerWorkflowRun(answer: { runId: string; hash: string; yes: boolean; text?: string }): Promise<import('./workflows.js').WorkflowAnswer>;
  /** Every skill a workflow's skill step can run, built-in first, then installs, other tools' and Claude Code plugins'. */
  listWorkflowSkillDefs(): Promise<import('./skills.js').SkillDef[]>;
  /** Offer an event to every listening workflow; returns the runs it started. */
  dispatchWorkflowEvent(event: WorkflowEvent): Promise<WorkflowRun[]>;
  /** Builds the runner VM image on this Mac. Rejects with a sentence, like the runner calls. */
  imageStatus(): Promise<ImageView>;
  imagePlan(): Promise<ImagePlan>;
  buildImage(req: ImageBuildRequest): Promise<ImageView>;
  resumeImage(): Promise<ImageView>;
  cancelImage(): Promise<ImageView>;
  /** The Linux runner image: Ubuntu, provisioned on this Mac. Rejects with a sentence. */
  linuxImageStatus(): Promise<LinuxImageView>;
  buildLinuxImage(): Promise<LinuxImageView>;
  cancelLinuxImage(): Promise<LinuxImageView>;
  /** CI runners on this Mac. Rejects where the daemon serves none (not macOS, or an older daemon). */
  listRunners(): Promise<RunnerView[]>;
  connectRunner(req: ConnectRequest): Promise<RunnerView>;
  /** Resolves with the settings the daemon kept, which may be clamped. */
  /** A patch: only the keys to change. */
  updateRunner(id: string, settings: Partial<RunnerSettings>): Promise<RunnerView>;
  approveRunnerNetwork(id: string, settings: Partial<RunnerSettings>, networkId: string): Promise<RunnerView>;
  removeRunner(id: string): Promise<null>;
  setRunnerEnabled(id: string, enabled: boolean): Promise<RunnerView>;
  /** The end of a recent job's log; rejects with a sentence when it cannot be read. */
  runnerJobLog(id: string, jobId: number): Promise<string>;
  /** A recent job's VM console log, by the line's `vm`; rejects with a sentence. */
  runnerVmLog(id: string, vm: string): Promise<string>;
  /** A running slot's console so far, by the slot's `vm`; rejects with a sentence. */
  runnerLiveLog(id: string, vm: string): Promise<string>;
  /** Acts on a job the runner's view lists; rejects with a sentence. */
  runnerJob(id: string, action: JobAction, repo: string, jobId: number): Promise<null>;
  /** Accounts `gh` is signed in to; empty without `gh`. */
  githubAccounts(): Promise<GithubAccounts>;
  /** `url` is the page to open in the browser, or null when GitHub has nothing left to do. */
  githubStart(req: GithubStartRequest): Promise<{ url: string | null }>;
  /** Also picks a pending app back up, so a sheet opened after a quit resumes at Install. */
  githubStatus(): Promise<GithubSetupView>;
  /** Stops waiting. The app and its key stay, so the next start resumes. */
  githubCancel(): Promise<GithubSetupView>;
  /** `confirmed`: the owner set it themselves, so GitHub is not asked. Either way, `done` lets the runner start. */
  setForkApproval(req: { runnerId: string; confirmed?: boolean }): Promise<ForkApproval>;

  listConnectors(): Promise<ConnectorConfig[]>;
  connectConnector(kind: ConnectorKind, token: string, settings?: Record<string, string>): Promise<ConnectorConfig[]>;
  disconnectConnector(kind: ConnectorKind): Promise<ConnectorConfig[]>;
  fetchConnector(kind: ConnectorKind, query?: string): Promise<ConnectorResource[]>;
  /**
   * Next up's read of a task tool (`connector:assigned`): the open tasks assigned to
   * the connected account itself, with `due` and `status` where the tool has them,
   * and `me`, the names the connected accounts go by.
   */
  assignedTasks(kind: ConnectorKind): Promise<{ me: string[]; items: ConnectorResource[] }>;
  /**
   * Next up's write-back (`connector:act`): mark a task done or add a comment. Refused
   * unless the tool can be updated and the person turned it on (`nextUp.writeBack`).
   */
  updateTicket(kind: ConnectorKind, id: string, action: 'done' | 'comment', text?: string): Promise<{ ok: true }>;
  /** Sign-ins already on this computer a connector can use in one click (account names only). */
  detectConnectors(): Promise<DetectedConnectors>;
  /** Connect GitHub with the GitHub CLI's sign-in; the daemon reads the token itself. */
  importConnectorCli(kind: ConnectorKind): Promise<ConnectorConfig[]>;
  /** Every repository GitHub or GitLab reaches, including the ones removed from the app. */
  connectorRepos(kind: ConnectorKind): Promise<import('./workspace.js').RemoteRepoList>;
  /** Replace the repositories and owners a git connector leaves out of Add repository and chat context. */
  excludeConnectorRepos(kind: ConnectorKind, choice: RepoExclusions): Promise<ConnectorConfig[]>;
  /** Connector accounts (#4973): every sign-in, without tokens. */
  listConnectorAccounts(): Promise<ConnectorAccount[]>;
  /** Which providers this build can sign in to. */
  connectorAccountProviders(): Promise<AccountProviderAvailability[]>;
  /** Start a sign-in for these products; open the returned `authUrl` in the browser. Desktop only. */
  beginConnectorAccount(provider: AccountProvider, products: ConnectorKind[], opts?: AccountBeginOptions): Promise<AccountSignInSession>;
  cancelConnectorAccount(sessionId: string): Promise<void>;
  /** What can be chosen inside a product on an account: calendars, folders, sites, projects, teams, boards, servers. */
  connectorAccountChoices(accountId: string, product: ConnectorKind, parent?: string): Promise<AccountChoice[]>;
  updateConnectorAccount(accountId: string, patch: AccountPatch): Promise<ConnectorAccount[]>;
  /** Forget an account and its token (revoking it where the service allows). */
  removeConnectorAccount(accountId: string): Promise<ConnectorAccount[]>;

  /** Which agent CLIs are present and whether Nekko is installed as an MCP subagent. */
  detectAgentTools(): Promise<AgentToolStatus[]>;
  /**
   * Merge the nekko-agent MCP entry into a tool's config (backs up to
   * <file>.bak first). The desktop transport points the entry at this app's
   * running server; pass a target to override what it writes.
   */
  installSubagent(tool: AgentToolId, target?: SubagentTarget): Promise<SubagentInstallResult>;
  /** The manual copy-paste config for a tool (target path + snippet). */
  subagentSnippet(tool: AgentToolId, target?: SubagentTarget): Promise<SubagentSnippet>;

  classifyCommand(command: string): Promise<import('./guardrails.js').GuardrailDecision>;
  saveGuardrail(rule: GuardrailRule): Promise<GuardrailRule[]>;

  billingConnect(provider: 'openai' | 'anthropic', key: string): Promise<{ month: string; organizationUsd: number; endExclusiveMs: number }>;
  billingRead(provider: 'openai' | 'anthropic'): Promise<{ month: string; organizationUsd: number; endExclusiveMs: number } | null>;
  billingDisconnect(provider: 'openai' | 'anthropic'): Promise<void>;
  getUsageSummary(): Promise<UsageSummary>;
  getLimits(tokenKey: string, refresh?: boolean): Promise<SubscriptionLimits | undefined>;
  /** Why the last quota read for this key failed, when it did. */
  getLimitsProblem(tokenKey: string): Promise<import('./limits.js').LimitsProblem | undefined>;

  oauthBegin(provider: OAuthProvider): Promise<OAuthSessionInfo>;
  oauthFinish(sessionId: string, pasted: string): Promise<OAuthStatus>;
  oauthCancel(sessionId: string): Promise<void>;
  oauthStatus(providerConfigId: string): Promise<OAuthStatus>;
  oauthSignOut(providerConfigId: string): Promise<void>;
  /** Import tokens from the official CLI credential files without returning the secrets. */
  importCliAuth(): Promise<Record<OAuthProvider, boolean>>;

  enableRemote(relayUrl: string): Promise<import('./remote.js').RemoteStatus>;
  disableRemote(): Promise<import('./remote.js').RemoteStatus>;
  getRemoteStatus(): Promise<import('./remote.js').RemoteStatus>;
  /** Inbound messaging channels (Telegram bot, …): live per-channel state. */
  getMessagingStatus(): Promise<import('./messaging.js').MessagingStatus>;
  getRemotePairing(): Promise<import('./remote.js').RemotePairing | null>;
  /** Mint a short-lived single-use pairing code for enrolling a new device. */
  startRemotePairing(route?: import('./remote.js').DeviceRoute): Promise<import('./remote.js').PairingGrant>;
  /** A pairing code that enrolls a computer, not a phone. */
  startComputerPairing(): Promise<import('./remote.js').PairingGrant>;
  listComputers(): Promise<import('./computers.js').ComputerStatus[]>;
  /** Refresh live activity on paired computers; return the labels that could not be reached. */
  refreshConnectedActivity(): Promise<string[]>;
  /** Connect to a computer with its pairing link. Rejects with what to do next. */
  pairComputer(link: import('./computers.js').ComputerPairingLink): Promise<import('./computers.js').ComputerStatus>;
  renameComputer(id: string, name: string): Promise<import('./computers.js').ComputerStatus[]>;
  setComputerColor(id: string, color: number): Promise<import('./computers.js').ComputerStatus[]>;
  forgetComputer(id: string): Promise<import('./computers.js').ComputerStatus[]>;
  /** Its live hardware readings, for the Monitors dock. */
  computerStats(id: string): Promise<{ system: import('./monitor.js').SystemStats | null; gpu: import('./models.js').GpuStats | null }>;
  /** Its Model Server, as the phone view reports it. Null with Read off over there. */
  computerEngineStatus(id: string): Promise<{ running: boolean; installed?: boolean; resident: unknown[] } | null>;
  /** What a connected computer's monitors read, through the computer's own gate (its phone views). */
  computerRead(id: string, channel: 'activity:state' | 'tasks:list' | 'workflows:list' | 'providers:list' | 'limits:get' | 'usage:summary' | 'models:list' | 'workspace:addByPath' | 'repos:list' | 'repos:clone', args?: unknown[]): Promise<unknown>;
  /** How a connected computer's Model Server loads and keeps models; its gate refuses these while it keeps its own settings. */
  computerModelServer(id: string, channel: 'model:load' | 'model:unload' | 'engine:unloadAll' | 'engine:settings', args?: unknown[]): Promise<unknown>;
  /**
   * The models of a computer on this same account: what is there, downloads, deleting, and the
   * favorites and default its settings hold. Its gate refuses every other computer (`COMPUTER_ACCESS.ownerRead`).
   */
  computerModels(id: string, channel: ComputerModelsChannel, args?: unknown[]): Promise<unknown>;
  /** A new chat on that computer, in one of its folders. */
  createSessionOn(computerId: string, workspaceId?: string, expectedProfile?: string): Promise<Session>;
  /**
   * Connect to one of your own computers from an organization's list, with no
   * pairing (decision 0102). Answers its row in the Computers list; rejects
   * with what to do next.
   */
  connectFleetComputer(orgId: string, deviceId: string): Promise<import('./computers.js').ComputerStatus>;
  /** Set the icon in that machine's own settings; empty removes it. */
  setComputerIcon(id: string, icon: string): Promise<import('./computers.js').ComputerStatus[]>;
  /** Its providers and folders; null when it has never answered. */
  computerCatalog(id: string): Promise<import('./computers.js').ComputerCatalog | null>;
  onComputersUpdated(cb: () => void): () => void;
  /** Computers on this network with a pairing lobby open (their link is being made). */
  nearbyComputers(): Promise<import('./computers.js').NearbyComputer[]>;
  /** While a link is open, let a computer on this network ask for it; it is sent only after Pair. */
  openComputerLobby(link: import('./computers.js').ComputerPairingLink): Promise<{ lobby: string }>;
  /** Pair or Don't pair, for the computer the lobby is asking about. */
  answerComputerLobby(pair: boolean): Promise<void>;
  closeComputerLobby(): Promise<void>;
  /** Join a nearby computer's lobby: the code to compare. Pairing follows when its owner taps Pair. */
  joinComputerLobby(found: import('./computers.js').NearbyComputer): Promise<{ code: string }>;
  onComputerLobby(cb: (e: import('./computers.js').ComputerLobbyEvent) => void): () => void;
  listRemoteDevices(): Promise<import('./remote.js').RemoteDevice[]>;
  revokeRemoteDevice(deviceId: string): Promise<import('./remote.js').RemoteDevice[]>;
  renameRemoteDevice(deviceId: string, name: string): Promise<import('./remote.js').RemoteDevice[]>;
  /** Rotate the pairing secret: re-keys the room; every device must re-pair. */
  rotateRemoteSecret(): Promise<import('./remote.js').RemoteStatus>;
  /** Turn a paired phone's Read or Change access on or off (IO-33). Returns every device. */
  setRemoteAccess(deviceId: string, access: { read?: boolean; change?: boolean }): Promise<import('./remote.js').RemoteDevice[]>;
  /** #5832: let this phone make, change, stop and delete automations. */
  allowRemoteAutomations?(deviceId: string): Promise<import('./remote.js').RemoteStatus>;
  /** #5832: take that back, or turn the question down. */
  stopRemoteAutomations?(deviceId: string): Promise<import('./remote.js').RemoteStatus>;
  /** #5832: a phone asked, or an answer changed (`RemoteStatus.automationPhones`). */
  onRemoteAutomations?(cb: (change: import('./remote.js').RemoteAutomationsChange) => void): () => void;
  /** Decision 0116: how a paired device may reach this computer. */
  setRemoteRoute?(deviceId: string, route: import('./remote.js').DeviceRoute): Promise<import('./remote.js').RemoteDevice[]>;
  /** Decision 0116: the relays this computer is also reachable through, besides the main one. */
  setRemoteRelays?(urls: string[]): Promise<import('./remote.js').RemoteStatus>;
  /** Decision 0128: whether devices of this computer's Nekko Cloud account connect without pairing. */
  setRemoteAccountDevices?(on: boolean): Promise<import('./remote.js').RemoteStatus>;
  /** A paired phone's Change actions, oldest first, allowed or refused (IO-33). */
  getRemoteActivity(deviceId: string): Promise<import('./phone-access.js').PhoneActivityEntry[]>;
  /**
   * The relay this computer runs itself, bound to its Tailscale address, so
   * phones on the tailnet reach it with nothing in between. Desktop only.
   */
  localRelayStatus(): Promise<import('./relay-route.js').LocalRelayStatus>;
  /** Switch it on (and keep it on across restarts); reports why if it can't start. */
  localRelayStart(): Promise<import('./relay-route.js').LocalRelayStatus>;
  localRelayStop(): Promise<import('./relay-route.js').LocalRelayStatus>;
  /** Also listen on this computer's private LAN addresses (on by default). Desktop only. */
  localRelaySetLan(on: boolean): Promise<import('./relay-route.js').LocalRelayStatus>;
  /**
   * "Visible on this network": answer mDNS for `_nekko-agent._tcp` so phones
   * on the same Wi-Fi can list this computer. Off by default; says nothing
   * that gets a phone into the room. Desktop only.
   */
  networkVisibilityStatus(): Promise<import('./relay-route.js').NetworkVisibilityStatus>;
  networkVisibilityStart(): Promise<import('./relay-route.js').NetworkVisibilityStatus>;
  networkVisibilityStop(): Promise<import('./relay-route.js').NetworkVisibilityStatus>;
  /** Features held back until the person has read why Windows is about to ask about network access. Desktop only. */
  networkAskStatus(): Promise<import('./relay-route.js').NetworkAskStatus>;
  /** True: go on, so they open and Windows asks. False: not now. */
  networkAskAnswer(ok: boolean): Promise<import('./relay-route.js').NetworkAskStatus>;
  onNetworkAsk(cb: (s: import('./relay-route.js').NetworkAskStatus) => void): () => void;

  /**
   * Settings → Security (SK-4, SK-5; step-up-desktop.ts). Optional: only the
   * desktop app and the Local Web UI have them.
   */
  securityStatus?(): Promise<import('./step-up-desktop.js').SecurityStatus>;
  securityChallenge?(): Promise<import('./step-up-desktop.js').DesktopStepUpChallenge>;
  /** Answer the step-up sheet for an action class: covers it on this surface for five minutes. */
  securityConfirm?(action: string, proof: import('./step-up-desktop.js').DesktopStepUpProof): Promise<import('./step-up-desktop.js').StepUpConfirmed>;
  securityRegisterBegin?(kind: import('./step-up.js').SecurityCredentialKind): Promise<import('./step-up-desktop.js').SecurityRegisterBegin>;
  securityRegisterKey?(input: import('./step-up-desktop.js').SecurityRegisterKeyInput): Promise<import('./step-up-desktop.js').SecurityMethodAdded>;
  securityTotpBegin?(): Promise<import('./step-up-desktop.js').SecurityTotpBegin>;
  securityTotpConfirm?(code: string, name?: string): Promise<import('./step-up-desktop.js').SecurityMethodAdded>;
  securityEnable?(): Promise<import('./step-up-desktop.js').SecurityStatus>;
  /** Turn step-up off: any registered method, or a recovery code. */
  securityDisable?(proof: import('./step-up-desktop.js').DesktopStepUpProof | null): Promise<import('./step-up-desktop.js').SecurityStatus>;
  /** Remove a key (its id) or the code app (`totp`): with step-up on, a different method or a recovery code. */
  securityRemoveMethod?(id: string, proof: import('./step-up-desktop.js').DesktopStepUpProof | null): Promise<import('./step-up-desktop.js').SecurityStatus>;
  /** Rename a key (its id) or the code app (`totp`); an empty name goes back to the default. Guarded like adding a method. */
  securityRenameMethod?(id: string, name: string): Promise<import('./step-up-desktop.js').SecurityStatus>;
  /** Ten new recovery codes, shown once; the old ones stop working. */
  securityRecoveryCodes?(): Promise<string[]>;
  /**
   * Run a WebAuthn ceremony where WebAuthn works: in the page itself in a
   * browser, in a loopback ceremony window on the desktop.
   */
  webAuthnCeremony?(request: import('./step-up-desktop.js').WebAuthnCeremonyRequest): Promise<import('./step-up-desktop.js').WebAuthnCeremonyResult>;
  /**
   * Who answers a `step-up-required` refusal: the page's step-up sheet. The
   * transport calls it with the refused action class and, when it resolves
   * true (confirmed), calls again once.
   */
  setStepUpHandler?(handler: ((action: string | null, message: string) => Promise<boolean>) | null): void;

  /** Running version + edition. */
  getAppInfo(): Promise<AppInfo>;
  /** The Claude policy nekkod enforces (shipped table, signed override, dev preview). */
  getClaudePolicy(): Promise<import('./claude-policy.js').ClaudePolicyStatus>;
  /** The chat's folders whose Claude Code settings were left out, and every folder trusted in this profile. */
  claudeFolderTrust(sessionId?: string): Promise<import('./chat.js').ClaudeFolderTrust>;
  /** Trust a folder the chat is waiting on, or stop trusting one. Applies from the next message. */
  claudeTrustFolder(sessionId: string | null, folder: string, on: boolean): Promise<import('./chat.js').ClaudeFolderTrust>;
  /** One provider's row for a Claude capability, with the reason line when it is off. */
  getClaudeCapability(providerId: string, capability: import('./claude-policy.js').ClaudeCapability): Promise<import('./claude-policy.js').ClaudeCapabilityStatus>;
  /** Plan usage for a Claude provider: none today; example data in the dev-only preview. */
  getClaudePlanUsage(providerId: string): Promise<import('./claude-policy.js').ClaudePlanUsageStatus>;
  /** How many background tasks each Claude Agent chat's Claude Code still runs, by chat id (chats with none are left out). */
  claudeBackgroundTasks(): Promise<Record<string, number>>;
  /** The agent apps that can run in a chat over ACP, and whether each is installed on this computer. */
  acpApps(): Promise<import('./agent-apps.js').AcpAppStatus[]>;
  /** Whether an installed agent app is signed in, by its own answer (starts it once, briefly). */
  acpSignIn(appId: string): Promise<import('./agent-apps.js').AcpSignInStatus>;
  /**
   * Whether the user's Claude Code is installed and signed in; records it for
   * `providerId`'s policy rows. Before a provider is saved, `account` names the
   * Claude Code account to check (none: the default login).
   */
  getClaudeCodeStatus(providerId?: string, account?: string): Promise<import('./claude-policy.js').ClaudeCodeStatus>;
  /** Connect configured MCP servers and return their status + tools. */
  getMcpStatus(): Promise<import('./mcp.js').McpServerStatus[]>;
  /** Probe for a local Hypergate daemon (`hypergated`) and return its gateway info. */
  detectHypergate(port?: number): Promise<import('./mcp.js').HypergateInfo | null>;
  /** Connect to a local Hypergate daemon: claim a token, save the entry, bring its tools online. */
  connectHypergate(port?: number): Promise<import('./mcp.js').HypergateInfo | null>;
  /** Whether Hypergate is on this computer, and the running daemon's info if it answers. */
  checkHypergate(port?: number): Promise<import('./mcp.js').HypergateCheck>;
  /** Start an installed Hypergate and wait for it to answer; null if it did not come up. */
  startHypergate(port?: number): Promise<import('./mcp.js').HypergateInfo | null>;
  /** Ask the paired Hypergate to run a sign-in (`npm`, `github`): it opens its window with the prompt. */
  requestHypergateLogin(service: string, reason?: string): Promise<import('./mcp.js').HypergateLoginResult>;
  /** Register this device's push token with the relay (mobile/relay only; no-op elsewhere). */
  registerPushToken(token: string, platform: 'ios' | 'android'): Promise<void>;
  /**
   * Check for a newer version (desktop: GitHub feed; web: server version).
   * `quiet`: a check nobody asked for, which never reports looking or failing.
   */
  checkForUpdates(options?: { quiet?: boolean }): Promise<UpdateInfo>;
  /** Download the available update (desktop only; web resolves immediately). */
  downloadUpdate(): Promise<UpdateInfo>;
  /** Install + relaunch (desktop) or reload the page (web). */
  quitAndInstall(): Promise<void>;
  /**
   * Run the host's refresh checks now, ignoring the toggles: provider model
   * lists and the skills catalog. Resolves when the checks have run; changes
   * arrive as `modelsUpdated`/`skillsUpdated`.
   */
  runUpdateChecks(): Promise<void>;

  onAgentEvent(cb: (e: AgentEvent) => void): () => void;
  /**
   * Take the agent event stream of these chats only (null: every chat's, the
   * default). Every chat's summary events still arrive: a turn's first event,
   * a wait on a person and the event after it, `session_meta`, `compaction`,
   * `done` and `error` (crates/nekkod/src/hub.rs). A chat added while its turn
   * runs is sent what it missed through `onAgentReplay`. Absent, or a no-op,
   * where the engine has no daemon.
   */
  subscribeAgentEvents?(sessionIds: string[] | null): void;
  /** A running turn's events so far, for a chat just added to `subscribeAgentEvents`. */
  onAgentReplay?(cb: (r: AgentReplay) => void): () => void;
  /** The engine dropped events this window had not read yet (`ENGINE_LAGGED`). */
  onEngineDisconnected?(cb: () => void): () => void;
  onEngineLagged?(cb: () => void): () => void;
  /** Desktop only: the engine exited on its own and is back (main/engine-process.ts `onRecovered`). */
  onEngineRecovered?(cb: (crash: EngineCrash) => void): () => void;
  onOAuthStatus(cb: (s: OAuthStatus) => void): () => void;
  onConnectorAccountStatus(cb: (s: AccountSignInStatus) => void): () => void;
  onIndexProgress(cb: (s: IndexStatus) => void): () => void;
  onUpdateEvent(cb: (u: UpdateInfo) => void): () => void;
  onTerminalEvent(cb: (e: import('./terminal.js').TerminalEvent) => void): () => void;
  /** A terminal's remote viewers changed (a phone attached or left). */
  onTerminalViewers?(cb: (e: import('./terminal.js').TerminalViewersEvent) => void): () => void;
  /**
   * One terminal's raw byte stream straight from the engine daemon, with
   * flow control: output arrives at most once per frame, and a flood waits
   * for `ack` instead of piling up. Resolves null where there is no daemon
   * (the Local Web UI, or the desktop app running without one); callers then
   * use `onTerminalEvent` and `writeTerminal`.
   */
  openTerminalStream?(
    id: string,
    handlers: import('./terminal.js').TerminalStreamHandlers,
  ): Promise<import('./terminal.js').TerminalStream | null>;
  /** Fires when a session's tracked file changes shift (after an agent edit/accept). */
  onChangesUpdated(cb: (e: { sessionId: string }) => void): () => void;
  /** The daemon changed a folder's git state (see `IpcEvents.gitChanged`): re-read what shows it. */
  onGitChanged(cb: (e: { path: string }) => void): () => void;
  /** Fires when the automation-task list changes (created/updated/fired/deleted). */
  onTasksUpdated(cb: (tasks: AutomationTask[]) => void): () => void;
  onBackgroundUpdated(cb: (state: import('./background.js').BackgroundState) => void): () => void;
  /** Booted simulators changed, or a chat started on one. */
  onSimulatorsUpdated?(cb: (e: import('./simulators.js').SimulatorsUpdated) => void): () => void;
  /** Fires when any training/goal run changes (experiments, hints, status). */
  onTrainingUpdated(cb: (runs: TrainingRun[]) => void): () => void;
  /** Fires when a workflow is edited or any run advances a step. */
  onWorkflowsUpdated(cb: (snapshot: WorkflowsSnapshot) => void): () => void;
  /** The to-dos or notes changed, wherever the change came from. */
  onTodosUpdated?(cb: (book: import('./todos.js').TodoBook) => void): () => void;
  onImageChanged(cb: (view: ImageView) => void): () => void;
  onLinuxImageChanged(cb: (view: LinuxImageView) => void): () => void;
  onRunnersChanged(cb: (views: RunnerView[]) => void): () => void;
  onGithubSetupChanged(cb: (view: GithubSetupView) => void): () => void;
  /** Fires when subscription limits are captured or polled for any token key. */
  onLimitsUpdated(cb: (e: { tokenKey: string; limits: SubscriptionLimits }) => void): () => void;
  /** Fires as engine and model downloads progress, finish, or fail. */
  onDownloadsUpdated(cb: (jobs: import('./engine.js').DownloadJob[]) => void): () => void;
  /** Fires when a background refresh found a changed provider model list. */
  onModelsUpdated(cb: (e: { providerId: string }) => void): () => void;
  /**
   * Fires when another app asks Nekko Agent to do something through an `nekko-agent://`
   * URL: today, Hypergate's "Connect Nekko Agent" button. Desktop only, since the
   * web transport has no OS to hand it one.
   */
  onDeepLink(cb: (url: string) => void): () => void;
  /** Fires when the screen locks or the computer sleeps, so dictation stops. Desktop only. */
  onVoiceLockStop(cb: () => void): () => void;
}
