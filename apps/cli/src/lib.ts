import type { PluginClient } from './plugins.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { defaultUserDataDir, prepareUserDataRoot } from '@nekko-agent/profile/user-data';
import { startNekkod, type DaemonProcess } from './engine.js';
import { SETUP_HINT } from './setup.js';
import { VERSION } from './version.js';
import { brandEnv, CLI_LINK_FILE, isCliLink, IpcChannels, IpcEvents, unsupportedPlatformReason, type CliLink } from '@nekko-agent/shared';
import type {
  AppSettings,
  Session,
  SendOptions,
  AgentEvent,
  WorkspaceFolder,
  RemoteStatus,
  TrainingRun,
  NewTrainingRun,
  WorkflowEvent,
  WorkflowRun,
  WorkflowsSnapshot,
  ModelInfo,
  ProviderConfig,
  IndexStatus,
  SearchHit,
  AutomationTask,
  NewTask,
  InstalledSkillRecord,
  InstallTarget,
  MarketplaceSkill,
  UsageSummary,
  EngineStatus,
  LocalModel,
  GpuFit,
  CatalogModel,
  DownloadJob,
  NekkoApi,

  RuntimeStatus,
  StopResult,
  LoadParams,
  LoadResult,
  SessionSummary,
} from '@nekko-agent/shared';

/** The data dir for the in-process (local) client. NEKKO_DATA_DIR wins, then ~/.nekko/nekko-agent. */
export function dataDir(): string {
  return defaultUserDataDir();
}

/**
 * The address + token the installed app left for us, if it has.
 *
 * This is what makes a freshly installed CLI work with nothing exported: the
 * app writes the file whenever its server settings change (see the desktop
 * `cli-link` module). A file that says `enabled: false` is not a target, but
 * it is not nothing either, so it comes back and the caller can say the app
 * is not serving rather than quietly opening the data directory behind it.
 */
export function readCliLink(dir = dataDir()): CliLink | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, CLI_LINK_FILE), 'utf8'));
    return isCliLink(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Text from a model, a page or a chat's title as a terminal may show it:
 * without the control characters that start escape sequences, which can set the
 * clipboard, the window's title or rewrite lines already shown. One character
 * at a time, so a sequence split between two pieces of a reply is covered too.
 */
export function terminalText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/**
 * Where a client should point, and why. Flags beat env, env beats the link
 * file the app wrote, and with none of those there is no server: the CLI opens
 * the data directory itself.
 */
export function resolveTarget(opts: { url?: string; token?: string } = {}): {
  url?: string;
  token?: string;
  source: 'flag' | 'env' | 'app' | 'local';
} {
  if (opts.url) return { url: opts.url, token: opts.token ?? brandEnv('TOKEN'), source: 'flag' };
  const envUrl = brandEnv('URL');
  if (envUrl) return { url: envUrl, token: opts.token ?? brandEnv('TOKEN'), source: 'env' };
  const link = readCliLink();
  if (link?.enabled && appAlive(link.pid)) return { url: link.url, token: opts.token ?? link.token, source: 'app' };
  return { source: 'local' };
}

/**
 * Whether the engine that wrote the link is still running. Signal 0 checks for
 * a process without touching it; EPERM means it exists but is not ours to
 * signal, which still counts as alive. After a crash its pid can go to another
 * program and its port to another server, which must not be sent the token, so
 * the process has to be a Nekko one too. A link with no pid (an older app) is
 * trusted.
 */
function appAlive(pid: number | undefined): boolean {
  if (!pid) return true;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const name = processName(pid);
  return name === null || /nekko/i.test(name);
}

/** The name of a running process, or null where there is no quick way to ask (Windows). */
function processName(pid: number): string | null {
  try {
    if (process.platform === 'linux') return readFileSync(`/proc/${pid}/comm`, 'utf8').trim() || null;
    if (process.platform === 'darwin') return basename(execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim()) || null;
  } catch {
    /* gone meanwhile, or not allowed to look: the port decides */
  }
  return null;
}

/**
 * The subset of the host surface the CLI/MCP use, async so the same code drives
 * either an in-process host (local data dir) or a running server over HTTP+WS.
 */
export interface Client {
  /** A private engine on the data dir this process started (true), or a running server (false). */
  readonly isLocal?: boolean;
  ready(): Promise<void>;
  /** Let go of the connection, and stop the engine if this process started it. */
  close?(): Promise<void>;
  getSettings(): Promise<AppSettings>;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  listProviders(): Promise<ProviderConfig[]>;
  listModels(providerId: string): Promise<ModelInfo[]>;
  /**
   * Every chat without its transcript (`sessions:summaries`). Listing full
   * sessions loads every message of every chat, which on a long-used install
   * passes a gigabyte and overflows Node's longest string.
   */
  listSessionSummaries(): Promise<SessionSummary[]>;
  createSession(workspaceId?: string): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  getSession(id: string): Promise<Session | null>;
  listWorkspaces(): Promise<WorkspaceFolder[]>;
  addWorkspaceByPath(path: string): Promise<WorkspaceFolder[]>;
  removeWorkspace(id: string): Promise<WorkspaceFolder[]>;
  indexWorkspace(id: string): Promise<IndexStatus>;
  searchWorkspace(id: string, query: string): Promise<SearchHit[]>;
  listTasks(): Promise<AutomationTask[]>;
  createTask(task: NewTask): Promise<AutomationTask[]>;
  runTaskNow(id: string): Promise<void>;
  deleteTask(id: string): Promise<AutomationTask[]>;
  listInstalledSkills(): Promise<InstalledSkillRecord[]>;
  installSkill(
    skillId: string,
    target: InstallTarget,
    payload?: MarketplaceSkill,
  ): Promise<{ ok: boolean; message?: string; installed: InstalledSkillRecord[] }>;
  pluginsList: PluginClient['pluginsList'];
  pluginsInspect: PluginClient['pluginsInspect'];
  pluginsInstall: PluginClient['pluginsInstall'];
  pluginsInstallDev: PluginClient['pluginsInstallDev'];
  pluginsSetEnabled: PluginClient['pluginsSetEnabled'];
  pluginsRemove: PluginClient['pluginsRemove'];
  pluginsContributions: PluginClient['pluginsContributions'];
  pluginsLog: PluginClient['pluginsLog'];
  pluginsToolAccess: PluginClient['pluginsToolAccess'];
  pluginsSetToolAccess: PluginClient['pluginsSetToolAccess'];
  customizationsGet: PluginClient['customizationsGet'];
  customizationsUpdate: PluginClient['customizationsUpdate'];
  pluginsExportStyle: PluginClient['pluginsExportStyle'];
  pluginsValidate: PluginClient['pluginsValidate'];
  pluginsTemplate: PluginClient['pluginsTemplate'];
  pluginsClaudeCode: PluginClient['pluginsClaudeCode'];
  pluginsCatalog: PluginClient['pluginsCatalog'];
  pluginsCatalogInspect: PluginClient['pluginsCatalogInspect'];
  pluginsCatalogInstall: PluginClient['pluginsCatalogInstall'];
  pluginsInspectGit: PluginClient['pluginsInspectGit'];
  pluginsInstallGit: PluginClient['pluginsInstallGit'];
  pluginsSurfaces: PluginClient['pluginsSurfaces'];
  listTools(): Promise<Array<{ name: string; description: string }>>;
  usageSummary(): Promise<UsageSummary>;
  remoteStatus(): Promise<RemoteStatus>;
  enableRemote(relayUrl: string): Promise<RemoteStatus>;
  remotePairing(): Promise<import('@nekko-agent/shared').RemotePairing | null>;
  computerCode(): Promise<import('@nekko-agent/shared').PairingGrant>;
  remoteDevices(): Promise<import('@nekko-agent/shared').RemoteDevice[]>;
  revokeDevice(id: string): Promise<import('@nekko-agent/shared').RemoteDevice[]>;
  sendChat(opts: SendOptions): Promise<void>;
  abortChat(sessionId: string): Promise<void>;
  approveTool(sessionId: string, callId: string, approved: boolean): Promise<void>;
  onAgentEvent(cb: (e: AgentEvent) => void): () => void;
  setSessionOptions(id: string, patch: Partial<Pick<Session, 'mode' | 'disabledTools' | 'title' | 'incognito' | 'executionMode' | 'gitIsolation'>>): Promise<void>;
  listTrainingRuns(): Promise<TrainingRun[]>;
  createTrainingRun(input: NewTrainingRun): Promise<TrainingRun>;
  startTrainingRun(id: string): Promise<TrainingRun[]>;
  stopTrainingRun(id: string): Promise<TrainingRun[]>;
  addTrainingHint(id: string, text: string): Promise<TrainingRun[]>;
  listWorkflows(): Promise<WorkflowsSnapshot>;
  runWorkflow(id: string): Promise<WorkflowRun | undefined>;
  dispatchWorkflowEvent(event: WorkflowEvent): Promise<WorkflowRun[]>;
  // Local models: the built-in engine (library, catalog, downloads) and any
  // local runtime provider (start, stop, load, unload).
  engineStatus(): Promise<EngineStatus>;
  /** Download the engine build this computer should use. */
  engineInstall(): Promise<{ ok: boolean; message: string; jobId?: string }>;
  machineRecommendations(): Promise<import('@nekko-agent/shared').Recommendations>;
  telemetryStatus(): Promise<{ enabled: boolean; supportCode?: string | null }>;
  /** Send the reports waiting in the engine now, not at its next minute. */
  sendReports(runningSeconds: number): Promise<void>;
  engineModels(): Promise<Array<LocalModel & { loaded: boolean; gpuFit?: GpuFit }>>;
  engineCatalog(query?: string): Promise<CatalogModel[]>;
  engineCatalogModel(id: string): Promise<CatalogModel | null>;
  engineDownloadModel: NekkoApi['engineDownloadModel'];
  engineDownloads(): Promise<DownloadJob[]>;
  engineCancelDownload(id: string): Promise<void>;
  engineDeleteModel(id: string, confirmedPath?: string): Promise<{ ok: boolean; message: string }>;
  runtimeStatus(providerId: string): Promise<RuntimeStatus | null>;
  runtimeStart(providerId: string): Promise<RuntimeStatus | { error: string }>;
  runtimeStop(providerId: string, force?: boolean): Promise<StopResult>;
  runtimeLoad(providerId: string, modelId: string, params: LoadParams): Promise<LoadResult>;
  unloadModel(providerId: string, modelId: string): Promise<{ ok: boolean; message?: string }>;
}

const REPORTS_WAIT_MS = 2000;

/** Wait for `work` at most `ms`; how it ends does not matter. */
async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => undefined), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/**
 * The local engine: a private nekkod on the data dir, with no TS backend,
 * driven over the same HTTP wire as a running app (`httpClient`). Started on first use and stopped by `close()`
 * (or when this process exits: nekkod reads our end of its stdin closing as
 * its shutdown signal). `longLived` is the MCP server, which may bring the
 * model server up as the app would; a one-shot command must not.
 */
function engineClient(longLived = false, profile?: string | null): Client {
  // A remote client (--url) still works on an unsupported platform; a local engine does not.
  const unsupported = unsupportedPlatformReason(process.platform, process.arch);
  if (unsupported) throw new Error(unsupported);
  const dir = prepareUserDataRoot();
  const script = process.argv[1];
  let started: Promise<{ daemon: DaemonProcess; client: Client }> | null = null;
  const since = Date.now();
  const start = () =>
    (started ??= startNekkod({
      here: dirname(script),
      dataDir: dir,
      autoStartEngine: longLived,
      signIn: true,
      version: VERSION,
      edition: 'cli',
      // A person reading an answer does not need the engine's log around it.
      quiet: !longLived && Boolean(process.stderr.isTTY),
      // A one-shot command fails rather than waiting on a restart loop; the MCP server keeps its engine.
      restart: longLived,
      log: (line) => console.error(line),
    }).then(async ({ daemon }) => {
      const { port, token } = await daemon.endpoint();
      return { daemon, client: httpClient(`http://127.0.0.1:${port}`, token, profile) };
    }));
  const unsubscribers = new Set<() => void>();
  const target: Partial<Client> = {
    isLocal: true,
    ready: () => start().then(({ client }) => client.ready()),
    onAgentEvent: (cb) => {
      let off: (() => void) | null = null;
      let cancelled = false;
      void start().then(({ client }) => {
        if (!cancelled) off = client.onAgentEvent(cb);
      });
      const unsubscribe = () => {
        cancelled = true;
        off?.();
        unsubscribers.delete(unsubscribe);
      };
      unsubscribers.add(unsubscribe);
      return unsubscribe;
    },
    close: async () => {
      for (const off of [...unsubscribers]) off();
      if (!started) return;
      const { daemon, client } = await started.catch(() => ({ daemon: null, client: null }));
      // The engine sends reports once a minute, longer than most commands run. A slow network never holds one up.
      if (client) await within(REPORTS_WAIT_MS, client.sendReports(Math.round((Date.now() - since) / 1000)));
      await client?.close?.();
      await daemon?.stop();
    },
  };
  return new Proxy(target as Client, {
    get(t, name: string | symbol) {
      if (name in t) return (t as unknown as Record<string | symbol, unknown>)[name];
      if (typeof name !== 'string' || name === 'then') return undefined;
      return (...args: unknown[]) =>
        start().then(({ client }) => (client as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args));
    },
  });
}

/**
 * What every call says about who is calling: the CLI, bound to one profile
 * (spec/platform/profiles.md, "Enforcement" 7). On the daemon's own wire (a
 * private engine) the CLI acts in `profile` (a name or id), else in the
 * profile active when it calls. Through the app's API server the token decides
 * the profile, and naming another one is refused.
 *
 * `null` is the person at this computer instead (`computer serve`, which pairs
 * other devices and so needs every profile): no binding is sent.
 */
export function callerHeaders(profile?: string | null): Record<string, string> {
  if (profile === null) return {};
  return { 'X-Nekko-Caller': 'cli', ...(profile ? { 'X-Nekko-Profile': profile } : {}) };
}

/**
 * Remote access's state for a status summary, or `null` where this caller may
 * not see it: remote access hands out every profile, so the daemon answers a
 * CLI bound to one profile "only available in the app" (routes/inventory.rs).
 * Any other failure still fails.
 */
export async function remoteStatusIfShown(client: Pick<Client, 'remoteStatus'>): Promise<RemoteStatus | null> {
  try {
    return await client.remoteStatus();
  } catch (e) {
    if (/only available in the app/.test(e instanceof Error ? e.message : String(e))) return null;
    throw e;
  }
}

/** The events socket's address: the same caller, as query parameters (a socket sets no headers). */
export function eventsUrl(base: string, token?: string, profile?: string | null): string {
  const query = new URLSearchParams(profile === null ? {} : { caller: 'cli' });
  if (token) query.set('token', token);
  if (profile) query.set('profile', profile);
  return `${base.replace(/^http/, 'ws')}/api/events?${query.toString()}`;
}

/**
 * Channels the server answers only when a chat turn is over: `chat:send`
 * waits on the turn's whole chain, minutes to hours on a local model.
 */
const TURN_LONG_CHANNELS = new Set(['chat:send']);

/** A transport failure: the request got no HTTP answer, so the server's side of it is unknown. */
export class TransportError extends Error {}

/**
 * POST with no client-side timeout. Node's `fetch` (undici) drops a request
 * whose response headers take over 300 s ("fetch failed"), which a long local
 * turn always does (#4769). How long a turn may run is the caller's choice
 * (`runChat`'s `timeoutMs`, which stops the turn), never the transport's.
 */
export function postWithoutTimeout(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const https = target.protocol === 'https:';
    const send = https ? httpsRequest : httpRequest;
    // A private agent: the global one gives its sockets a 5 s timeout.
    const agent = https ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false });
    const req = send(
      target,
      { method: 'POST', agent, headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status, text });
        });
        res.on('error', (e) => reject(new TransportError(e.message)));
      },
    );
    req.setTimeout(0);
    req.on('error', (e) => reject(new TransportError(`Lost the connection to Nekko Agent at ${target.origin}: ${e.message}`)));
    req.end(body);
  });
}

/** Remote client over a running server's HTTP (`POST /api/:channel`) + WS events. */
function httpClient(url: string, token?: string, profile?: string | null): Client {
  const base = url.replace(/\/$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...callerHeaders(profile),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const post = async (channel: string, body: string) => {
    if (TURN_LONG_CHANNELS.has(channel)) return postWithoutTimeout(`${base}/api/${channel}`, headers, body);
    let res: Response;
    try {
      res = await fetch(`${base}/api/${channel}`, { method: 'POST', headers, body });
    } catch (e) {
      throw new TransportError((e as Error).message);
    }
    return { ok: res.ok, status: res.status, text: await res.text() };
  };
  const call = async (channel: string, ...args: unknown[]) => {
    const res = await post(channel, JSON.stringify({ args }));
    const t = res.text;
    if (!res.ok) {
      let error: unknown;
      try {
        error = (JSON.parse(t) as { error?: unknown })?.error;
      } catch {
        /* not JSON */
      }
      // The engine's own message is what the user needs (an in-process host threw it as is);
      // the status stays for the ones that mean "cannot reach" (exitCodeForError).
      if (typeof error === 'string' && error && ![401, 403, 404].includes(res.status)) throw new Error(error);
      throw new Error(`${channel}: HTTP ${res.status}${typeof error === 'string' && error ? ` (${error})` : ''}`);
    }
    return t ? JSON.parse(t) : null;
  };

  const cbs = new Set<(e: AgentEvent) => void>();
  let ws: WebSocket | null = null;
  let openP: Promise<void> | null = null;
  const connect = () => {
    if (openP) return openP;
    const wsUrl = eventsUrl(base, token, profile);
    ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      try {
        const { channel, payload } = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        if (channel === IpcEvents.agentEvent) cbs.forEach((cb) => cb(payload));
      } catch {
        /* ignore */
      }
    };
    openP = new Promise<void>((resolve, reject) => {
      ws!.onopen = () => resolve();
      ws!.onerror = () => reject(new Error(`Cannot reach Nekko Agent server at ${base}`));
    });
    return openP;
  };

  return {
    ready: () => connect(),
    close: async () => {
      ws?.close();
      ws = null;
      openP = null;
    },
    getSettings: () => call('settings:get'),
    updateSettings: (patch) => call('settings:update', patch),
    listProviders: () => call('providers:list'),
    listModels: (id) => call('models:list', id),
    listSessionSummaries: () => call('sessions:summaries'),
    createSession: (w) => call('session:create', w),
    deleteSession: (id) => call('session:delete', id).then(() => undefined),
    getSession: (id) => call('session:get', id),
    listWorkspaces: () => call('workspace:list'),
    addWorkspaceByPath: (path) => call('workspace:addByPath', path),
    removeWorkspace: (id) => call('workspace:remove', id),
    indexWorkspace: (id) => call('workspace:index', id),
    searchWorkspace: (id, query) => call('workspace:search', id, query),
    listTasks: () => call('tasks:list'),
    createTask: (task) => call('task:create', task),
    runTaskNow: (id) => call('task:runNow', id),
    deleteTask: (id) => call('task:delete', id),
    listInstalledSkills: () => call('skills:installed'),
    installSkill: (id, target, payload) => call('skill:install', id, target, payload),
    pluginsList: () => call('plugins:list'),
    pluginsInspect: (pkg) => call('plugins:inspect', pkg),
    pluginsInstall: (pkg, approve) => call('plugins:install', pkg, approve),
    pluginsInstallDev: (pkg, approve) => call('plugins:installDev', pkg, approve),
    pluginsSetEnabled: (id, enabled) => call('plugins:setEnabled', id, enabled),
    pluginsRemove: (id) => call('plugins:remove', id),
    pluginsContributions: () => call('plugins:contributions'),
    pluginsLog: (limit) => call('plugins:log', limit),
    pluginsToolAccess: (id) => call('plugins:toolAccess', id),
    pluginsSetToolAccess: (id, access) => call('plugins:setToolAccess', id, access),
    customizationsGet: () => call('customizations:get'),
    customizationsUpdate: (patch) => call('customizations:update', patch),
    pluginsExportStyle: (opts) => call('plugins:exportStyle', opts),
    pluginsValidate: (pkg) => call('plugins:validate', pkg),
    pluginsTemplate: (kind, opts) => call('plugins:template', kind, opts),
    pluginsClaudeCode: () => call('plugins:claudeCode'),
    pluginsCatalog: (refresh) => call('plugins:catalog', refresh ?? false),
    pluginsCatalogInspect: (id) => call('plugins:catalogInspect', id),
    pluginsCatalogInstall: (id, approve) => call('plugins:catalogInstall', id, approve),
    pluginsInspectGit: (url, ref) => call('plugins:inspectGit', { url, ...(ref ? { ref } : {}) }),
    pluginsInstallGit: (url, ref, approve) => call('plugins:installGit', { url, ...(ref ? { ref } : {}) }, approve),
    pluginsSurfaces: () => call('plugins:surfaces'),
    listTools: () => call('tools:list'),
    usageSummary: () => call('usage:summary'),
    remoteStatus: () => call('remote:status'),
    enableRemote: (relayUrl) => call('remote:enable', relayUrl),
    remotePairing: () => call('remote:pairing'),
    computerCode: () => call('remote:pairComputer'),
    remoteDevices: () => call('remote:devices'),
    revokeDevice: (id) => call('remote:revoke', id),
    sendChat: (o) => call('chat:send', o),
    abortChat: (id) => call('chat:abort', id),
    approveTool: (s, c, a) => call('tool:approve', s, c, a),
    onAgentEvent: (cb) => {
      cbs.add(cb);
      void connect();
      return () => cbs.delete(cb);
    },
    setSessionOptions: (i, p) => call('session:setOptions', i, p).then(() => undefined),
    listTrainingRuns: () => call('training:list'),
    createTrainingRun: (input) => call('training:create', input),
    startTrainingRun: (id) => call('training:start', id),
    stopTrainingRun: (id) => call('training:stop', id),
    addTrainingHint: (id, text) => call('training:hint', id, text),
    listWorkflows: () => call('workflows:list'),
    runWorkflow: (id) => call('workflow:run', id),
    dispatchWorkflowEvent: (event) => call('workflow:event', event),
    engineStatus: () => call(IpcChannels.engineStatus),
    engineInstall: () => call(IpcChannels.engineInstall),
    machineRecommendations: () => call(IpcChannels.machineRecommendations),
    telemetryStatus: () => call(IpcChannels.telemetryStatus),
    sendReports: (seconds) => call(IpcChannels.telemetryCapture, 'app_closed', { running_seconds: seconds }).then(() => undefined),
    engineModels: () => call(IpcChannels.engineModels),
    engineCatalog: (query) => call(IpcChannels.engineCatalog, query),
    engineCatalogModel: (id) => call(IpcChannels.engineCatalogModel, id),
    engineDownloadModel: (id, quant, choice) => call(IpcChannels.engineDownloadModel, id, quant, choice),
    engineDownloads: () => call(IpcChannels.engineDownloads),
    engineCancelDownload: (id) => call(IpcChannels.engineCancelDownload, id).then(() => undefined),
    engineDeleteModel: (id, confirmedPath) => call(IpcChannels.engineDeleteModel, id, confirmedPath),
    runtimeStatus: (id) => call(IpcChannels.runtimeStatus, id),
    runtimeStart: (id) => call(IpcChannels.runtimeStart, id),
    runtimeStop: (id, force) => call(IpcChannels.runtimeStop, id, force),
    runtimeLoad: (id, model, params) => call(IpcChannels.runtimeLoad, id, model, params),
    unloadModel: (id, model) => call(IpcChannels.modelUnload, id, model),
  };
}

/**
 * Build a client: `--url`, else NEKKO_URL, else the running app's link file,
 * else a private engine (nekkod) on the local data directory. `profile`
 * (`--profile`, else NEKKO_PROFILE) is the profile it acts in; `person`
 * is the person at this computer, bound to no profile (`computer serve`).
 */
export function getClient(
  opts: { url?: string; token?: string; longLived?: boolean; profile?: string; person?: boolean } = {},
): Client {
  const target = resolveTarget(opts);
  const profile = opts.person ? null : opts.profile || brandEnv('PROFILE') || undefined;
  return target.url ? httpClient(target.url, target.token, profile) : engineClient(opts.longLived, profile);
}

/** Resolve provider + model from flags, the session, then saved defaults. */
export function resolveModel(
  settings: AppSettings,
  opts: { provider?: string; model?: string; sessionProvider?: string; sessionModel?: string },
): { providerId: string; modelId: string } {
  const providerId = opts.provider || opts.sessionProvider || settings.defaultProviderId || settings.providers[0]?.id;
  const modelId = opts.model || opts.sessionModel || settings.defaultModelId;
  if (!providerId) throw new Error('No provider configured. Add one in the app, or pass --provider.');
  if (!modelId) throw new Error(`No model selected. ${SETUP_HINT}, pass --model, or set a default in the app.`);
  return { providerId, modelId };
}

/**
 * How long a stopped turn has to report its end before the chat is left in
 * the policy it ran under rather than handed back its own mode.
 */
export const RESTORE_GRACE_MS = 30_000;

/**
 * Run one chat turn to completion, streaming text and structured events.
 *
 * The chat runs under `approve` for the turn. The daemon reads a chat's mode
 * on every approval, so the chat's own mode comes back (`restoreMode`, the
 * default) only once the turn is over: a `done` event, or `chat:send`
 * answering. A call that ends while the turn may still run
 * (timeout, `signal`, a lost connection, a failed approval prompt) stops the
 * turn and restores the mode when the turn reports its end; one that never
 * does is left under `approve`, never widened mid-turn (#4770).
 * `restoreMode: false` keeps `approve` as the chat's mode: a chat made for
 * this call is the caller's.
 */
export async function runChat(
  client: Client,
  args: {
    sessionId: string;
    providerId: string;
    modelId: string;
    text: string;
    approve?: ApprovalPolicy;
    timeoutMs?: number;
    restoreMode?: boolean;
    signal?: AbortSignal;
    onText?: (s: string) => void;
    onEvent?: (event: ChatOutputEvent) => void;
  },
): Promise<ChatRunResult> {
  const policy = args.approve ?? approvalPolicy();
  const session = await client.getSession(args.sessionId);
  if (!session) throw new Error(`Session ${args.sessionId} not found`);
  const originalMode = session.mode;
  const restoreMode = args.restoreMode !== false;
  let restoring: Promise<void> | null = null;
  const restore = () =>
    (restoring ??= restoreMode ? client.setSessionOptions(args.sessionId, { mode: originalMode }) : Promise.resolve());
  args.signal?.throwIfAborted();
  await client.setSessionOptions(args.sessionId, { mode: policy });
  try {
    await client.ready();
    args.signal?.throwIfAborted();
  } catch (error) {
    // Nothing was sent: no turn runs under the policy.
    await restore();
    throw error;
  }
  return new Promise((resolve, reject) => {
    let out = '';
    const toolCalls: ChatToolCall[] = [];
    const blocked: BlockedEntry[] = [];
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let turnOver = false;
    let listening = true;
    const stopListening = () => {
      if (!listening) return;
      listening = false;
      if (grace) clearTimeout(grace);
      args.signal?.removeEventListener('abort', onAbort);
      off();
    };
    /** The daemon says the turn is over: now the chat's own mode may come back. */
    const ended = () => {
      if (turnOver) return;
      turnOver = true;
      if (!settled) return;
      stopListening();
      void restore().catch(() => {});
    };
    const settle = async (outcome: () => void, onFailure: (error: unknown) => void, stop = true) => {
      if (timer) clearTimeout(timer);
      if (turnOver) {
        stopListening();
        try {
          await restore();
        } catch (error) {
          onFailure(error);
          return;
        }
        outcome();
        return;
      }
      // The turn may still be running: stop it (unless it reported its own
      // error), answer now, and restore when chat:send or a `done` says it is
      // over (or never, after the grace).
      if (stop) {
        void Promise.resolve()
          .then(() => client.abortChat(args.sessionId))
          .catch(() => {});
      }
      grace = setTimeout(stopListening, RESTORE_GRACE_MS);
      grace.unref?.();
      outcome();
    };
    const finish = (result: ChatRunResult) => {
      if (settled) return;
      settled = true;
      void settle(() => resolve(result), reject);
    };
    const fail = (error: unknown, stop = true) => {
      if (settled) return;
      settled = true;
      void settle(() => reject(error), () => reject(error), stop);
    };
    const onAbort = () => fail(args.signal?.reason ?? new Error('Chat cancelled'));
    const off = client.onAgentEvent((e) => {
      if (e.sessionId !== args.sessionId) return;
      // An `error` can be followed by a retry in the same chain; only `done`
      // (or chat:send answering) says the turn is over.
      if (e.type === 'done') ended();
      if (settled) {
        // Nobody is waiting on a stopped turn: never let it run what it asks about.
        if (e.type === 'tool_approval_required' && policy !== 'yolo') void client.approveTool(e.sessionId, e.call.id, false);
        return;
      }
      switch (e.type) {
        case 'text':
          out += e.delta;
          args.onText?.(e.delta);
          args.onEvent?.({ type: 'text', delta: e.delta });
          break;
        case 'tool_call':
          toolCalls.push({ id: e.call.id, name: e.call.name, input: e.call.input });
          args.onEvent?.({ type: 'tool_call', call: { name: e.call.name, input: e.call.input } });
          break;
        case 'tool_result':
          {
            const call = toolCalls.find((item) => item.id === e.result.toolCallId);
            if (call) {
              call.ok = !e.result.isError;
              if (e.result.isError) call.error = e.result.output;
            }
          }
          args.onEvent?.({
            type: 'tool_result',
            toolCallId: e.result.toolCallId,
            ok: !e.result.isError,
            output: e.result.output,
          });
          break;
        case 'tool_approval_required':
          {
            const entry: BlockedEntry = {
              ruleLabels: e.reason ? [e.reason] : [],
              command: typeof e.call.input.command === 'string' ? e.call.input.command : undefined,
              severity: e.severity,
              reason: e.reason,
            };
            if (policy === 'guardrails') {
              blocked.push(entry);
              args.onEvent?.({ type: 'blocked', ...entry });
              void client.approveTool(e.sessionId, e.call.id, false);
            } else if (policy === 'yolo') {
              void client.approveTool(e.sessionId, e.call.id, true);
            } else {
              void askApproval(e.call.name, e.call.input)
                .then((approved) => client.approveTool(e.sessionId, e.call.id, approved))
                .catch(fail);
            }
          }
          break;
        case 'usage':
          usage = { inputTokens: e.inputTokens, outputTokens: e.outputTokens };
          break;
        case 'done':
          args.onEvent?.({ type: 'done' });
          finish({ text: out, toolCalls, blocked, durationMs: Date.now() - started, usage });
          break;
        case 'error':
          args.onEvent?.({ type: 'error', message: e.message });
          // The turn reported its own end: nothing to stop.
          fail(new Error(e.message), false);
          break;
      }
    });
    args.signal?.addEventListener('abort', onAbort, { once: true });
    client
      .sendChat({ sessionId: args.sessionId, providerId: args.providerId, modelId: args.modelId, text: args.text })
      .then(
        // `chat:send` answers once the turn's chain is done.
        () => ended(),
        (err) => {
          // An HTTP answer (a refusal) means the server is done with it; a
          // lost connection says nothing about the turn, which may run on.
          if (!(err instanceof TransportError)) ended();
          fail(err);
        },
      );
    const timeoutMs = args.timeoutMs;
    if (timeoutMs) {
      timer = setTimeout(() => fail(new Error(`Chat timed out after ${timeoutMs / 1000} seconds`)), timeoutMs);
    }
  });
}

export type ApprovalPolicy = 'guardrails' | 'yolo' | 'ask';
export type ChatToolCall = {
  id?: string;
  name: string;
  input: Record<string, unknown>;
  ok?: boolean;
  error?: string;
};
export type BlockedEntry = {
  ruleLabels: string[];
  command?: string;
  severity: 'low' | 'medium' | 'high';
  reason: string;
};
export type ChatOutputEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: { name: string; input: Record<string, unknown> } }
  | { type: 'tool_result'; toolCallId: string; ok: boolean; output: string }
  | ({ type: 'blocked' } & BlockedEntry)
  | { type: 'done' }
  | { type: 'error'; message: string };
export interface ChatRunResult {
  text: string;
  toolCalls: ChatToolCall[];
  blocked: BlockedEntry[];
  durationMs: number;
  usage?: { inputTokens: number; outputTokens: number };
}

export function approvalPolicy(value = brandEnv('APPROVE')): ApprovalPolicy {
  if (!value) return 'guardrails';
  if (value === 'guardrails' || value === 'yolo' || value === 'ask') return value;
  throw new Error(`Invalid approval policy "${value}". Use guardrails, yolo, or ask.`);
}

async function askApproval(name: string, input: Record<string, unknown>): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('Approval policy "ask" requires an interactive TTY.');
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`Approve ${name} ${JSON.stringify(input)}? [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
