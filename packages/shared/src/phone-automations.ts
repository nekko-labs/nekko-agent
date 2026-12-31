/**
 * Automations from a paired phone (#5832): making, changing, stopping and
 * deleting them, after one yes on the computer per phone.
 *
 * Its own access class. A call here needs the phone's Change switch and a
 * signed Change proof like a change-class call, and then the owner's yes for
 * that phone, asked on the computer the first time the phone makes such a call
 * (`remote:allowAutomations`). An automation keeps running after the phone is
 * gone, which is why switches alone are not enough. The one exception is a
 * patch that does nothing but turn an automation off or pause it: that never
 * waits for the yes.
 *
 * The daemon's gate decides (crates/nekko-remote/src/phone_automations.rs); it
 * reads these lists from `phone-access.json` (`automations`).
 */
import type { WorkflowRunReason, WorkflowRunStatus, WorkflowStepStatus, WorkflowTriggerKind, WorkflowNotify } from './workflows.js';
import type { WorkflowToolAccess } from './workflow-access.js';
import type { AutomationRunPolicy } from './tasks.js';

/** Calls that need the yes. `workflow:duplicate` and `workflow:event` stay refused. */
export const PHONE_AUTOMATION_CHANNELS: readonly string[] = [
  'task:create',
  'task:delete',
  'task:update',
  'workflow:answer',
  'workflow:cancel',
  'workflow:create',
  'workflow:delete',
  'workflow:update',
];

/**
 * Read class, answered by the gate itself: `automations:access` says whether
 * this phone has the yes, `automations:flow [workflowId]` gives one automation
 * to draw. A computer from before #5832 refuses both with `channel-denied`,
 * which is how a phone knows it cannot change automations there.
 *
 * `automations:waiting` lists the runs that wait for a yes (#5806), each with
 * all it asks about, and `automations:file [runId, hash, index]` is one of the
 * files it shows. An older computer refuses both the same way: the phone says
 * to answer there.
 */
export const PHONE_AUTOMATION_READ_CHANNELS: readonly string[] = ['automations:access', 'automations:file', 'automations:flow', 'automations:waiting'];

/** What a phone may send, key by key. A key that is not here refuses the whole call. */
export const PHONE_AUTOMATION_KEYS = {
  workflow: ['category', 'description', 'enabled', 'localModelOnly', 'modelId', 'name', 'notify', 'prCheckout', 'providerId', 'runPolicy', 'steps', 'toolAccess', 'triggers', 'workspaceId'],
  task: ['condition', 'intervalMs', 'keepAlive', 'kind', 'modelId', 'prompt', 'providerId', 'runAt', 'runPolicy', 'title', 'workspaceId'],
  step: ['allowedTools', 'args', 'continueOnError', 'cwd', 'editable', 'files', 'id', 'kind', 'modelId', 'name', 'onFailure', 'onSuccess', 'params', 'providerId', 'retries', 'run', 'timeoutSec', 'tools', 'waitHours', 'when', 'with'],
  trigger: ['action', 'actor', 'branches', 'channel', 'command', 'connector', 'cron', 'enabled', 'event', 'events', 'filter', 'id', 'includeDrafts', 'intervalMs', 'keyword', 'kind', 'pollIntervalMs', 'provider', 'repo', 'runAt', 'startAt'],
  /** `automations:flow`: the workflow's own fields beside `steps` and `triggers`. */
  flow: ['category', 'createdAt', 'description', 'enabled', 'id', 'lastRunAt', 'lastStatus', 'localModelOnly', 'modelId', 'name', 'nextRunAt', 'notify', 'prCheckout', 'providerId', 'runCount', 'runPolicy', 'toolAccess', 'updatedAt', 'waitingSince', 'workspaceId'],
  run: ['endedAt', 'id', 'lowPriority', 'message', 'startedAt', 'status', 'triggerKind', 'triggerLabel', 'waitedMs'],
  stepRun: ['attempt', 'endedAt', 'error', 'output', 'sessionId', 'startedAt', 'status', 'stepId'],
} as const;

export const PHONE_AUTOMATION_LIMITS = {
  steps: 100,
  triggers: 50,
  listItems: 200,
  nameChars: 200,
  /** One instruction, command or parameter. */
  textChars: 64_000,
  /** A whole call's arguments, as JSON. */
  callBytes: 512 * 1024,
  /** `automations:flow`: the newest runs, and the step attempts and text kept of each. */
  runs: 20,
  runSteps: 100,
  outputChars: 600,
  /** The same for the newest run: all the engine keeps of a step's output. */
  lastOutputChars: 4000,
  /** `automations:waiting`: the most runs in one reply, the oldest question first. */
  waitingRuns: 100,
  /** A file to approve: past this a phone cannot show all of it, so it cannot say yes. */
  approvalFileBytes: 4 * 1024 * 1024,
  /** The same for text, which a phone lays out whole. */
  approvalTextBytes: 200_000,
  /** `automationAnswers`: the cards one `session:setOptions` may answer. */
  answers: 20,
  /** After *Not now* or *Take back* the computer does not ask about that phone again for this long. */
  askAgainMs: 10 * 60 * 1000,
} as const;

/**
 * Whether a phone's `automationAnswers` (`session:setOptions`) is one it may send: what the person did with the
 * drafts of a chat, by tool-call id. The computer adds them to the ones it has.
 */
export function phoneAutomationAnswersOk(value: unknown): boolean {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  // eslint-disable-next-line no-control-regex
  const id = (v: unknown) => typeof v === 'string' && v.trim() !== '' && v.length <= PHONE_AUTOMATION_LIMITS.nameChars && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
  if (!isObj(value)) return false;
  const all = Object.entries(value);
  return all.length > 0 && all.length <= PHONE_AUTOMATION_LIMITS.answers && all.every(([call, a]) =>
    id(call) && isObj(a) && (a.did === 'on' || a.did === 'kept' || a.did === 'dismissed') &&
    Object.entries(a).every(([k, v]) => k === 'did' || (k === 'workflowId' && id(v))));
}

/**
 * `toolResult.automation` as a phone gets it (#5804). `draft` holds only what `workflow:create` takes from a phone, so it
 * is sent back as it came. A `change` is laid over the automation the phone reads with `automations:flow`
 * (`editedStep`, `replacedByStart`), unless its `updatedAt` is another by then, and sent as `workflow:update`.
 * `atComputer`: something in it was left out or hidden, so it is answered there. A paired computer gets neither.
 */
export type PhoneAutomationProposal =
  | {
    kind: 'new';
    /** When it was drafted (epoch ms). */
    at: number;
    draft: {
      name: string;
      steps: PhoneFlowStep[];
      triggers: PhoneFlowTrigger[];
      toolAccess?: WorkflowToolAccess | null;
      notify?: WorkflowNotify;
      [key: string]: unknown;
    };
    /** Why the chat's own model may not run it with nobody there: the person picks another. */
    refused?: string;
    atComputer?: true;
  }
  | {
    kind: 'change';
    at: number;
    workflowId: string;
    name: string;
    updatedAt: number | null;
    /** `AutomationChange` with hidden values marked. */
    patch: {
      steps?: Array<{ add: PhoneFlowStep } | { keep: string; set?: Partial<PhoneFlowStep>; unset?: string[] }>;
      triggers?: PhoneFlowTrigger[];
      [key: string]: unknown;
    };
    atComputer?: true;
  };

/** The policy as data, for the Rust gate. */
export function phoneAutomationsPolicy() {
  return {
    channels: [...PHONE_AUTOMATION_CHANNELS],
    keys: Object.fromEntries(Object.entries(PHONE_AUTOMATION_KEYS).map(([k, v]) => [k, [...v]])),
    limits: { ...PHONE_AUTOMATION_LIMITS },
  };
}

/** `automations:access`: `asked` while the question is open on the computer. */
export interface PhoneAutomationsAccess {
  allowed: boolean;
  asked: boolean;
}

/**
 * A value that stays on the computer because it holds a key or a password. The
 * phone sends the marker back unchanged and the computer puts the value back;
 * such a step's instruction, parameters and folder can't be changed from a phone.
 */
export interface PhoneHiddenValue {
  hidden: true;
  /** The address's host, for a webhook. */
  hint?: string;
}
type Shown<T> = T | PhoneHiddenValue;

export interface PhoneFlowStep {
  id: string;
  kind: string;
  name: Shown<string>;
  run: Shown<string>;
  with?: Shown<string>;
  args?: Shown<string>;
  cwd?: Shown<string>;
  params?: Record<string, Shown<string>>;
  allowedTools?: Shown<string[]>;
  [key: string]: unknown;
}

export interface PhoneFlowTrigger {
  id: string;
  kind: WorkflowTriggerKind;
  /** webhook: it has a secret, which is only ever shown on the computer. */
  hasSecret?: true;
  [key: string]: unknown;
}

/** One thing an automation is missing (`WorkflowNeed`): its name, never its value. `app` for a connector of `shapeApps`. */
export interface PhoneNeed {
  kind: 'connector' | 'hypergate' | 'model';
  label?: string;
  app?: string;
  /** It exists, and is not allowed to be used yet. */
  access?: true;
  stepIds: string[];
}

/** `automations:flow [workflowId]`: `null` when there is no such automation. */
export interface PhoneAutomationFlow {
  workflow: {
    id: string;
    name: string;
    enabled: boolean;
    category?: string;
    description?: string;
    steps: PhoneFlowStep[];
    triggers: PhoneFlowTrigger[];
    toolAccess?: WorkflowToolAccess | null;
    notify?: WorkflowNotify;
    runPolicy?: AutomationRunPolicy | null;
    needs?: PhoneNeed[];
    /** It kept failing and turned itself off. */
    autoPaused?: { at: number; failures: number; since: number };
    [key: string]: unknown;
  };
  /** Newest first. The first carries the whole output the computer kept. */
  runs: Array<{
    id: string;
    status: WorkflowRunStatus;
    startedAt: number;
    endedAt?: number;
    message?: string;
    /** Why it stopped, when that is something a person can act on in a known way. */
    reason?: { kind: WorkflowRunReason['kind']; need?: PhoneNeed };
    steps: Array<{ stepId: string; status: WorkflowStepStatus; attempt: number; startedAt: number; endedAt?: number; sessionId?: string; output?: string; error?: string }>;
    [key: string]: unknown;
  }>;
}

/** Why a phone cannot show all of what is asked, and so may not say yes: it holds what looks like a key, or it is too large. */
export type PhoneApprovalBlock = 'hidden' | 'size';

/** `automations:waiting`: a run that waits for a yes. */
export interface PhoneWaitingRun {
  runId: string;
  workflowId: string;
  /** The automation, and the step that asks. */
  name: string;
  step: string;
  /** Names this exact question: `workflow:answer` carries it back. */
  hash: string;
  /** All of it, unless `blocked` is `hidden`. */
  text: string;
  /** The text may be changed with the yes. */
  editable?: true;
  /** It asks again because a file changed. */
  changed?: true;
  askedAt: number;
  expiresAt: number;
  files: Array<{ name: string; size: number; blocked?: PhoneApprovalBlock }>;
  blocked?: PhoneApprovalBlock;
}

/** `workflow:answer [{ runId, hash, yes, text? }]`, as a phone hears it. */
export interface PhoneAnswerReply {
  ok: boolean;
  why?: 'answered' | 'expired' | 'changed';
}
