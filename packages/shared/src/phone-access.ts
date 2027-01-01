/**
 * What a paired phone may do on this computer, enforced by the computer.
 *
 * This is the single source of truth for the computer's relay agent: the
 * engine daemon's gate (crates/nekko-remote/src/phone.rs) reads these lists
 * from `crates/nekko-remote/src/phone-access.json`, which
 * phone-access.golden.test.ts writes from this file and fails on when stale
 * (UPDATE_GOLDEN=1 rewrites it). `tests/golden/phone.json` there records the
 * decisions the gate must make.
 *
 * The policy is an allowlist: a channel that is not listed is refused. A
 * phone's own app lock is not a boundary; this is.
 */

import { SHAPE_APPS } from './workflows.js';
import { clientMessageIdOf } from './chat.js';
import { PHONE_IMAGE_POLICY, phoneImageModels, phoneImageParamsProblem, phoneImageRequestProblem } from './phone-access-image.js';
import {
  PHONE_VOICE_POLICY,
  phoneVoiceFetchProblem,
  phoneVoiceFetchView,
  phoneVoiceMessage,
  phoneVoiceOptionsView,
  phoneVoiceParamsProblem,
  phoneVoiceRedoProblem,
  phoneVoiceRequestProblem,
  PHONE_VOICE_REDO_CHANNELS,
} from './phone-access-voice.js';
import type { ImageCompanionRole } from './engine.js';
import { interpretOk, voiceListOk } from './voice.js';
import { SERVICE_CHANNELS, SERVICE_READ_CHANNELS, SERVICE_CHANGE_CHANNELS } from './service-management.js';
import { COMPUTER_ICONS } from './computers.js';
import { PHONE_AUTOMATION_CHANNELS, PHONE_AUTOMATION_READ_CHANNELS, phoneAutomationAnswersOk, phoneAutomationsPolicy } from './phone-automations.js';
import { skillTurnText } from './skills.js';
import { isTone, readTone, TONES, withTone } from './tone.js';
import { stepUpPolicy, STEP_UP_CHALLENGE } from './step-up.js';
import { phoneChangesView, PHONE_CHANGES_VIEW } from './phone-changes.js';
import {
  PHONE_TERMINAL,
  PHONE_TERMINAL_CHANGE_CHANNELS,
  PHONE_TERMINAL_CHANNELS,
  PHONE_TERMINAL_LEAVE_CHANNEL,
  PHONE_TERMINAL_OPEN_CHANNEL,
  PHONE_TERMINAL_READ_CHANNELS,
  PHONE_TERMINAL_TOKEN_CHANNELS,
  phoneTerminalCallArgs,
  phoneTerminalProblem,
  phoneTerminalResult,
} from './phone-terminal.js';
import {
  PHONE_FILE_ENTRY_VIEW,
  PHONE_FILE_VIEW,
  PHONE_FILE_WRITE_VIEW,
  PHONE_FILES_CHANGE_CHANNELS,
  PHONE_FILES_CHANNELS,
  PHONE_FILES_READ_CHANNELS,
  PHONE_FILES_VIEW,
  PHONE_LOG_VIEW,
  PhoneFilesRefusal,
  phoneFilesView,
  screenPhoneFiles,
} from './phone-files.js';
import {
  PHONE_BRANCH_VIEW,
  PHONE_CHECK_VIEW,
  PHONE_COMMIT_VIEW,
  PHONE_GIT_CHANGE_CHANNELS,
  PHONE_GIT_CHANNELS,
  PHONE_GIT_OPTION_KEYS,
  PHONE_GIT_READ_CHANNELS,
  PHONE_GIT_VIEW,
  PHONE_PR_ACTIONS,
  PhoneGitRefusal,
  phoneGitView,
  screenPhoneGit,
} from './phone-git.js';
import {
  PHONE_LIMIT_WINDOW_VIEW,
  PHONE_LIMITS_VIEW,
  PHONE_MACHINE_RESIDENT_VIEW,
  PHONE_MACHINE_VIEW,
  PHONE_MONITOR_SOURCES,
  PHONE_MONITOR_VIEW,
  PHONE_PR_VIEW,
  PHONE_PROMPT_VIEW,
  PHONE_MCP_SERVER_VIEW,
  PHONE_CONNECTOR_VIEW,
  PHONE_QUEUE_EDIT_KEYS,
  PHONE_TASK_VIEW,
  PHONE_VIEWS,
  PHONE_WATCH_VIEW,
  PHONE_WORKFLOW_RUN_VIEW,
  PHONE_WORKFLOW_VIEW,
  PHONE_CONTEXT_SOURCES,
  PHONE_ENGINE_MEMORY_VIEW,
  PHONE_ENGINE_VIEW,
  PHONE_GPU_DEVICE_VIEW,
  PHONE_GPU_VIEW,
  PHONE_LOADING_VIEW,
  PHONE_RESIDENT_VIEW,
  PHONE_SYSTEM_VIEW,
  PHONE_TEMPS_VIEW,
  phoneContextView,
  phoneEngineView,
  phoneGpuView,
  phoneSystemView,
  phoneSuggestionsView,
  phoneLimitsKey,
  phoneLimitsView,
  phoneMachineView,
  phoneMonitorView,
  phonePromptsView,
  phoneMcpServersView,
  phoneConnectorsView,
  phonePrsView,
  phoneQueueView,
  phoneWatchesView,
  phoneTasksView,
  phoneUsageView,
  phoneWorkflowsView,
} from './phone-views.js';
import {
  PHONE_ARTIFACT_CHANNELS,
  PHONE_ARTIFACT_READ_CHANNELS,
  PHONE_ARTIFACT_VIEW,
  PHONE_ARTIFACTS_VIEW,
  PHONE_PREVIEW_HEADERS,
  PHONE_PREVIEW_METHODS,
  PHONE_PREVIEW_VIEW,
  PhoneArtifactsRefusal,
  phoneArtifactsView,
  screenPhoneArtifacts,
} from './phone-artifacts.js';
import {
  PHONE_MEDIA_CONFIGURATIONS, phoneMediaApplyProblem, phoneMediaConfigurationsView, phoneMediaDeleteProblem, phoneMediaSaveProblem,
  phoneMediaSetDefaultProblem,
} from './phone-access-media.js';
import { PHONE_SAVED_MODES, phoneSavedModesView, screenPhoneSavedModes } from './phone-saved-modes.js';
import { CHAT_ASSET_EXT, CHAT_LINK_EXT, LOOPBACK_HOSTS } from './chat-links.js';

/**
 * Channels a paired phone may call. Built from what the phone clients send
 * (apps/android/protocol Wire.kt `Channels`,
 * apps/ios/Protocol Wire.swift `Channels`), plus the ones the next phone
 * releases need: settings (filtered), archiving or deleting a chat the way
 * the desktop does (`session:setOptions` with `archivedAt`, `session:delete`)
 * and voice input. `changes:list` is read only, through `phoneChangesView`, and
 * only when the computer's `phoneChanges` setting is on. Beyond the chat
 * (2026-10-19) the phone is a remote for the agent: it edits its own queue,
 * forks a chat, reads a chat's pull requests, the computer's automations and
 * its usage and limits through narrow views (phone-views.ts), and starts an
 * automation the owner already set up (`task:runNow`, `workflow:run`).
 * IO-33 FA-2 (2026-10-20) adds git on a chat's own folder (phone-git.ts):
 * status, diffs, history, branches, compare and PR checks to read; stage,
 * commit, a model-written message, push, switch, abort a merge, open a PR and
 * act on one as Change actions. IO-33 FA-1 and FA-5 add a chat's or saved
 * folder's files (list, search, read; save as a Change action) and the
 * computer's logs, read only (phone-files.ts). FA-3 / FA-6 add the chat's
 * terminals and SSH (`PHONE_TERMINAL_CHANNELS`, phone-terminal.ts).
 * The Expert monitor (2026-10-24) reads the computer's hardware, the Model
 * Server's loaded models and a chat's context totals, and unloads a model
 * (`PHONE_MONITOR_READ_CHANNELS`, `model:unload`).
 * Issue #1095 adds what the agent linked in a chat, read only: its files
 * (`artifact:read`) and its local preview servers (`preview:fetch`),
 * phone-artifacts.ts and chat-links.ts. Issue #5366 adds Next up's own to-dos
 * and notes (`notebook:get`, `notebook:update`): the free way to have them on a phone.
 */
export const PHONE_CHANNELS = [
  ...SERVICE_CHANNELS,
  'activity:state',
  'app:info',
  'app:quit',
  'artifact:read',
  'attachment:upload',
  'audit:read',
  // #5832: one automation to draw, and changing them after the owner's yes for this phone (phone-automations.ts).
  ...PHONE_AUTOMATION_READ_CHANNELS,
  ...PHONE_AUTOMATION_CHANNELS,
  'changes:list',
  'chat:abort',
  'chat:answer',
  'chat:editQueued',
  'chat:interruptQueued',
  'chat:pending',
  'chat:generateImage',
  'chat:queue',
  'chat:send',
  'chat:steer',
  'chat:suggest',
  'chat:voiceTurn',
  ...PHONE_VOICE_REDO_CHANNELS,
  'context:preview',
  'device:signOut',
  'engine:models',
  'engine:status',
  'files:list',
  'files:read',
  'files:search',
  'files:write',
  'fleet:allocation',
  'fleet:openSetup',
  'fleet:runners',
  'fleet:setAllocation',
  'git:branches',
  'git:commit',
  'git:commitMessage',
  'git:compare',
  'git:diff',
  'git:log',
  'git:mergeAbort',
  'git:push',
  'git:show',
  'git:stage',
  'git:switch',
  'git:unstage',
  'gpu:stats',
  'limits:get',
  'logs:list',
  'logs:read',
  'machine:summary',
  'notebook:get',
  'notebook:update',
  'engine:modelSetup',
  'engine:saveModelPreset',
  'engine:settings',
  'engine:unloadAll',
  'model:load',
  'model:recover',
  'model:unload',
  'models:list',
  'monitor:summary',
  'pr:action',
  'pr:checks',
  'pr:create',
  'pr:diff',
  'pr:sessionList',
  'privacy:preview',
  'preview:fetch',
  'providers:list',
  'providers:saveSealed',
  'providers:sealKey',
  'providers:setEnabled',
  'remote:stop',
  'repos:clone',
  'repos:list',
  'mediaConfigurations:apply',
  'mediaConfigurations:delete',
  'mediaConfigurations:save',
  'mediaConfigurations:setDefault',
  'savedModes:apply',
  'savedModes:edit',
  'security:challenge',
  'session:cancelWatch',
  'session:create',
  'session:delete',
  'session:fork',
  'session:get',
  'session:page',
  'session:photo',
  'session:setOptions',
  'session:setSupportingWorkspaces',
  'session:truncate',
  'session:watches',
  'sessions:finderText',
  'sessions:summaries',
  'settings:get',
  'settings:update',
  'skills:runnable',
  'ssh:hosts',
  'ssh:open',
  'system:stats',
  'task:runNow',
  'tasks:list',
  'terminal:close',
  'terminal:create',
  'terminal:resize',
  'terminal:signal',
  'terminal:tail',
  'terminal:write',
  'terminals:list',
  'tool:approve',
  'tools:list',
  'usage:summary',
  'voice:phoneOptions',
  'voice:resultFetch',
  'voice:status',
  'voice:transcribe',
  'voice:words',
  'workflow:run',
  'workflows:list',
  'workspace:addByPath',
  'workspace:gitStatus',
  'workspace:list',
  'workspace:remove',
] as const;

/** A family of channels a phone may not call: exact names, and whole prefixes. */
export interface PhoneDeniedGroup {
  channels: readonly string[];
  prefixes: readonly string[];
}

/**
 * Never from a phone, whatever IO-33 opens up: the end state of
 * `PHONE_ALWAYS_DENIED` (SPEC "Full phone access"). Provider keys and other
 * credentials, remote access itself (settings, pairing more devices,
 * revoking, rotating), wiping data or resetting settings, and the desktop's
 * own OAuth sign-in, native dialogs, updater and OS shell, and closing
 * another app on the computer to free memory.
 */
export const PHONE_DENIED_FOREVER: PhoneDeniedGroup = {
  channels: [
    'connector:connect',
    'connector:disconnect',
    // Reads the GitHub CLI's sign-in on the computer and stores it as a connector.
    'connector:importCli',
    // Signing in to a service, picking inside it, changing or removing an account: only the person at the computer.
    'connectorAccount:begin',
    'connectorAccount:cancel',
    'connectorAccount:choices',
    'connectorAccount:remove',
    'connectorAccount:update',
    'data:wipe',
    // Closes another app on the computer: only the person at it decides that.
    'memory:closeApp',
    'providers:importCliAuth',
    'providers:remove',
    'providers:save',
    'settings:reset',
    // Removes checkouts, caches or Docker data on the computer to free its disk: only the person at it decides that.
    'storage:cleanDevTool',
    'storage:compactDocker',
    'storage:dockerPrune',
    'storage:removeAgentItem',
    'storage:removeRunnerImage',
    'storage:removeWorktrees',
    'storage:worktreeOutputs',
  ],
  // `cloud:` / `sync:`: the computer's Nekko Cloud token and sync keys. A phone signs in to Nekko Cloud itself.
  prefixes: ['cloud:', 'dialog:', 'oauth:', 'remote:', 'shell:', 'sync:', 'update:'],
};

/**
 * Refused today, but not forever. IO-33 (decided 2026-10-19) gives phones
 * files, git and terminals: each feature PR deletes its group here in the same
 * change that adds the channels to `PHONE_CHANNELS`, classes them in
 * `PHONE_READ_CHANNELS` / `PHONE_CHANGE_CHANNELS` and adds their projections.
 * `undecided` stays until someone decides otherwise.
 */
export const PHONE_DENIED_FOR_NOW: Record<'files' | 'git' | 'terminal' | 'undecided', PhoneDeniedGroup> = {
  /**
   * FA-1 opened a folder's files by chat or saved-folder id (`files:*`,
   * phone-files.ts). The desktop's absolute-path calls, importing a file by
   * path and accepting the agent's changes stay refused.
   */
  files: {
    channels: ['attachment:import', 'changes:accept', 'changes:acceptAll', 'dir:list', 'file:read', 'file:write'],
    prefixes: [],
  },
  /**
   * FA-2 opened git (phone-git.ts); the stack calls stay refused: they
   * restack and force-push several branches at once, which wants the desktop.
   */
  git: {
    channels: ['pr:continueStack', 'pr:linkStack'],
    prefixes: [],
  },
  /**
   * FA-3. Terminals: the prefixes stay denied, and only `PHONE_TERMINAL_CHANNELS`
   * are let through (`PHONE_ALWAYS_DENIED.except`). `terminal:run`,
   * `terminal:update`, `terminal:shells`, `terminal:snapshot` (uncapped),
   * `terminals:list:native` and the remote layer's own `terminal:attach` /
   * `terminal:detach` stay refused.
   */
  terminal: { channels: [], prefixes: ['terminal:', 'terminals:'] },
  undecided: {
    channels: [
      // Connector accounts without tokens (decision 0183): opens with the phone screens that show them (#4983).
      'connectorAccounts:list',
      'connectorAccounts:providers',
      // Makes this computer fetch an arbitrary URL; a phone shows remote images itself.
      'image:fetch',
      'voice:cancel',
      'voice:install',
      'voice:permission',
      'voice:uninstall',
      // The rest of an automation's calls are `PHONE_AUTOMATION_CHANNELS`: a phone copies one by making it, and never fakes an event.
      'workflow:duplicate',
      'workflow:event',
    ],
    /** MCP servers. */
    prefixes: ['mcp:'],
  },
};

const DENIED_GROUPS = [PHONE_DENIED_FOREVER, ...Object.values(PHONE_DENIED_FOR_NOW)];

/**
 * Refused from a phone even if someone adds them to `PHONE_CHANNELS` (a test
 * holds the two apart): `PHONE_DENIED_FOREVER` plus every group of
 * `PHONE_DENIED_FOR_NOW`, flattened for the gate.
 */
export const PHONE_ALWAYS_DENIED = {
  channels: DENIED_GROUPS.flatMap((g) => g.channels).sort(),
  prefixes: DENIED_GROUPS.flatMap((g) => g.prefixes).sort(),
  /** Not forced off by a prefix (each still has to be in `PHONE_CHANNELS` to be callable). */
  except: ['remote:status', 'remote:stop', ...PHONE_TERMINAL_CHANNELS],
};

/**
 * What a paired computer may do beyond a phone (connected computers, decision
 * 0040). It adds to the phone classes and never removes from them. The class
 * comes from the pairing grant (`remote:pairComputer`) and stays on the device
 * record, so nothing in a HELLO can set it. Credentials and the machine's own
 * administration stay refused: these lists are all a computer gains.
 */
export const COMPUTER_ACCESS = {
  icons: COMPUTER_ICONS,
  /**
   * Phone channels a computer does not get. A phone's change proof means Face
   * ID; a computer signs with no presence check, so what a phone reaches behind
   * that prompt, a shell above all, is not the computer's by inheritance.
   * The yes for automations (#5832) is given to a phone, never to a computer.
   * Adding a folder and cloning a repository are allowed (decision 0204): a chat there needs code to work on.
   */
  refused: [...PHONE_AUTOMATION_CHANNELS, ...PHONE_AUTOMATION_READ_CHANNELS, 'providers:saveSealed', 'providers:setEnabled', 'ssh:open', 'terminal:close', 'terminal:create', 'terminal:open', 'terminal:signal', 'plugins:setEnabled'],
  // `model:next` and `model:cancel` carry a reply `model:open` already started: not logged per piece.
  // `gitPanel:worktreesByRepo`: read-only repo+worktree summary for cross-computer hygiene (#4259).
  read: ['agent:replay', 'chat:running', 'gitPanel:worktreesByRepo', 'model:cancel', 'model:next', 'session:getComposerDraft', 'session:images', 'session:toolOutput'],
  agent: ['attachment:import', 'changes:accept', 'changes:acceptAll', 'chat:cancelCompaction', 'chat:compact', 'chat:dequeue', 'model:open', 'session:setAttachments', 'session:setComposerDraft', 'session:setWorkspace', 'session:truncate'],
  /**
   * For a computer proven to be on this computer's own Nekko Cloud account
   * (`PhoneDevice.owner`), never one that is only paired: its models, managed
   * as from the window here. Changes take ids only and are in the activity list.
   */
  ownerRead: ['engine:catalog', 'engine:catalogDetail', 'engine:downloads', 'engine:models'],
  ownerChange: ['engine:cancelDownload', 'engine:deleteModel', 'engine:dismissDownload', 'engine:downloadModel'],
  /** What `settings:update` may set from such a computer, beyond `PHONE_SETTINGS_KEYS`. */
  ownerSettings: ['defaultModelId', 'defaultProviderId', 'favoriteModels'],
  sendKeys: ['clientMessageId', 'images', 'maxHistoryTurns', 'modelId', 'noTools', 'providerId', 'regenerate', 'resume', 'route', 'sessionId', 'skill', 'text', 'videos'],
} as const;

/**
 * IO-33 access classes. A paired phone's *Read* and *Change* switches
 * (Settings → Remote access → What phones can do, `RemoteDevice.access`)
 * decide whether it may call the channels listed here: a read-class call is
 * refused with `read-off` while Read is off, a change-class or agent-class
 * call with `change-off` while Change is off. A change-class call also needs
 * a fresh signed proof from the phone (`PHONE_CHANGE_PROOF`); change-class and
 * agent-class calls are written to the device's activity list, allowed or
 * not. A channel here must also be in `PHONE_CHANNELS`.
 *
 * Every channel in `PHONE_CHANNELS` is in exactly one class (2026-10-22): a
 * channel in none is refused (`channel-denied`), so a channel added to the
 * allowlist without a class fails closed instead of reaching the computer
 * with no switch checked.
 */
/** Reading the chats and the computer's state the chat screens show (2026-10-22). */
export const PHONE_CHAT_READ_CHANNELS: readonly string[] = [
  // A chat's audit trail: value-free (who allowed what, never what was read or sent), 2026-11-07.
  'audit:read',
  'changes:list',
  'chat:pending',
  // The model's likely next message and follow-up choices, for the composer's placeholder (#4027).
  'chat:suggest',
  'engine:models',
  // Each organization's computers that run CI runners, and their runners' state (decision 0064).
  'fleet:runners',
  'limits:get',
  'machine:summary',
  'models:list',
  'monitor:summary',
  'pr:sessionList',
  'privacy:preview',
  'providers:list',
  'providers:sealKey',
  // The connected GitHub or GitLab account's repositories, for a chat's environment (decision 0136).
  'repos:list',
  'session:get',
  'session:page',
  'session:photo',
  'session:watches',
  'sessions:finderText',
  'sessions:summaries',
  'settings:get',
  'skills:runnable',
  'tasks:list',
  'tools:list',
  'usage:summary',
  'voice:phoneOptions',
  'voice:resultFetch',
  'voice:status',
  'voice:words',
  'workflows:list',
  'workspace:list',
];
/**
 * The Expert monitor's reads (2026-10-24): the computer's hardware, the Model
 * Server's state and a chat's context totals, each a narrow projection.
 */
export const PHONE_MONITOR_READ_CHANNELS: readonly string[] = ['context:preview', 'engine:status', 'gpu:stats', 'system:stats'];
/**
 * Whether someone is using a computer (2026-11-05), so New chat can start a
 * local-model chat on a free one: only yes/no answers, never how long it has
 * been idle, its battery or its temperatures.
 */
export const PHONE_ACTIVITY_READ_CHANNELS: readonly string[] = ['activity:state'];
/**
 * Fleet's Allocation (#6197): `fleet:allocation` is each computer's part and where the next task of each size
 * goes, or null while Fleet is off. `fleet:setAllocation` changes one part or who goes first: settings a tap puts
 * back, so agent class, as the model server's are.
 */
export const PHONE_FLEET_READ_CHANNELS: readonly string[] = ['fleet:allocation'];
export const PHONE_FLEET_ALLOCATION = {
  computerView: ['form', 'hours', 'id', 'live', 'loaded', 'model', 'name', 'tier', 'when'],
  hoursView: ['days', 'from', 'to'],
  sizeView: ['can', 'first', 'size', 'state'],
  changeKeys: ['hosts', 'preference', 'profile'],
  partKeys: ['hours', 'model', 'tier', 'when'],
} as const;
export const PHONE_ACTIVITY_VIEW = ['chatActive', 'form', 'headless', 'strain', 'userActive'] as const;
/**
 * `privacy:preview(chatId, draft)` from a phone (decision 0141): Privacy Shield's
 * marks in the draft. The phone sends its draft, up to `draftChars`, and reads
 * back only whether the shield is on, where the model is, and the draft's own
 * findings, each a value, its placeholder and its kind. The chat's other
 * findings, allowed values and terms stay on the computer.
 */
export const PHONE_PRIVACY_PREVIEW = { draftChars: 20_000, findingView: ['kind', 'token', 'value'] } as const;
/** Next up's own to-dos and notes (#5366). Changing them is agent class: logged, no proof per tick. */
export const PHONE_NOTEBOOK_READ_CHANNELS: readonly string[] = ['notebook:get'];
export const PHONE_READ_CHANNELS: readonly string[] = [
  ...SERVICE_READ_CHANNELS,
  ...PHONE_NOTEBOOK_READ_CHANNELS,
  ...PHONE_CHAT_READ_CHANNELS,
  ...PHONE_AUTOMATION_READ_CHANNELS,
  ...PHONE_MONITOR_READ_CHANNELS,
  ...PHONE_ACTIVITY_READ_CHANNELS,
  ...PHONE_FLEET_READ_CHANNELS,
  ...PHONE_GIT_READ_CHANNELS,
  ...PHONE_FILES_READ_CHANNELS,
  ...PHONE_TERMINAL_READ_CHANNELS,
  // #1095: what the agent linked in a chat, scoped to those links (phone-artifacts.ts).
  ...PHONE_ARTIFACT_READ_CHANNELS,
  // SK-2: a step-up challenge; the daemon's gate answers it itself (step-up.ts).
  STEP_UP_CHALLENGE.channel,
];
/**
 * Change level without a proof per call (2026-10-22): everything that makes
 * the agent act or changes the computer's settings or chats. Sending,
 * queueing and editing prompts, stopping a run, approving a tool, answering a
 * question, making, forking and deleting chats and changing their options,
 * the phone-settable settings, running an automation, transcribing a voice
 * prompt and unloading a local model (it frees memory and reloads on the next
 * reply, so it is undone by using the model; 2026-10-24). The Change switch applies; each call is written to the activity
 * list. Raising a chat's mode is the exception that needs a proof
 * (`PHONE_MODE_PROOF`).
 */
/**
 * SK-3 safety exits: sign this phone out, stop remote access on the computer,
 * quit the agent (`app:quit` only when the computer reports `quitFromPhone`).
 * Agent class (logged), but exempt by name from the Change switch, from the
 * Read switch and from every proof and step-up: a safety exit must never be
 * harder than the attack (decision 0018). The daemon's gate answers them.
 * A test pins this list: growing it is a security decision, not a refactor.
 */
export const PHONE_SAFETY_EXIT_CHANNELS: readonly string[] = ['app:quit', 'device:signOut', 'remote:stop'];

export const PHONE_AGENT_CHANNELS: readonly string[] = [
  ...PHONE_SAFETY_EXIT_CHANNELS,
  'attachment:upload',
  'chat:abort',
  'chat:answer',
  'chat:editQueued',
  'chat:interruptQueued',
  'chat:queue',
  'chat:send',
  'chat:steer',
  'engine:saveModelPreset',
  'engine:settings',
  'engine:unloadAll',
  'model:load',
  'model:unload',
  'mediaConfigurations:apply',
  'notebook:update',
  'savedModes:apply',
  'savedModes:edit',
  'session:cancelWatch',
  'session:create',
  'session:delete',
  'session:fork',
  'session:setOptions',
  // Edit message cuts the chat back to the message it replaces: less than `session:delete`, which is here too.
  'session:truncate',
  'settings:update',
  'task:runNow',
  'tool:approve',
  'voice:transcribe',
  'workflow:run',
  // Shows Fleet setup on the computer (#5794). It carries nothing and changes nothing; the person sets it up there.
  'fleet:openSetup',
  'fleet:setAllocation',
];
/** Any paired phone, whatever its switches: which Nekko Agent version it talks to. */
export const PHONE_OPEN_CHANNELS: readonly string[] = ['app:info'];
/**
 * Provider setup from a phone (decision 0016, 2026-10-24): a sealed key the
 * computer opens, and one provider's switch. A signed proof each. The plaintext
 * `providers:save`, `providers:remove` and `providers:importCliAuth` stay in
 * `PHONE_DENIED_FOREVER`.
 */
export const PHONE_PROVIDER_CHANGE_CHANNELS: readonly string[] = ['providers:saveSealed', 'providers:setEnabled'];
export const PHONE_CHANGE_CHANNELS: readonly string[] = [
  'model:recover',
  'engine:modelSetup',
  'chat:generateImage',
  // A voice turn on the computer (Narrate, Voice over, Edit, Convert, Transcribe): phone-access-voice.ts.
  'chat:voiceTurn',
  // Read a part or line of a voice reply again, or pick an earlier take (no speed, no path): phone-access-voice.ts.
  ...PHONE_VOICE_REDO_CHANNELS,
  // Save, star and delete a saved Voice, Photo or Video configuration: only that list, never other settings.
  ...PHONE_MEDIA_CONFIGURATIONS.changeChannels,
  ...SERVICE_CHANGE_CHANNELS,
  // Saved-folder access changes need a signed proof, including revocation.
  'session:setSupportingWorkspaces',
  'workspace:addByPath',
  'workspace:remove',
  // Clone (or reuse) a repository on the computer and save it as a folder (decision 0136).
  'repos:clone',
  ...PHONE_PROVIDER_CHANGE_CHANNELS,
  ...PHONE_GIT_CHANGE_CHANNELS,
  ...PHONE_FILES_CHANGE_CHANNELS,
  ...PHONE_TERMINAL_CHANGE_CHANNELS,
];
/**
 * Change-level channels that carry a terminal session token instead of a
 * proof per call (`terminal:write`, `terminal:resize`; see phone-terminal.ts).
 * The Change switch applies to them as to `PHONE_CHANGE_CHANNELS`.
 */
export const PHONE_TOKEN_CHANNELS: readonly string[] = [...PHONE_TERMINAL_TOKEN_CHANNELS];

/**
 * `change`: Change level with a proof per call. `agent`: Change level, no
 * proof (except a mode raise). `token`: Change level, with a terminal session
 * token. `automation`: as `change`, and then the owner's yes for this phone
 * (phone-automations.ts). `open`: no switch. `null`: unclassified, so refused.
 */
export type PhoneChannelClass = 'read' | 'change' | 'automation' | 'agent' | 'token' | 'open' | null;

export function phoneChannelClass(channel: string): PhoneChannelClass {
  if (PHONE_CHANGE_CHANNELS.includes(channel)) return 'change';
  if (PHONE_AUTOMATION_CHANNELS.includes(channel)) return 'automation';
  if (PHONE_AGENT_CHANNELS.includes(channel)) return 'agent';
  if (PHONE_TOKEN_CHANNELS.includes(channel)) return 'token';
  if (PHONE_READ_CHANNELS.includes(channel)) return 'read';
  if (PHONE_OPEN_CHANNELS.includes(channel)) return 'open';
  return null;
}

/** `fleet:allocation` field by field: null while Fleet is off on the computer. */
export function phoneFleetAllocationView(result: unknown): unknown {
  if (!isObj(result)) return null;
  const rows = (v: unknown, keys: readonly string[]) => (Array.isArray(v) ? v.filter(isObj).map((r) => pick(r, keys) as Record<string, unknown>) : []);
  return {
    ...(pick(result, ['preference', 'profile']) as object),
    sizes: rows(result.sizes, PHONE_FLEET_ALLOCATION.sizeView),
    computers: rows(result.computers, PHONE_FLEET_ALLOCATION.computerView).map((c) => (own(c, 'hours') ? { ...c, hours: pick(c.hours, PHONE_FLEET_ALLOCATION.hoursView) } : c)),
  };
}

/**
 * Raising a chat's mode from a phone needs a signed Change proof, like saving
 * a file: `session:setOptions` setting `mode`, and `settings:update` setting
 * `defaultChatMode`, to a mode later in `rank` than the current one (a chat's
 * own mode, else the computer's `defaultChatMode`, else `fallback`, as the
 * engine reads it). Lowering or keeping the mode needs none; a proof on such
 * a call is ignored.
 */
export const PHONE_MODE_PROOF = {
  channels: ['session:setOptions', 'settings:update'],
  rank: ['ask', 'guardrails', 'yolo'],
  fallback: 'guardrails',
} as const;

/** `allowedMcpTools` from a phone: MCP tool names (`mcp__<server>__<tool>`) only. */
export function isMcpToolList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 200 && value.every((t) => typeof t === 'string' && t.startsWith('mcp__') && t.length <= 200);
}

/**
 * `knownRecipients` from a phone: the recipients a chat writes to without
 * asking (decision 0063), as plain strings, at most 200 of up to 200 characters.
 */
export function isRecipientList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 200 && value.every((r) => typeof r === 'string' && r.length > 0 && r.length <= 200);
}

/** Whether moving from `current` (a mode, or nothing) to `next` raises the mode. An unknown mode counts as the most permissive. */
export function phoneRaisesMode(next: unknown, current: unknown): boolean {
  const rank = (m: unknown) => {
    const i = (PHONE_MODE_PROOF.rank as readonly unknown[]).indexOf(m);
    return i < 0 ? PHONE_MODE_PROOF.rank.length : i;
  };
  const was = typeof current === 'string' ? current : PHONE_MODE_PROOF.fallback;
  return typeof next === 'string' && rank(next) > rank(was);
}

/** A paired phone's switches. Missing means on, so phones paired before IO-33 keep working. */
export interface PhoneDeviceAccess {
  read: boolean;
  change: boolean;
}

export function phoneDeviceAccess(device: { access?: { read?: boolean; change?: boolean } } | null | undefined): PhoneDeviceAccess {
  return { read: device?.access?.read !== false, change: device?.access?.change !== false };
}

/**
 * The signed proof a change-class call carries (`{ type:'req', id, channel,
 * args, proof: { ts, sig } }`). The phone signs, with its registered P-256
 * key, `version + "\n" + deviceId + "\n" + channel + "\n" + hex(sha256(canonical
 * JSON of args)) + "\n" + ts` (ECDSA P-256 SHA-256, raw r||s, base64). The
 * computer refuses a proof older than `maxAgeMs`, more than `maxAheadMs` in the
 * future, or seen before. Verified by the daemon (crates/nekko-remote/src/proof.rs);
 * the shared test vector is crates/nekko-remote/tests/golden/change-proof.json.
 */
export const PHONE_CHANGE_PROOF = { version: 'nekko-change-v1', maxAgeMs: 5 * 60 * 1000, maxAheadMs: 60 * 1000 } as const;

/**
 * The phone channel the computer's gate answers itself: register this phone's
 * public key for signing Change actions (`[publicKey]`, base64 of the X9.63
 * uncompressed P-256 point). Trust on first use; a different key is refused
 * until the phone is paired again.
 */
export const PHONE_KEY_CHANNEL = 'device:registerKey';

/** The newest entries kept in a device's activity list. */
export const PHONE_ACTIVITY_LIMIT = 200;

/** One change-class call from a phone, allowed or refused (`remote:activity`). */
export interface PhoneActivityEntry {
  at: number;
  channel: string;
  ok: boolean;
  /** Why it was refused (a `PhoneAccessCode`), or `failed` when the computer's call threw. */
  reason?: string;
}

/**
 * Whether a device's switches let it call `channel` (the class check the
 * daemon's gate makes after the allowlist), or a `PhoneAccessError`.
 */
export function checkPhoneAccess(channel: string, access: PhoneDeviceAccess): void {
  const cls = phoneChannelClass(channel);
  if (cls === null) throw new PhoneAccessError('channel-denied', channel);
  if (cls === 'read' && !access.read) throw new PhoneAccessError('read-off', channel);
  if (PHONE_SAFETY_EXIT_CHANNELS.includes(channel)) return;
  if ((cls === 'change' || cls === 'automation' || cls === 'agent' || cls === 'token') && !access.change) throw new PhoneAccessError('change-off', channel);
}

/**
 * The settings a phone may change with `settings:update`, as dotted paths
 * (`voice.language` is `AppSettings.voice.language`). Anything else in the
 * patch refuses the whole update: nothing is applied.
 */
export const PHONE_SETTINGS_KEYS = [
  // One of `TONES` by name; saved as its block in `systemInstructions`, which a phone never sends or reads.
  'agentTone',
  'chatPaneAction',
  'defaultChatMode',
  'defaultWorkspaceIds',
  'machineIcon',
  'skipDeleteConfirmation',
  'voice.enabled',
  'voice.language',
  'voice.words',
  'voice.ignoredWords',
  'voice.commands',
] as const;

/**
 * The settings a phone receives from `settings:get` and `settings:update`:
 * what the phone apps read (default model, starred models, the desktop's
 * look) and what they may change. No provider records, keys, tokens, hooks,
 * paths or instructions leave the computer this way.
 */
export const PHONE_SETTINGS_VIEW = [
  'accent',
  'accent2',
  // The tone's name, read out of the instructions (never the instructions).
  'agentTone',
  // Whether the computer's automations are paused (read only; set on the computer).
  'automationsPaused',
  'chatPaneAction',
  'defaultChatMode',
  'defaultSavedModeId',
  'defaultWorkspaceIds',
  'defaultModelId',
  'defaultProviderId',
  'machineIcon',
  'favoriteModels',
  // Read-only: a local model fetches the file it needs to see a photo by itself.
  'installForFiles',
  // Read-only: whether this computer shows Fleet, so the phone offers its setup.
  'experimental.fleet',
  // Read-only: Solo hides the composer's "In a subagent" (set on the computer only).
  'orchestration.strategy',
  // Read-only: show the computer's effort before the phone has a saved choice.
  'effort',
  // Whether this computer shows phones the agent's changes (set on the computer only).
  'phoneChanges',
  // The saved prompts, as names and text (`PHONE_PROMPT_VIEW`).
  'prompts',
  // The effective list of saved modes (the starters until the first write), as `PHONE_SAVED_MODES.view`.
  'savedModes',
  // Saved Voice, Photo and Video configurations and each mode's starred one (read only; `phoneMediaConfigurationsView`).
  'mediaConfigurations',
  'defaultMediaConfigurations',
  'skipDeleteConfirmation',
  'theme',
  'themePreset',
  'voice.enabled',
  'voice.language',
  'voice.words',
  'voice.ignoredWords',
  'voice.commands',
] as const;

/** The kinds a phone may add (`providers:saveSealed`): API-key clouds and the local servers a computer reaches itself. */
export const PHONE_PROVIDER_KINDS = ['anthropic', 'openai', 'openrouter', 'openai-compat', 'ollama', 'lmstudio', 'vllm'] as const;
/** Kinds that need a key and an https base URL. */
export const PHONE_PROVIDER_CLOUD_KINDS = ['anthropic', 'openai', 'openrouter'] as const;
/** The fields of a `providers:saveSealed` request; anything else is `option-denied`. */
export const PHONE_PROVIDER_SAVE_KEYS = ['id', 'kind', 'label', 'baseUrl', 'sealedKey'] as const;
export const PHONE_PROVIDER_LIMITS = { id: 64, label: 80, url: 512, blob: 8192 } as const;

function phoneProviderUrlOk(url: string, kind: string): boolean {
  if (url.length > PHONE_PROVIDER_LIMITS.url || /[\s\u0000-\u001f\u007f]/.test(url)) return false;
  let rest: string;
  if (url.startsWith('https://')) rest = url.slice(8);
  else if (url.startsWith('http://')) {
    if ((PHONE_PROVIDER_CLOUD_KINDS as readonly string[]).includes(kind)) return false;
    rest = url.slice(7);
  } else return false;
  const authority = rest.split('/')[0];
  return authority.length > 0 && !authority.includes('@');
}

/**
 * The shape of a sealed provider save, checked before the computer is asked
 * (the Rust gate runs the same checks, `phone_providers::screen_save`): a
 * lowercase id, a kind a phone may add, a label, an optional base URL
 * (https for a cloud kind), and the sealed key, required for a cloud kind.
 */
export function screenPhoneProviderSave(request: unknown): void {
  if (!isObj(request)) throw new PhoneAccessError('value-invalid', 'provider');
  for (const key of Object.keys(request)) {
    if (!(PHONE_PROVIDER_SAVE_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
  }
  const id = typeof request.id === 'string' ? request.id : '';
  if (!id || id.length > PHONE_PROVIDER_LIMITS.id || !/^[a-z0-9_-]+$/.test(id)) throw new PhoneAccessError('value-invalid', 'id');
  const kind = typeof request.kind === 'string' ? request.kind : '';
  if (!(PHONE_PROVIDER_KINDS as readonly string[]).includes(kind)) throw new PhoneAccessError('value-invalid', 'kind');
  const label = typeof request.label === 'string' ? request.label.trim() : '';
  if (!label || label.length > PHONE_PROVIDER_LIMITS.label || /[\u0000-\u001f\u007f]/.test(label)) throw new PhoneAccessError('value-invalid', 'label');
  if (request.baseUrl !== undefined && (typeof request.baseUrl !== 'string' || !phoneProviderUrlOk(request.baseUrl, kind))) throw new PhoneAccessError('value-invalid', 'baseUrl');
  const blob = request.sealedKey;
  if (blob === undefined) {
    if ((PHONE_PROVIDER_CLOUD_KINDS as readonly string[]).includes(kind)) throw new PhoneAccessError('value-invalid', 'sealedKey');
  } else if (typeof blob !== 'string' || !blob || blob.length > PHONE_PROVIDER_LIMITS.blob || !/^[A-Za-z0-9_=-]+$/.test(blob)) {
    throw new PhoneAccessError('value-invalid', 'sealedKey');
  }
}

/** `providers:saveSealed` and `providers:setEnabled` as a phone sees them: `ok`, a message, a save's models; never a key or the list. */
export function phoneProviderResultView(result: unknown): Obj {
  if (!isObj(result)) return { ok: false };
  const out: Obj = { ok: result.ok === true };
  if (typeof result.message === 'string') out.message = result.message.length > 600 ? result.message.slice(0, 600) : result.message;
  if (Array.isArray(result.models)) {
    out.models = result.models.filter(isObj).filter((m) => typeof m.id === 'string').map((m) => ({ id: m.id, name: typeof m.name === 'string' ? m.name : m.id }));
  }
  return out;
}

/**
 * The provider fields a phone receives from `providers:list` (never `apiKey`, `tokenKey` or `baseUrl`).
 * `account` is who a Claude subscription login is (`ProviderAccount`), so a phone tells one email's
 * personal plan and organization seat apart.
 */
/**
 * Per-chat fields of `sessions:summaries` a phone never reads. `agentPlan` and
 * the since-removed `recentTurns` were most of the list, so a long history passed the frame limit and
 * the phone lost its models with it (#3913). A phone reads a chat's plan from `session:get`.
 */
export const PHONE_SUMMARY_OMIT = ['agentPlan', 'latestReply'] as const;

/**
 * Profiles on a phone (spec/platform/profiles.md, slice 4; #3680, #3681). With
 * Experimental profiles on and more than one profile, `settings:get` adds
 * `profiles` (these fields of each) and `activeProfileId`; otherwise neither.
 * An uploaded picture icon longer than `iconChars` is left out. A phone's
 * `session:create` may name a profile as `[workspaceId, { profileId }]`.
 */
export const PHONE_PROFILES = {
  view: ['color', 'icon', 'id', 'name'],
  createKeys: ['profileId'],
  idChars: 64,
  iconChars: 131072,
} as const;

export const PHONE_PROVIDER_VIEW = ['account.email', 'account.name', 'account.plan', 'account.scope', 'account.signedIn', 'enabled', 'id', 'kind', 'label'] as const;

/**
 * Chat options a phone may set with `session:setOptions`: the model, the
 * title and organisation, archiving (`archivedAt`), the chat mode and the effort. Not the tools, the execution mode, Git
 * isolation or offline/incognito.
 */
export const PHONE_SESSION_OPTION_KEYS = [
  'allowedMcpTools',
  // The saved skills this chat always runs (Configurations > Skills). The store checks the list.
  'approachSkills',
  'archivedAt',
  'autoModel',
  'autoProviderSwitch',
  'autoQuality',
  // What the person did with the automations drafted in the chat (`phoneAutomationAnswersOk`); a phone only.
  'automationAnswers',
  'chatGroup',
  'chatType',
  'cloudOnly',
  // Whether Voice, Photo or Video's Configurations panel is unfolded (kept per chat, as on the computer).
  'configurationsOpen',
  'disabledConnectors',
  'disabledMcpServers',
  'disabledTools',
  'effort',
  'executionMode',
  'gitIsolation',
  'fusionPrimary',
  'guidance',
  'imageParams',
  'incognito',
  // Live translation between two languages; null turns it off.
  'interpret',
  'knownRecipients',
  'memory',
  'mode',
  'modelId',
  'offline',
  'orchestrate',
  // No subagents, Optimized or Swarm only (Configurations > Orchestration mode); replaces `orchestrate`.
  'orchestrationMode',
  'order',
  'pinned',
  'privacy',
  'providerId',
  // Whether the agent may search and read the person's other chats (Configurations > Read other chats).
  'readOtherChats',
  // Saved prompts added to this chat's system prompt (Configurations > Saved prompt). The store checks the list.
  'savedPromptIds',
  'tags',
  'thinking',
  'title',
  'toolApproach',
  'voiceParams',
  'workMode',
] as const;

/**
 * Options that change what an agent may touch or where its data goes (`allowedMcpTools`:
 * "Always allow this tool", decision 0054; `knownRecipients`: who the chat may
 * write to without asking, decision 0063). They take
 * the same signed proof as raising a mode, in either direction, since the gate
 * can't always rank two values.
 */
export const PHONE_GUARDED_OPTION_KEYS = ['allowedMcpTools', 'cloudOnly', 'disabledConnectors', 'disabledMcpServers', 'disabledTools', 'executionMode', 'gitIsolation', 'guidance', 'incognito', 'knownRecipients', 'memory', 'offline', 'privacy', 'readOtherChats'] as const;

/** The values a closed chat option may take (the store checks the rest). */
export const PHONE_OPTION_VALUES = {
  autoQuality: ['cheap', 'normal', 'quality'],
  chatType: ['image', 'multimodal', 'video', 'voice'],
  executionMode: ['sandbox', 'unified', 'worktree'],
  guidance: ['off', 'root', 'rules'],
  memory: ['all', 'off', 'project'],
  orchestrationMode: ['balanced', 'solo', 'swarm'],
  toolApproach: ['code', 'list'],
  // Retired: older phones still send it, so it stays accepted. The daemon reads it as the skills the mode
  // named and adds them to `approachSkills` (`default` changes nothing): see crates/nekko-js/src/work_modes.rs.
  workMode: ['best-output', 'better-review', 'default', 'design'],
} as const;

/**
 * How a Model Server loads and keeps models, from a connected device, while it
 * has *Connected devices choose model settings* on. `port`, `bind`, `apiKey`,
 * `corsOrigins` and the model folders stay on the machine: they open it to its
 * network or read its disk. So do the two settings below, which decide this.
 * Overload protection can be switched from a device; how much it keeps free
 * (`overloadReserveMB`) is read there, for the label, and set on the machine.
 */
export const PHONE_ENGINE_KEYS = ['autoStart', 'autoload', 'idleTtlSeconds', 'jitLoad', 'maxLoaded', 'overloadGuard'] as const;
export const PHONE_MODEL_SERVER_VIEW = [...PHONE_ENGINE_KEYS, 'clientModelSettings', 'shareWithComputers', 'overloadReserveMB'] as const;
/** Refused with `server-locked` while the Model Server sets its own. */
export const PHONE_MODEL_SETTING_CHANNELS = ['engine:modelSetup', 'engine:saveModelPreset', 'engine:settings', 'engine:unloadAll', 'model:load', 'model:recover'] as const;
/** A preset's keys that name files on the machine, which stay there. */
export const PHONE_PRESET_PATH_KEYS = ['clip_g', 'clip_l', 'llm', 'llm_vision', 't5xxl', 'taesd', 'vae'] as const satisfies readonly ImageCompanionRole[];
// A new companion role fails to compile here until a phone is refused its path too.
type UnlistedRole = Exclude<ImageCompanionRole, (typeof PHONE_PRESET_PATH_KEYS)[number]>;
const _everyRoleListed: [UnlistedRole] extends [never] ? true : UnlistedRole = true;
void _everyRoleListed;

/** Chat options that are on or off. */
export const PHONE_OPTION_SWITCHES = ['autoModel', 'autoProviderSwitch', 'cloudOnly', 'configurationsOpen', 'gitIsolation', 'incognito', 'offline', 'orchestrate', 'readOtherChats'] as const;

/** The effort levels a phone may set on a chat (`EffortLevel`, settings.ts). */
export const PHONE_EFFORT_LEVELS = ['low', 'medium', 'normal', 'high', 'xhigh', 'max'] as const;

/** `chat:send` fields a phone may set: no `attachedPaths` (files on this computer) or history limits. */
export const PHONE_CHAT_SEND_KEYS = [
  'clientMessageId',
  'images',
  'maxHistoryTurns',
  'modelId',
  'noTools',
  'providerId',
  'regenerate',
  'resume',
  'sessionId',
  'skill',
  'text',
  'videos',
] as const;

/**
 * What a phone receives of each runnable skill (`skills:runnable`): enough for
 * its `/` menu. Never the template, which holds the skill's instructions and,
 * for skills imported from other tools, folder paths on this computer.
 */
export const PHONE_SKILL_VIEW = ['category', 'description', 'name', 'source'] as const;

/** What a phone receives of each tool (`tools:list`): the name a chat's `disabledTools` holds, and what it does. */
export const PHONE_TOOL_VIEW = ['description', 'name'] as const;
/** What a phone receives of a fleet computer that runs CI runners (`fleet:runners`, decision 0064), and of each runner. */
export const PHONE_FLEET_COMPUTER_VIEW = ['deviceId', 'name', 'online', 'os', 'seenAt', 'you'] as const;

/**
 * Repositories from a phone (decision 0136). `repos:list` takes an optional
 * search; `repos:clone` takes a repository as `repos:list` returned it, and
 * optionally the chat it is for (a sandbox chat keeps it in its sandbox). The
 * daemon still checks the clone address against the connected provider, so
 * the connector's token never goes anywhere else.
 */
export const PHONE_REPO_POLICY = {
  providers: ['github', 'gitlab'],
  keys: ['cloneUrl', 'defaultBranch', 'description', 'fullName', 'id', 'private', 'provider', 'updatedAt', 'webUrl'],
  textKeys: ['defaultBranch', 'description', 'id', 'updatedAt', 'webUrl'],
  queryChars: 200,
  fullNameChars: 256,
  urlChars: 2048,
  textChars: 2048,
  sessionIdChars: 128,
} as const;
export const PHONE_FLEET_RUNNER_VIEW = ['busy', 'label', 'slots', 'state'] as const;

/**
 * `attachment:upload` (#2777, #2635): a clip from the phone, in order, as
 * `(chatId, uploadId, name, offset, total, chunk)` with `chunk` base64 of at
 * most `chunkBytes`. The computer stages the pieces and, at `total`, moves the
 * file into the chat's attachments and attaches it. `maxBytes` is the
 * computer's import cap (50 MB); the relay caps a frame at 10 MB.
 */
export const PHONE_UPLOAD = { chunkBytes: 3 * 1024 * 1024, maxBytes: 50_000_000, idChars: 64, nameChars: 255, sessionIdChars: 128 } as const;

/** Why an `attachment:upload` call is refused, or null. Shared shape with the Rust gate. */
export function phoneUploadProblem(args: unknown[]): string | null {
  if (args.length !== 6) return 'upload arguments';
  const [chat, id, name, offset, total, chunk] = args;
  if (typeof chat !== 'string' || !chat || chat.length > PHONE_UPLOAD.sessionIdChars) return 'chat id';
  if (typeof id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return 'upload id';
  if (typeof name !== 'string' || !name.trim() || name.length > PHONE_UPLOAD.nameChars || /[\\/\u0000-\u001f\u007f]/.test(name)) return 'file name';
  if (!Number.isSafeInteger(total) || (total as number) < 1 || (total as number) > PHONE_UPLOAD.maxBytes) return 'size';
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) >= (total as number)) return 'offset';
  if (typeof chunk !== 'string' || !chunk || chunk.length > Math.ceil(PHONE_UPLOAD.chunkBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) return 'chunk';
  return null;
}

/** `chat:queue` payload fields a phone may set (a plain string is text). */
export const PHONE_QUEUE_KEYS = ['clientMessageId', 'images', 'skill', 'text'] as const;
/** The model a phone may name when it interrupts with a queued prompt. */
export const PHONE_BRAIN_KEYS = ['modelId', 'providerId'] as const;

/**
 * Chat modes a phone may choose, for new chats or for one chat. YOLO is
 * included on purpose: the owner decided a paired phone may pick it. Raising
 * a mode (to Guardrails from Ask, to YOLO) needs a signed proof
 * (`PHONE_MODE_PROOF`, decided 2026-10-22).
 */
export const PHONE_CHAT_MODES = ['ask', 'guardrails', 'yolo'] as const;

/**
 * How much of a chat a phone receives from `session:get`. A whole session can
 * be far larger than one relay frame (the relay caps frames at 10 MB; a long
 * agent chat measured 9.8 MB raw, 7.6 MB of it screenshots inside tool
 * results), and a frame that is too large never arrives, so the phone waited
 * two minutes for a timeout. The phone shows text and tool steps, never tool
 * images, so it gets:
 * - the newest `messages` messages (older ones are counted in `omittedMessages`);
 * - tool results without their images (counted in `omittedImages`);
 * - tool output and long string tool arguments cut to `textChars`
 *   characters, with `truncated: true` and the original length;
 * - a message's own photos (`images`, the ones a user attached) as small
 *   thumbnails: the relay agent shrinks them first (`thumbSide` px on the long
 *   side, `thumbnailPhoneImages`), then only the newest `images` of them, each
 *   at most `thumbChars` long, are kept. Any other photo becomes `''`, so the
 *   phone still knows how many there were.
 * - one photo at a time at full size when the phone opens it (`session:photo`):
 *   the stored photo when it fits `photoSide` and `photoChars`, else a JPEG
 *   copy with its long side at most `photoSide` px, so a phone screen shows it
 *   sharp and it still fits one relay frame.
 * `session:page [chatId, before?, limit?]` (#3439) reads the same chat a page at a time, redacted
 * the same: the chat's fields and its newest messages, or, with `before` (a message id), only the
 * messages older than it. A page is `pageMessages` messages unless `limit` says (at most
 * `messages`), and stops at `pageBytes` with at least one; `omittedMessages` counts those older still.
 *
 * The computer keeps the whole chat; the desktop is where the full detail lives.
 */
export const PHONE_SESSION_VIEW = {
  messages: 300,
  pageMessages: 40,
  pageBytes: 1024 * 1024,
  textChars: 4000,
  images: 40,
  thumbSide: 384,
  thumbChars: 96 * 1024,
  photoSide: 2048,
  photoChars: 6 * 1024 * 1024,
} as const;

/**
 * What a phone's chat search receives from `sessions:finderText` (#3448): what
 * each asked chat said, so a phrase from the middle of a chat is found without
 * downloading its transcript. Per chat its title, `updatedAt` and its newest
 * `messages` messages, each only its role, its text cut to `textChars`
 * characters and the file paths its tool calls named (`files` of them); never
 * pictures, reasoning, tool output or where its checkout lives. A phone asks
 * for at most `chats` chats per call. Chats are answered in the asked order
 * while the reply stays under `bytes` (well under `PHONE_MAX_FRAME_BYTES`); the
 * ones left out are absent from the reply and the phone asks for them again.
 * A chat the computer doesn't have is `null`.
 */
export const PHONE_FINDER_VIEW = { chats: 20, messages: 300, textChars: 8000, files: 20, bytes: 6 * 1024 * 1024 } as const;

/**
 * The largest sealed reply frame the agent sends a phone. The relay drops
 * frames over 32 MB (`maxFrameBytes`, apps/relay-server/src/server.ts) without a word,
 * so a reply above this is replaced by an error the phone can show at once.
 * Under 32 MB to leave room for the relay envelope; the phones accept 48 MB.
 * Raised from 9 MB on 2026-12-02 so long chat lists, photos and artifacts fit;
 * the hosted relay has to be deployed before computers carry this.
 */
export const PHONE_MAX_FRAME_BYTES = 30 * 1024 * 1024;

export type PhoneAccessCode =
  | 'channel-denied'
  | 'setting-denied'
  | 'option-denied'
  | 'value-invalid'
  | 'skill-unknown'
  | 'turned-off'
  // IO-33: the device's switches, and the signed proof a Change action carries.
  | 'read-off'
  | 'change-off'
  | 'device-unknown'
  | 'key-missing'
  | 'key-invalid'
  | 'key-mismatch'
  | 'proof-required'
  | 'proof-invalid'
  | 'proof-stale'
  | 'proof-replayed'
  // FA-3: the terminal session token `terminal:write` / `terminal:resize` carry, and terminals a phone can't reach.
  | 'token-required'
  | 'token-invalid'
  | 'token-expired'
  | 'terminal-hidden'
  // SK-1: the step-up a guarded call carries (step-up.ts), and quitting from a phone when the computer did not opt in.
  | 'step-up-required'
  | 'step-up-invalid'
  | 'step-up-stale'
  | 'step-up-replayed'
  | 'quit-disabled'
  // #5832: changing automations waits for the owner's yes for this phone, or was turned down a moment ago.
  | 'automations-ask'
  | 'automations-refused';

/** Why the computer refused a phone's request. The wire carries `message`. */
export class PhoneAccessError extends Error {
  constructor(
    readonly code: PhoneAccessCode,
    readonly detail: string,
  ) {
    super(`Not allowed from a paired phone (${code}): ${detail}`);
    this.name = 'PhoneAccessError';
  }
}

/** Whether `channel` is refused regardless of the allowlist. */
export function phoneAlwaysDenied(channel: string): boolean {
  if (PHONE_ALWAYS_DENIED.except.includes(channel)) return false;
  return PHONE_ALWAYS_DENIED.channels.includes(channel) || PHONE_ALWAYS_DENIED.prefixes.some((p) => channel.startsWith(p));
}

/** Whether a phone may call `channel` at all. */
export function phoneChannelAllowed(channel: string): boolean {
  return !phoneAlwaysDenied(channel) && (PHONE_CHANNELS as readonly string[]).includes(channel);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Copy only `paths` (dotted, one level of nesting) out of `value`. */
function pick(value: unknown, paths: readonly string[]): Obj {
  const out: Obj = {};
  if (!isObj(value)) return out;
  for (const path of paths) {
    const [head, sub] = path.split('.', 2);
    if (!own(value, head)) continue;
    if (sub === undefined) {
      out[head] = value[head];
      continue;
    }
    const inner = value[head];
    if (!isObj(inner) || !own(inner, sub)) continue;
    out[head] = { ...(isObj(out[head]) ? out[head] : {}), [sub]: inner[sub] };
  }
  return out;
}

function chatMode(value: unknown, what: string): void {
  if (typeof value !== 'string') throw new PhoneAccessError('value-invalid', what);
  if (!(PHONE_CHAT_MODES as readonly string[]).includes(value)) throw new PhoneAccessError('value-invalid', what);
}

/** One phone-settable setting's value, or why not. */
function settingValue(path: string, value: unknown): void {
  switch (path) {
    case 'agentTone':
      if (isTone(value)) return;
      break;
    case 'defaultWorkspaceIds':
      if (Array.isArray(value) && value.length <= 100 && value.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(id))) return;
      break;
    case 'machineIcon':
      if (value === '' || (COMPUTER_ICONS as readonly unknown[]).includes(value)) return;
      break;
    case 'defaultChatMode':
      return chatMode(value, path);
    case 'chatPaneAction':
      if (value === 'complete' || value === 'delete') return;
      break;
    case 'skipDeleteConfirmation':
    case 'voice.enabled':
      if (typeof value === 'boolean') return;
      break;
    case 'voice.words':
    case 'voice.ignoredWords':
    case 'voice.commands':
      if (voiceListOk(path.slice(6) as 'words' | 'ignoredWords' | 'commands', value)) return;
      break;
    case 'voice.language':
      if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(value)) return;
      break;
  }
  throw new PhoneAccessError('value-invalid', path);
}

/**
 * The settings patch a phone sent, checked whole before anything is applied:
 * every key must be phone-settable with a valid value, or the update is
 * refused. Returns the dotted paths it sets, in order.
 */
export function checkPhoneSettingsPatch(patch: unknown): Array<[string, unknown]> {
  if (!isObj(patch)) throw new PhoneAccessError('value-invalid', 'settings patch');
  const sets: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'voice' && isObj(value)) {
      for (const [sub, v] of Object.entries(value)) sets.push([`voice.${sub}`, v]);
    } else sets.push([key, value]);
  }
  for (const [path] of sets) {
    if (!(PHONE_SETTINGS_KEYS as readonly string[]).includes(path)) throw new PhoneAccessError('setting-denied', path);
  }
  for (const [path, value] of sets) settingValue(path, value);
  return sets;
}

/**
 * A phone's call checked against the allowlist and its arguments against the
 * per-channel rules, or a `PhoneAccessError`. A `settings:update` comes back
 * as the checked `settingsPatch`, which `phoneSettingsUpdate` turns into the
 * patch to save.
 */
export function screenPhoneCall(
  channel: string,
  args: unknown[],
): { settingsPatch?: Array<[string, unknown]>; skill?: { name: string; input: string }; callArgs?: unknown[] } {
  if (!phoneChannelAllowed(channel)) throw new PhoneAccessError('channel-denied', channel);
  // Only the daemon's gate holds the owner's yes, so nothing passes here without it.
  if (PHONE_AUTOMATION_CHANNELS.includes(channel) || PHONE_AUTOMATION_READ_CHANNELS.includes(channel)) throw new PhoneAccessError('automations-ask', channel);
  if ((PHONE_TERMINAL_CHANNELS as readonly string[]).includes(channel)) {
    const problem = phoneTerminalProblem(channel, args);
    if (problem) throw new PhoneAccessError(problem[0] as PhoneAccessCode, problem[1]);
    return {};
  }
  if (PHONE_GIT_CHANNELS.includes(channel)) {
    try {
      return { callArgs: screenPhoneGit(channel, args) };
    } catch (e) {
      if (e instanceof PhoneGitRefusal) throw new PhoneAccessError(e.code, e.detail);
      throw e;
    }
  }
  if (PHONE_ARTIFACT_CHANNELS.includes(channel)) {
    try {
      return { callArgs: screenPhoneArtifacts(channel, args) };
    } catch (e) {
      if (e instanceof PhoneArtifactsRefusal) throw new PhoneAccessError(e.code, e.detail);
      throw e;
    }
  }
  if (PHONE_FILES_CHANNELS.includes(channel)) {
    try {
      return { callArgs: screenPhoneFiles(channel, args) };
    } catch (e) {
      if (e instanceof PhoneFilesRefusal) throw new PhoneAccessError(e.code, e.detail);
      throw e;
    }
  }
  switch (channel) {
    case 'engine:models':
      if (args.length) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'chat:generateImage': {
      if (args.length !== 1) throw new PhoneAccessError('value-invalid', 'image request');
      const problem = phoneImageRequestProblem(args[0]);
      if (problem) throw new PhoneAccessError('value-invalid', problem);
      return {};
    }
    case 'chat:voiceTurn': {
      if (args.length !== 1) throw new PhoneAccessError('value-invalid', 'voice request');
      const problem = phoneVoiceRequestProblem(args[0]);
      if (problem) throw new PhoneAccessError('value-invalid', problem);
      return {};
    }
    case 'chat:narrateRedo':
    case 'chat:narrateRedoAll':
    case 'chat:narrateVersion':
    case 'chat:voiceOverRedo':
    case 'chat:voiceOverRedoAll':
    case 'chat:voiceOverVersion':
    case 'chat:voiceOverFit': {
      const problem = phoneVoiceRedoProblem(channel, args);
      if (problem) throw new PhoneAccessError('value-invalid', problem);
      return {};
    }
    case 'mediaConfigurations:apply': {
      const problem = phoneMediaApplyProblem(args);
      if (problem) throw new PhoneAccessError(problem === 'extra argument' ? 'option-denied' : 'value-invalid', problem);
      return { callArgs: [args[0], args[1]] };
    }
    case 'mediaConfigurations:save':
    case 'mediaConfigurations:setDefault':
    case 'mediaConfigurations:delete': {
      const problem = channel === 'mediaConfigurations:save' ? phoneMediaSaveProblem(args)
        : channel === 'mediaConfigurations:setDefault' ? phoneMediaSetDefaultProblem(args) : phoneMediaDeleteProblem(args);
      if (problem) throw new PhoneAccessError(problem === 'extra argument' ? 'option-denied' : 'value-invalid', problem);
      return {};
    }
    case 'voice:phoneOptions':
      if (args.length) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'voice:resultFetch': {
      const problem = phoneVoiceFetchProblem(args);
      if (problem) throw new PhoneAccessError('value-invalid', problem);
      return {};
    }
    case 'session:setSupportingWorkspaces':
      if (args.length !== 2 || typeof args[0] !== 'string' || !args[0]) throw new PhoneAccessError('value-invalid', 'session id');
      settingValue('defaultWorkspaceIds', args[1]);
      return {};
    case 'repos:list':
      if (args.length > 1) throw new PhoneAccessError('option-denied', 'extra argument');
      if (args[0] !== undefined && (typeof args[0] !== 'string' || args[0].length > PHONE_REPO_POLICY.queryChars || args[0].includes('\0'))) {
        throw new PhoneAccessError('value-invalid', 'search');
      }
      return {};
    case 'repos:clone': {
      if (args.length < 1 || args.length > 2) throw new PhoneAccessError('value-invalid', 'repository');
      phoneRepo(args[0]);
      if (args.length === 2) {
        const opts = args[1];
        if (!isObj(opts)) throw new PhoneAccessError('value-invalid', 'repos:clone options');
        for (const key of Object.keys(opts)) if (key !== 'sessionId') throw new PhoneAccessError('option-denied', key);
        const id = opts.sessionId;
        if (own(opts, 'sessionId') && (typeof id !== 'string' || !id || id.length > PHONE_REPO_POLICY.sessionIdChars)) {
          throw new PhoneAccessError('value-invalid', 'session id');
        }
      }
      return {};
    }
    case 'workspace:addByPath':
    case 'workspace:remove':
      if (typeof args[0] !== 'string' || args[0].trim() === '' || args[0].includes('\0')) {
        throw new PhoneAccessError('value-invalid', channel === 'workspace:addByPath' ? 'folder path' : 'workspace id');
      }
      if (args.length > 1) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'providers:saveSealed':
      screenPhoneProviderSave(args[0]);
      if (args.length > 1) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'providers:setEnabled':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'provider id');
      if (typeof args[1] !== 'boolean') throw new PhoneAccessError('value-invalid', 'enabled');
      return {};
    case 'changes:list':
    case 'pr:sessionList':
    case 'session:watches':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (channel === 'pr:sessionList' && args[1] !== undefined && typeof args[1] !== 'boolean') throw new PhoneAccessError('value-invalid', 'refresh');
      return {};
    case 'session:cancelWatch':
      // One watch of one chat (a clip's Cancel): the chat's Stop already ends them all.
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'string' || args[1] === '') throw new PhoneAccessError('value-invalid', 'watch id');
      if (args.length > 2) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'sessions:finderText': {
      // The chats to read, each once: a phone asks a few at a time (PHONE_FINDER_VIEW).
      const ids = args[0];
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > PHONE_FINDER_VIEW.chats) throw new PhoneAccessError('value-invalid', 'chat ids');
      if (!ids.every((id) => typeof id === 'string' && id !== '' && id.length <= 128)) throw new PhoneAccessError('value-invalid', 'chat id');
      if (args.length > 1) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    }
    case 'session:page':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (args[1] !== undefined && args[1] !== null && (typeof args[1] !== 'string' || args[1] === '')) throw new PhoneAccessError('value-invalid', 'message id');
      if (args[2] !== undefined && (!Number.isInteger(args[2]) || (args[2] as number) < 1)) throw new PhoneAccessError('value-invalid', 'page limit');
      if (args.length > 3) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'session:photo':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'string' || args[1] === '') throw new PhoneAccessError('value-invalid', 'message id');
      if (!Number.isInteger(args[2]) || (args[2] as number) < 0) throw new PhoneAccessError('value-invalid', 'photo index');
      if (args.length > 3) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'session:fork':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (args[1] !== undefined && args[1] !== null && (typeof args[1] !== 'string' || args[1] === '')) throw new PhoneAccessError('value-invalid', 'message id');
      return {};
    case 'session:truncate':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'string' || args[1] === '') throw new PhoneAccessError('value-invalid', 'message id');
      if (args.length > 2) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    case 'model:recover': {
      const [id, action, value] = args;
      if (typeof id !== 'string' || !id) throw new PhoneAccessError('value-invalid', 'model id');
      if (args.length === 2 && (action === 'inspect' || action === 'apps')) return {};
      if (args.length === 3 && action === 'retry' && typeof value === 'number' && Number.isInteger(value) && value >= 512 && value <= 1048576) return {};
      if (args.length === 3 && action === 'confirm' && typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value)) return {};
      throw new PhoneAccessError('value-invalid', 'recovery choice');
    }
    case 'model:load':
    case 'model:unload':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'provider id');
      // Passed to a runtime's own CLI on the computer: a leading dash would read as a flag.
      if (typeof args[1] !== 'string' || args[1] === '' || args[1].startsWith('-')) throw new PhoneAccessError('value-invalid', 'model id');
      return {};
    case 'engine:modelSetup':
      if (typeof args[0] !== 'string' || !args[0]) throw new PhoneAccessError('value-invalid', 'model id');
      if (args.length > 2 || (args.length === 2 && !isObj(args[1]))) throw new PhoneAccessError('value-invalid', 'preset');
      return {};
    case 'engine:saveModelPreset': {
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'model id');
      if (!isObj(args[1])) throw new PhoneAccessError('value-invalid', 'preset');
      const diffusion = args[1].diffusion;
      for (const key of PHONE_PRESET_PATH_KEYS) {
        if (isObj(diffusion) && own(diffusion, key)) throw new PhoneAccessError('option-denied', key);
      }
      return {};
    }
    case 'fleet:setAllocation': {
      const keys = (v: unknown, allowed: readonly string[], what: string) => {
        if (!isObj(v)) throw new PhoneAccessError('value-invalid', what);
        for (const key of Object.keys(v)) if (!allowed.includes(key)) throw new PhoneAccessError('option-denied', key);
        return v;
      };
      const change = keys(args[0], PHONE_FLEET_ALLOCATION.changeKeys, 'allocation');
      if (own(change, 'hosts')) {
        if (!isObj(change.hosts)) throw new PhoneAccessError('value-invalid', 'computers');
        for (const part of Object.values(change.hosts)) keys(part, PHONE_FLEET_ALLOCATION.partKeys, 'computer');
      }
      if (args.length > 1) throw new PhoneAccessError('option-denied', 'extra argument');
      return {};
    }
    case 'engine:settings': {
      if (!isObj(args[0])) throw new PhoneAccessError('value-invalid', 'model server settings');
      for (const key of Object.keys(args[0])) {
        if (!(PHONE_ENGINE_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      return {};
    }
    case 'chat:editQueued': {
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'number' || !Number.isInteger(args[1]) || args[1] < 0) throw new PhoneAccessError('value-invalid', 'queue index');
      const edit = args[2];
      if (!isObj(edit)) throw new PhoneAccessError('value-invalid', 'queued prompt edit');
      for (const key of Object.keys(edit)) {
        if (!(PHONE_QUEUE_EDIT_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      if (typeof edit.expect !== 'string' || (own(edit, 'text') && typeof edit.text !== 'string')) {
        throw new PhoneAccessError('value-invalid', 'queued prompt edit');
      }
      return {};
    }
    case 'chat:steer':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'string' || !args[1].trim()) throw new PhoneAccessError('value-invalid', 'message');
      return {};
    case 'chat:interruptQueued': {
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'number' || !Number.isInteger(args[1]) || args[1] < 0) throw new PhoneAccessError('value-invalid', 'queue index');
      const brain = args[2];
      if (brain === undefined || brain === null) return {};
      if (!isObj(brain)) throw new PhoneAccessError('value-invalid', 'model');
      for (const key of Object.keys(brain)) {
        if (!(PHONE_BRAIN_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      return {};
    }
    case 'task:runNow':
    case 'workflow:run':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', channel === 'task:runNow' ? 'task id' : 'workflow id');
      return {};
    case 'limits:get':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'provider id');
      return {};
    case 'context:preview':
    case 'chat:suggest':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      return {};
    case 'privacy:preview':
      if (typeof args[0] !== 'string' || args[0] === '') throw new PhoneAccessError('value-invalid', 'chat id');
      if (typeof args[1] !== 'string' || args[1].length > PHONE_PRIVACY_PREVIEW.draftChars) throw new PhoneAccessError('value-invalid', 'draft');
      return {};
    case 'savedModes:apply':
    case 'savedModes:edit': {
      const checked = screenPhoneSavedModes(channel, args);
      if ('problem' in checked) throw new PhoneAccessError(checked.problem[0], checked.problem[1]);
      return { callArgs: checked.callArgs };
    }
    case 'settings:update':
      return { settingsPatch: checkPhoneSettingsPatch(args[0]) };
    case 'session:setOptions': {
      const patch = args[1];
      if (!isObj(patch)) throw new PhoneAccessError('value-invalid', 'chat options');
      for (const key of Object.keys(patch)) {
        if (!(PHONE_SESSION_OPTION_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      const primary = patch.fusionPrimary;
      if (own(patch, 'fusionPrimary') && primary !== null && (
        !isObj(primary) || Object.keys(primary).length !== 2 ||
        typeof primary.providerId !== 'string' || !primary.providerId.trim() ||
        typeof primary.modelId !== 'string' || !primary.modelId.trim()
      )) throw new PhoneAccessError('value-invalid', 'fusionPrimary');
      if (own(patch, 'imageParams')) {
        const problem = phoneImageParamsProblem(patch.imageParams, false);
        if (problem) throw new PhoneAccessError('value-invalid', problem);
      }
      if (own(patch, 'voiceParams')) {
        const problem = phoneVoiceParamsProblem(patch.voiceParams);
        if (problem) throw new PhoneAccessError('value-invalid', problem);
      }
      if (own(patch, 'interpret') && patch.interpret !== null && !interpretOk(patch.interpret)) throw new PhoneAccessError('value-invalid', 'interpret');
      if (own(patch, 'mode')) chatMode(patch.mode, 'mode');
      if (own(patch, 'allowedMcpTools') && !isMcpToolList(patch.allowedMcpTools)) throw new PhoneAccessError('value-invalid', 'allowedMcpTools');
      if (own(patch, 'knownRecipients') && !isRecipientList(patch.knownRecipients)) throw new PhoneAccessError('value-invalid', 'knownRecipients');
      if (own(patch, 'automationAnswers') && !phoneAutomationAnswersOk(patch.automationAnswers)) throw new PhoneAccessError('value-invalid', 'automationAnswers');
      if (own(patch, 'effort') && !(PHONE_EFFORT_LEVELS as readonly unknown[]).includes(patch.effort)) throw new PhoneAccessError('value-invalid', 'effort');
      for (const [key, allowed] of Object.entries(PHONE_OPTION_VALUES)) {
        if (own(patch, key) && !(allowed as readonly unknown[]).includes(patch[key])) throw new PhoneAccessError('value-invalid', key);
      }
      for (const key of PHONE_OPTION_SWITCHES) {
        if (own(patch, key) && typeof patch[key] !== 'boolean') throw new PhoneAccessError('value-invalid', key);
      }
      return {};
    }
    case 'chat:send': {
      const opts = args[0];
      if (!isObj(opts)) throw new PhoneAccessError('value-invalid', 'chat:send options');
      for (const key of Object.keys(opts)) {
        if (!(PHONE_CHAT_SEND_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      phoneClientMessageId(opts);
      return own(opts, 'skill') ? { skill: phoneSkill(opts.skill) } : {};
    }
    case 'attachment:upload': {
      const problem = phoneUploadProblem(args);
      if (problem) throw new PhoneAccessError('value-invalid', problem);
      return {};
    }
    case 'chat:queue': {
      const item = args[1];
      if (typeof item === 'string') return {};
      if (!isObj(item)) throw new PhoneAccessError('value-invalid', 'chat:queue prompt');
      for (const key of Object.keys(item)) {
        if (!(PHONE_QUEUE_KEYS as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
      }
      phoneClientMessageId(item);
      return own(item, 'skill') ? { skill: phoneSkill(item.skill) } : {};
    }
    default:
      return {};
  }
}

/** A phone's `clientMessageId`, when it sent one, must be a short id (a UUID). */
/** A repository a phone asks to clone: `repos:list`'s fields only, provider and name always, bounded strings. */
function phoneRepo(repo: unknown): void {
  const p = PHONE_REPO_POLICY;
  if (!isObj(repo)) throw new PhoneAccessError('value-invalid', 'repository');
  for (const key of Object.keys(repo)) {
    if (!(p.keys as readonly string[]).includes(key)) throw new PhoneAccessError('option-denied', key);
  }
  if (!(p.providers as readonly unknown[]).includes(repo.provider)) throw new PhoneAccessError('value-invalid', 'provider');
  const full = repo.fullName;
  const parts = typeof full === 'string' ? full.split('/') : [];
  if (typeof full !== 'string' || full.length > p.fullNameChars || parts.length < 2
    || parts.some((part) => !part || part === '.' || part === '..' || /[\s\\\0]/.test(part))) {
    throw new PhoneAccessError('value-invalid', 'fullName');
  }
  const url = repo.cloneUrl;
  if (typeof url !== 'string' || !url.startsWith('https://') || url.length > p.urlChars) throw new PhoneAccessError('value-invalid', 'cloneUrl');
  for (const key of p.textKeys) {
    const v = repo[key];
    if (own(repo, key) && (typeof v !== 'string' || v.length > p.textChars)) throw new PhoneAccessError('value-invalid', key);
  }
  if (own(repo, 'private') && typeof repo.private !== 'boolean') throw new PhoneAccessError('value-invalid', 'private');
}

function phoneClientMessageId(o: Obj): void {
  if (own(o, 'clientMessageId') && !clientMessageIdOf(o.clientMessageId)) throw new PhoneAccessError('value-invalid', 'clientMessageId');
}

/** A `{ name, input }` skill invocation from a phone, or why not. */
function phoneSkill(value: unknown): { name: string; input: string } {
  if (!isObj(value) || typeof value.name !== 'string' || !value.name || (value.input !== undefined && typeof value.input !== 'string')) {
    throw new PhoneAccessError('value-invalid', 'skill');
  }
  for (const key of Object.keys(value)) {
    if (key !== 'name' && key !== 'input') throw new PhoneAccessError('value-invalid', 'skill');
  }
  return { name: value.name, input: typeof value.input === 'string' ? value.input : '' };
}

/**
 * A phone's skill turn as the desktop composer sends it: the computer looks
 * the skill up by name in its own runnable list and sends its template plus
 * the user's input, so the template never has to reach the phone. The phone's
 * `text` is replaced; an unknown skill is refused rather than sent bare.
 */
function expandPhoneSkill(
  skill: { name: string; input: string },
  runnable: unknown,
  base: Obj,
): Obj {
  const list = Array.isArray(runnable) ? runnable : [];
  const found = list.find((s) => isObj(s) && s.name === skill.name && typeof s.template === 'string') as Obj | undefined;
  if (!found) throw new PhoneAccessError('skill-unknown', skill.name);
  return { ...base, text: skillTurnText(found.template as string, skill.input), skill };
}

const instructionsOf = (settings: unknown): string => (isObj(settings) && typeof settings.systemInstructions === 'string' ? settings.systemInstructions : '');

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The patch to save for checked phone settings, given the current settings.
 * Paths that are not phone-settable are dropped here too, so this never
 * writes a key it was not meant to, whatever it is given.
 */
export function phoneSettingsUpdate(sets: Array<[string, unknown]>, current: unknown): Obj {
  const patch: Obj = {};
  for (const [path, value] of sets) {
    if (!(PHONE_SETTINGS_KEYS as readonly string[]).includes(path)) continue;
    const [head, sub] = path.split('.', 2);
    if (path === 'agentTone') {
      if (isTone(value)) patch.systemInstructions = withTone(instructionsOf(current), value);
      continue;
    }
    if (UNSAFE_KEYS.has(head) || (sub !== undefined && UNSAFE_KEYS.has(sub))) continue;
    if (sub === undefined) {
      patch[head] = value;
      continue;
    }
    // `voice` is saved whole (settings merge one level deep), so keep the rest of it.
    if (!isObj(patch[head])) {
      const was = isObj(current) ? current[head] : undefined;
      patch[head] = isObj(was) ? { ...was } : {};
    }
    (patch[head] as Obj)[sub] = value;
  }
  return patch;
}

/** What a phone receives for a channel's result: secrets never leave the computer. */
/** `fleet:runners`: per organization, its name and the computers that run CI runners, each with its runners. */
function phoneFleetRunnersView(result: unknown): { orgs: { orgName: string; computers: Obj[] }[] } {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const orgs = list((result as { orgs?: unknown } | null)?.orgs);
  return {
    orgs: orgs.map((o) => {
      const org = (o ?? {}) as { orgName?: unknown; computers?: unknown };
      return {
        orgName: typeof org.orgName === 'string' ? org.orgName : '',
        computers: list(org.computers).map((c) => ({
          ...pick(c, PHONE_FLEET_COMPUTER_VIEW),
          runners: list((c as { runners?: unknown } | null)?.runners).map((r) => pick(r, PHONE_FLEET_RUNNER_VIEW)),
        })),
      };
    }),
  };
}

export function redactPhoneResult(channel: string, result: unknown): unknown {
  switch (channel) {
    case 'sessions:finderText':
      return phoneFinderTextView(result);
    case 'engine:models':
      return phoneImageModels(result);
    case 'chat:generateImage':
    case 'chat:voiceTurn':
      return null;
    // The updated reply, as a phone reads a reply: no recordings, no paths.
    case 'chat:narrateRedo':
    case 'chat:narrateRedoAll':
    case 'chat:narrateVersion':
    case 'chat:voiceOverRedo':
    case 'chat:voiceOverRedoAll':
    case 'chat:voiceOverVersion':
    case 'chat:voiceOverFit':
      return isObj(result) ? phoneVoiceMessage(result) : null;
    case 'mediaConfigurations:apply':
      return phoneSessionView(result);
    // The saved list as `settings:get` shows it, so a phone updates without asking again.
    case 'mediaConfigurations:save':
    case 'mediaConfigurations:setDefault':
    case 'mediaConfigurations:delete':
      return phoneMediaConfigurationsView(isObj(result) ? { mediaConfigurations: [], ...result } : null) ?? { mediaConfigurations: [], defaultMediaConfigurations: {} };
    case 'voice:phoneOptions':
      return phoneVoiceOptionsView(result);
    case 'voice:resultFetch':
      return phoneVoiceFetchView(result);
    case 'settings:get':
    case 'settings:update': {
      const view = pick(result, PHONE_SETTINGS_VIEW);
      if (own(view, 'prompts')) view.prompts = phonePromptsView(view.prompts);
      if (isObj(result)) {
        // Names and on/off only, for a chat's Configurations (never a server's command or a connector's account).
        if (own(result, 'mcpServers')) view.mcpServers = phoneMcpServersView(result.mcpServers);
        if (own(result, 'connectors')) view.connectors = phoneConnectorsView(result.connectors);
        const modes = phoneSavedModesView(result);
        view.savedModes = modes.savedModes;
        const media = phoneMediaConfigurationsView(result);
        if (media) Object.assign(view, media);
        if (modes.defaultSavedModeId !== undefined) view.defaultSavedModeId = modes.defaultSavedModeId;
        else delete view.defaultSavedModeId;
        view.agentTone = readTone(instructionsOf(result));
        // Once a switch: phones read it as "this computer's agent can draft and change automations" (#5829).
        view.experimental = { ...(isObj(view.experimental) ? view.experimental : {}), newAutomations: true };
      }
      return view;
    }
    case 'savedModes:edit':
      return phoneSavedModesView(result);
    case 'savedModes:apply':
      // The chat as `session:get` shows it, with the computer's notes (`needsComputer`, `skipped`) beside it.
      return phoneSessionView(result);
    case 'sessions:summaries':
      return Array.isArray(result)
        ? result.map((s) => (isObj(s) ? Object.fromEntries(Object.entries(s).filter(([k]) => !(PHONE_SUMMARY_OMIT as readonly string[]).includes(k))) : s))
        : result;
    case 'providers:list':
      return Array.isArray(result) ? result.map((p) => pick(p, PHONE_PROVIDER_VIEW)) : [];
    case 'skills:runnable':
      return Array.isArray(result) ? result.map((s) => pick(s, PHONE_SKILL_VIEW)) : [];
    case 'tools:list':
      return Array.isArray(result) ? result.map((t) => pick(t, PHONE_TOOL_VIEW)) : [];
    case 'fleet:runners':
      return phoneFleetRunnersView(result);
    case 'session:get':
    case 'chat:steer':
      return phoneSessionView(result);
    case 'session:page':
      return phonePageView(result);
    case 'session:photo':
      // One photo's data URL, nothing else.
      return typeof result === 'string' && result.startsWith('data:image/') ? result : null;
    case 'changes:list':
      return phoneChangesView(result);
    case 'chat:editQueued':
      return isObj(result) ? { id: result.id, queue: phoneQueueView(result.queue) } : null;
    case 'session:fork':
      return isObj(result) ? pick(result, ['id', 'title']) : null;
    case 'engine:settings':
      return pick(result, PHONE_MODEL_SERVER_VIEW);
    case 'fleet:openSetup':
      return pick(result, ['shown']);
    case 'fleet:allocation':
      return phoneFleetAllocationView(result);
    case 'fleet:setAllocation':
      return { saved: true };
    case 'activity:state':
      return pick(result, PHONE_ACTIVITY_VIEW);
    case 'tasks:list':
      return phoneTasksView(result);
    case 'workflows:list':
      return phoneWorkflowsView(result);
    case 'workflow:run':
      return isObj(result) ? pick(result, PHONE_WORKFLOW_RUN_VIEW) : null;
    case 'task:runNow':
    case 'session:cancelWatch':
    // The phone reads the chat again; a device with Read off learns nothing.
    case 'session:truncate':
      return null;
    case 'pr:sessionList':
      return phonePrsView(result);
    case 'session:watches':
      return phoneWatchesView(result);
    case 'machine:summary':
      return phoneMachineView(result);
    case 'providers:sealKey':
      return isObj(result) && typeof result.publicKey === 'string' && typeof result.context === 'string' ? { publicKey: result.publicKey, context: result.context } : null;
    case 'providers:saveSealed':
    case 'providers:setEnabled':
      return phoneProviderResultView(result);
    case 'usage:summary':
      return phoneUsageView(result);
    case 'limits:get':
      return phoneLimitsView(result);
    case 'system:stats':
      return phoneSystemView(result);
    case 'gpu:stats':
      return phoneGpuView(result);
    case 'engine:status': {
      // With what a device may set, so reading the Model Server's choices needs no change proof.
      const view = phoneEngineView(result);
      if (view && isObj(result) && typeof result.pressureModel === 'string') view.pressureModel = result.pressureModel;
      if (view && isObj(result) && isObj(result.settings)) view.settings = pick(result.settings, PHONE_MODEL_SERVER_VIEW);
      return view;
    }
    case 'context:preview':
      return phoneContextView(result);
    case 'privacy:preview':
      return phonePrivacyPreviewView(result);
    case 'chat:suggest':
      return phoneSuggestionsView(result);
    case 'model:unload':
      return isObj(result) ? pick(result, ['message', 'ok']) : null;
    case 'terminals:list':
    case 'terminal:tail':
    case 'ssh:hosts':
    case 'terminal:create':
    case 'ssh:open':
    case 'terminal:write':
    case 'terminal:resize':
    case 'terminal:signal':
    case 'terminal:close':
      return phoneTerminalResult(channel, result);
    default:
      if (PHONE_GIT_CHANNELS.includes(channel)) return phoneGitView(channel, result);
      if (PHONE_ARTIFACT_CHANNELS.includes(channel)) return phoneArtifactsView(channel, result);
      return PHONE_FILES_CHANNELS.includes(channel) ? phoneFilesView(channel, result) : result;
  }
}

/** `s` cut to `n` UTF-16 units, never leaving half of a surrogate pair. */
function cutText(s: string, n: number): string {
  if (s.length <= n) return s;
  const end = s.charCodeAt(n - 1) >= 0xd800 && s.charCodeAt(n - 1) <= 0xdbff ? n - 1 : n;
  return s.slice(0, end);
}

/** A tool call's input with long string values cut; other values kept. */
function cutInput(input: unknown, n: number): { input: unknown; cut: boolean } {
  if (typeof input === 'string') return input.length > n ? { input: cutText(input, n), cut: true } : { input, cut: false };
  if (!isObj(input)) return { input, cut: false };
  let cut = false;
  const out: Obj = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' && v.length > n) {
      out[k] = cutText(v, n);
      cut = true;
    } else out[k] = v;
  }
  return { input: out, cut };
}

/** One message as the phone receives it (see `PHONE_SESSION_VIEW`). */
function phoneMessage(m: unknown, n: number): unknown {
  if (!isObj(m)) return m;
  const out: Obj = phoneVoiceMessage(m);
  if (isObj(m.toolResult)) {
    const r: Obj = { ...m.toolResult };
    // An automation the agent drafted (#5804). Only the daemon can tell what in it is secret, so only its gate
    // (`draft_view`, phone_automations.rs) sends one to a phone.
    delete r.automation;
    if (Array.isArray(r.images)) {
      if (r.images.length) r.omittedImages = r.images.length;
      delete r.images;
    }
    if (typeof r.output === 'string' && r.output.length > n) {
      r.outputChars = r.output.length;
      r.output = cutText(r.output, n);
      r.truncated = true;
    }
    out.toolResult = r;
  }
  if (Array.isArray(m.toolCalls)) {
    out.toolCalls = m.toolCalls.map((c) => {
      if (!isObj(c) || !own(c, 'input')) return c;
      const { input, cut } = cutInput(c.input, n);
      return cut ? { ...c, input, truncated: true } : c;
    });
  }
  return out;
}

/**
 * The session as a phone receives it from `session:get`: the newest messages,
 * tool images dropped and long tool text cut (`PHONE_SESSION_VIEW`). Anything
 * that isn't a session object passes through unchanged.
 */
/** UTF-8 bytes of a value as JSON: what a reply frame carries. */
const jsonBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** One message of a `sessions:finderText` chat as a phone gets it (`PHONE_FINDER_VIEW`). */
function phoneFinderMessage(m: unknown): Obj | null {
  if (!isObj(m) || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const parts = [typeof m.content === 'string' ? m.content : '', isObj(m.skill) && typeof m.skill.input === 'string' ? m.skill.input : ''];
  const out: Obj = { role: m.role, text: cutText(parts.filter(Boolean).join('\n'), PHONE_FINDER_VIEW.textChars) };
  const files = (Array.isArray(m.toolCalls) ? m.toolCalls : [])
    .flatMap((c) => (isObj(c) && isObj(c.input) ? [c.input.path, c.input.file_path] : []))
    .filter((p): p is string => typeof p === 'string' && p !== '')
    .slice(0, PHONE_FINDER_VIEW.files)
    .map((p) => cutText(p, 512));
  if (files.length) out.files = files;
  return out;
}

/** One chat of a `sessions:finderText` reply as a phone gets it, or null. */
function phoneFinderChat(chat: unknown): Obj | null {
  if (!isObj(chat)) return null;
  const all = Array.isArray(chat.messages) ? chat.messages : [];
  const keep = all.slice(Math.max(0, all.length - PHONE_FINDER_VIEW.messages));
  const out: Obj = {
    title: typeof chat.title === 'string' ? cutText(chat.title, 512) : '',
    updatedAt: typeof chat.updatedAt === 'number' ? chat.updatedAt : null,
    messages: keep.map(phoneFinderMessage).filter((m): m is Obj => m !== null),
  };
  if (all.length > keep.length) out.omittedMessages = all.length - keep.length;
  return out;
}

/**
 * `sessions:finderText` for a phone (#3448, `PHONE_FINDER_VIEW`): each chat cut
 * to what its search reads, kept in order while the reply fits `bytes`.
 */
export function phoneFinderTextView(result: unknown): Obj {
  const out: Obj = {};
  if (!isObj(result)) return out;
  let used = 2;
  for (const [id, chat] of Object.entries(result)) {
    const view = phoneFinderChat(chat);
    let size = jsonBytes(id) + 1 + jsonBytes(view) + 1;
    if (used + size > PHONE_FINDER_VIEW.bytes) {
      // Later chats wait for the next call; a first chat too large alone drops its oldest messages instead.
      if (Object.keys(out).length > 0 || !view) break;
      const messages = view.messages as Obj[];
      const sizes = messages.map((m) => jsonBytes(m) + 1);
      let drop = 0;
      // `omittedMessages` and its count fit in the 32 bytes held back.
      while (drop < messages.length && used + size + 32 > PHONE_FINDER_VIEW.bytes) size -= sizes[drop++];
      view.messages = messages.slice(drop);
      view.omittedMessages = (typeof view.omittedMessages === 'number' ? view.omittedMessages : 0) + drop;
      size = jsonBytes(id) + 1 + jsonBytes(view) + 1;
    }
    out[id] = view;
    used += size;
  }
  return out;
}

export function phoneSessionView(session: unknown): unknown {
  if (!isObj(session) || !Array.isArray(session.messages)) return session;
  const all = session.messages;
  const keep = all.slice(Math.max(0, all.length - PHONE_SESSION_VIEW.messages));
  const messages = keep.map((m) => phoneMessage(m, PHONE_SESSION_VIEW.textChars));
  // Newest first: the last `images` photos small enough to be thumbnails stay.
  let room: number = PHONE_SESSION_VIEW.images;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!isObj(m) || !Array.isArray(m.images)) continue;
    const imgs = m.images.map((v) => (typeof v === 'string' ? v : ''));
    for (let j = imgs.length - 1; j >= 0; j--) {
      const fits = imgs[j] !== '' && imgs[j].length <= PHONE_SESSION_VIEW.thumbChars && room > 0;
      if (fits) room--;
      else imgs[j] = '';
    }
    messages[i] = { ...m, images: imgs };
  }
  const out: Obj = { ...session, messages };
  if (own(session, 'queue')) out.queue = phoneQueueView(session.queue);
  if (all.length > keep.length) out.omittedMessages = all.length - keep.length;
  return out;
}

/** One `session:page` reply as a phone receives it: `phoneSessionView`, cut to `pageBytes`. */
function phonePageView(page: unknown): Obj | null {
  const view = phoneSessionView(page);
  if (!isObj(view) || !Array.isArray(view.messages)) return null;
  let used = 0;
  let first = view.messages.length;
  for (let i = view.messages.length - 1; i >= 0; i--) {
    const size = jsonBytes(view.messages[i]);
    if (used > 0 && used + size > PHONE_SESSION_VIEW.pageBytes) break;
    used += size;
    first = i;
  }
  const older = typeof view.omittedMessages === 'number' ? view.omittedMessages : 0;
  return { ...view, messages: view.messages.slice(first), omittedMessages: older + first };
}

/** Shrinks one image data URL to a thumbnail, or returns `''` when it can't. */
export type PhoneThumbnailer = (dataUrl: string) => Promise<string>;

/**
 * The newest photos of a `session:get` result as thumbnails (see
 * `PHONE_SESSION_VIEW`), before `phoneSessionView` picks which to keep. Only
 * messages the phone will receive are touched; the computer's copy is not.
 * A photo the thumbnailer can't read becomes `''`.
 */
export async function thumbnailPhoneImages(session: unknown, thumb: PhoneThumbnailer): Promise<unknown> {
  if (!isObj(session) || !Array.isArray(session.messages)) return session;
  const all = session.messages;
  const from = Math.max(0, all.length - PHONE_SESSION_VIEW.messages);
  const messages = all.slice();
  let room: number = PHONE_SESSION_VIEW.images;
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i];
    if (!isObj(m) || !Array.isArray(m.images) || m.images.length === 0) continue;
    const imgs: string[] = [];
    for (let j = m.images.length - 1; j >= 0; j--) {
      const v = m.images[j];
      if (room > 0 && typeof v === 'string' && v) {
        room--;
        imgs[j] = await thumb(v).catch(() => '');
      } else imgs[j] = '';
    }
    messages[i] = { ...m, images: imgs };
  }
  return { ...session, messages };
}

/**
 * Run a phone's request through the policy: refuse it, or call `dispatch`
 * with the checked arguments and return the redacted result.
 */
export async function callFromPhone(
  dispatch: (channel: string, args: unknown[]) => unknown,
  channel: string,
  args: unknown[],
  /** Shrinks a chat's photos for `session:get`; without it they arrive as `''` unless already tiny. */
  thumb?: PhoneThumbnailer,
): Promise<unknown> {
  const { settingsPatch, skill, callArgs: checked } = screenPhoneCall(channel, args);
  if (channel === 'changes:list') {
    // The computer's setting (Settings → Remote access), on by default; the owner can turn it off.
    const settings = await dispatch('settings:get', []);
    if (!isObj(settings) || settings.phoneChanges !== true) throw new PhoneAccessError('turned-off', 'changes:list');
  }
  if (channel === 'monitor:summary') {
    // Answered from what the computer already reads for its own Monitors dock; the phone's arguments are ignored.
    const sources: Record<string, unknown> = {};
    for (const source of PHONE_MONITOR_SOURCES) sources[source] = await dispatch(source, []);
    return phoneMonitorView(sources, Date.now());
  }
  let callArgs = checked ?? args;
  // Only what the computer's own call takes: an id, or nothing.
  if (channel === 'task:runNow' || channel === 'workflow:run') callArgs = [args[0]];
  if (channel === 'tasks:list' || channel === 'workflows:list' || channel === 'usage:summary') callArgs = [];
  // The active profile's settings: the phone never names another profile.
  if (channel === 'settings:get') callArgs = [];
  if (channel === 'system:stats' || channel === 'gpu:stats' || channel === 'engine:status') callArgs = [];
  // The computer's own idle threshold: the phone never sets it.
  if (channel === 'activity:state' || channel === 'fleet:allocation') callArgs = [];
  // A chat's own context only: the phone never attaches a path.
  if (channel === 'context:preview') callArgs = [args[0], []];
  if (channel === 'privacy:preview') callArgs = [args[0], args[1]];
  if (channel === 'chat:suggest') callArgs = [args[0]];
  if (channel === 'model:unload') callArgs = [args[0], args[1]];
  if (channel === 'session:fork') callArgs = args[1] == null ? [args[0]] : [args[0], args[1]];
  if (channel === 'chat:editQueued') callArgs = [args[0], args[1], pick(args[2], PHONE_QUEUE_EDIT_KEYS)];
  if (channel === 'pr:sessionList') callArgs = [args[0], args[1] === true];
  if (channel === 'session:photo') callArgs = [args[0], args[1], args[2]];
  if (channel === 'session:cancelWatch') callArgs = [args[0], args[1]];
  if ((PHONE_TERMINAL_CHANNELS as readonly string[]).includes(channel)) callArgs = phoneTerminalCallArgs(channel, args);
  if (channel === 'terminal:create') {
    // A new terminal starts in the chat's folder, as the desktop's does: the phone never names a path.
    const chat = await dispatch('session:get', [(callArgs[0] as Obj).sessionId]);
    if (isObj(chat) && typeof chat.workspaceId === 'string') callArgs = [{ ...(callArgs[0] as Obj), workspaceId: chat.workspaceId }];
  }
  if (channel === 'limits:get') {
    // The phone names a provider; the computer reads that provider's limits key itself.
    const key = phoneLimitsKey(await dispatch('providers:list', []), args[0] as string);
    if (!key) return null;
    callArgs = [key, false];
  }
  if (settingsPatch) {
    const nested = settingsPatch.some(([path]) => path.includes('.') || path === 'agentTone');
    const current = nested ? await dispatch('settings:get', []) : undefined;
    callArgs = [phoneSettingsUpdate(settingsPatch, current)];
  }
  if (skill) {
    const runnable = await dispatch('skills:runnable', []);
    callArgs = channel === 'chat:send'
      ? [expandPhoneSkill(skill, runnable, args[0] as Obj), ...args.slice(1)]
      : [args[0], expandPhoneSkill(skill, runnable, args[1] as Obj), ...args.slice(2)];
  }
  const result = await dispatch(channel, callArgs);
  if ((channel === 'session:get' || channel === 'session:page') && thumb) return redactPhoneResult(channel, await thumbnailPhoneImages(result, thumb));
  return redactPhoneResult(channel, result);
}

/** `privacy:preview` for a phone: the shield's state and the draft's findings only. */
export function phonePrivacyPreviewView(result: unknown): Obj | null {
  if (!isObj(result)) return null;
  const findings = Array.isArray(result.findings) ? result.findings : [];
  return {
    enabled: result.enabled === true,
    reach: result.reach === 'cloud' || result.reach === 'local' || result.reach === 'external' ? result.reach : 'cloud',
    findings: findings
      .filter((f): f is Obj => isObj(f) && f.inDraft === true && typeof f.value === 'string' && f.value !== '')
      .map((f) => pick(f, PHONE_PRIVACY_PREVIEW.findingView)),
  };
}

/** The policy as data: what `phone-access.json` holds for the Rust gate. */
export function phoneAccessPolicy() {
  return {
    image: PHONE_IMAGE_POLICY,
    voice: PHONE_VOICE_POLICY,
    repo: PHONE_REPO_POLICY,
    savedModes: PHONE_SAVED_MODES,
    mediaConfigurations: PHONE_MEDIA_CONFIGURATIONS,
    shapeApps: [...SHAPE_APPS],
    channels: [...PHONE_CHANNELS],
    alwaysDenied: PHONE_ALWAYS_DENIED,
    readChannels: [...PHONE_READ_CHANNELS],
    changeChannels: [...PHONE_CHANGE_CHANNELS],
    agentChannels: [...PHONE_AGENT_CHANNELS],
    safetyExits: [...PHONE_SAFETY_EXIT_CHANNELS],
    openChannels: [...PHONE_OPEN_CHANNELS],
    tokenChannels: [...PHONE_TOKEN_CHANNELS],
    modeProof: { channels: [...PHONE_MODE_PROOF.channels], rank: [...PHONE_MODE_PROOF.rank], fallback: PHONE_MODE_PROOF.fallback },
    terminal: { ...PHONE_TERMINAL, openChannel: PHONE_TERMINAL_OPEN_CHANNEL, leaveChannel: PHONE_TERMINAL_LEAVE_CHANNEL },
    changeProof: { ...PHONE_CHANGE_PROOF },
    keyChannel: PHONE_KEY_CHANNEL,
    activityLimit: PHONE_ACTIVITY_LIMIT,
    settingsKeys: [...PHONE_SETTINGS_KEYS],
    settingsView: [...PHONE_SETTINGS_VIEW],
    tones: { ...TONES },
    providerView: [...PHONE_PROVIDER_VIEW],
    summaryOmit: [...PHONE_SUMMARY_OMIT],
    profiles: { view: [...PHONE_PROFILES.view], createKeys: [...PHONE_PROFILES.createKeys], idChars: PHONE_PROFILES.idChars, iconChars: PHONE_PROFILES.iconChars },
    providerKinds: [...PHONE_PROVIDER_KINDS],
    providerCloudKinds: [...PHONE_PROVIDER_CLOUD_KINDS],
    providerSaveKeys: [...PHONE_PROVIDER_SAVE_KEYS],
    providerLimits: { ...PHONE_PROVIDER_LIMITS },
    watchView: [...PHONE_WATCH_VIEW],
    machineView: [...PHONE_MACHINE_VIEW],
    machineResidentView: [...PHONE_MACHINE_RESIDENT_VIEW],
    skillView: [...PHONE_SKILL_VIEW],
    toolView: [...PHONE_TOOL_VIEW],
    fleetComputerView: [...PHONE_FLEET_COMPUTER_VIEW],
    fleetRunnerView: [...PHONE_FLEET_RUNNER_VIEW],
    queueKeys: [...PHONE_QUEUE_KEYS],
    sessionOptionKeys: [...PHONE_SESSION_OPTION_KEYS],
    guardedOptionKeys: [...PHONE_GUARDED_OPTION_KEYS],
    optionValues: PHONE_OPTION_VALUES,
    optionSwitches: [...PHONE_OPTION_SWITCHES],
    engineKeys: [...PHONE_ENGINE_KEYS],
    modelServerView: [...PHONE_MODEL_SERVER_VIEW],
    activityView: [...PHONE_ACTIVITY_VIEW],
    fleetAllocation: PHONE_FLEET_ALLOCATION,
    privacyPreview: { draftChars: PHONE_PRIVACY_PREVIEW.draftChars, findingView: [...PHONE_PRIVACY_PREVIEW.findingView] },
    modelSettingChannels: [...PHONE_MODEL_SETTING_CHANNELS],
    presetPathKeys: [...PHONE_PRESET_PATH_KEYS],
    chatSendKeys: [...PHONE_CHAT_SEND_KEYS],
    chatModes: [...PHONE_CHAT_MODES],
    effortLevels: [...PHONE_EFFORT_LEVELS],
    sessionView: { ...PHONE_SESSION_VIEW },
    changesView: { ...PHONE_CHANGES_VIEW },
    views: { ...PHONE_VIEWS },
    promptView: [...PHONE_PROMPT_VIEW],
    mcpServerView: [...PHONE_MCP_SERVER_VIEW],
    connectorView: [...PHONE_CONNECTOR_VIEW],
    taskView: [...PHONE_TASK_VIEW],
    workflowView: [...PHONE_WORKFLOW_VIEW],
    workflowRunView: [...PHONE_WORKFLOW_RUN_VIEW],
    prView: [...PHONE_PR_VIEW],
    limitsView: [...PHONE_LIMITS_VIEW],
    limitWindowView: [...PHONE_LIMIT_WINDOW_VIEW],
    monitorView: { ...PHONE_MONITOR_VIEW },
    monitorSources: [...PHONE_MONITOR_SOURCES],
    queueEditKeys: [...PHONE_QUEUE_EDIT_KEYS],
    brainKeys: [...PHONE_BRAIN_KEYS],
    computerAccess: COMPUTER_ACCESS,
    expertMonitor: {
      systemView: [...PHONE_SYSTEM_VIEW],
      tempsView: [...PHONE_TEMPS_VIEW],
      gpuView: [...PHONE_GPU_VIEW],
      gpuDeviceView: [...PHONE_GPU_DEVICE_VIEW],
      engineView: [...PHONE_ENGINE_VIEW],
      residentView: [...PHONE_RESIDENT_VIEW],
      loadingView: [...PHONE_LOADING_VIEW],
      engineMemoryView: [...PHONE_ENGINE_MEMORY_VIEW],
      contextSources: [...PHONE_CONTEXT_SOURCES],
    },
    files: {
      view: { ...PHONE_FILES_VIEW },
      entryView: [...PHONE_FILE_ENTRY_VIEW],
      fileView: [...PHONE_FILE_VIEW],
      writeView: [...PHONE_FILE_WRITE_VIEW],
      logView: [...PHONE_LOG_VIEW],
    },
    artifacts: {
      view: { ...PHONE_ARTIFACTS_VIEW },
      artifactView: [...PHONE_ARTIFACT_VIEW],
      previewView: [...PHONE_PREVIEW_VIEW],
      previewHeaders: [...PHONE_PREVIEW_HEADERS],
      previewMethods: [...PHONE_PREVIEW_METHODS],
      linkExt: [...CHAT_LINK_EXT],
      assetExt: [...CHAT_ASSET_EXT],
      loopbackHosts: [...LOOPBACK_HOSTS],
    },
    git: {
      view: { ...PHONE_GIT_VIEW },
      optionKeys: Object.fromEntries(Object.entries(PHONE_GIT_OPTION_KEYS).map(([k, v]) => [k, [...v]])),
      prActions: [...PHONE_PR_ACTIONS],
      commitView: [...PHONE_COMMIT_VIEW],
      branchView: [...PHONE_BRANCH_VIEW],
      checkView: [...PHONE_CHECK_VIEW],
    },
    maxFrameBytes: PHONE_MAX_FRAME_BYTES,
    finderView: { ...PHONE_FINDER_VIEW },
    upload: { ...PHONE_UPLOAD },
    stepUp: stepUpPolicy(),
    automations: phoneAutomationsPolicy(),
  };
}
