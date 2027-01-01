import { stoppedReason } from '../engine/catalogLabel.js';
import { create } from 'zustand';
import type {
  CatalogModel,
  DownloadJob,
  LocalModel,
  ModelFolderStatus,
  ProviderConfig,
  RecommendationTask,
  RecommendedOption,
  Recommendations,
} from '@nekko-agent/shared';
import { MODEL_FOLDER_PROVIDERS } from '@nekko-agent/shared';
import { formatBytes } from '../runtimes/verdict.js';
import { providerMarkKind } from '../providers/ProviderMark.js';
import type { ProviderSetupKind } from '../providers/providerPresets.js';
import { groupDownloads, isActive, type DownloadGroup } from '../engine/downloadGroups.js';
import { matchesDownload } from '../engine/downloadActionState.js';

/**
 * What the two model steps, the setting-up step and the ready step share: what
 * was picked, what this machine can run, and what each row is doing. The steps
 * are separate components (the flow owns when they show), so what was picked
 * lives here rather than in any one of them.
 */

const GIB = 1024 ** 3;

/**
 * A modest machine, from the engine's own recommendation data
 * (`machine:recommendations`), no numbers of ours except one budget floor:
 *
 * 1. models would run from system RAM (`budget.placement === 'cpu'`): no usable
 *    GPU, so replies are slow however much RAM there is, or
 * 2. what a model may use is under 6 GiB (`MODEST_BUDGET_BYTES`): below what an
 *    8B model at 4 bits needs with room for a conversation (an 8 GB GPU's budget
 *    is about 7 GiB, so it is not modest), or
 * 3. the engine says the everyday-help pick is slower than that task's target
 *    (`belowTargetSpeed`): the machine's own verdict.
 */
export const MODEST_BUDGET_BYTES = 6 * GIB;

export function isModestMachine(recs: Pick<Recommendations, 'budget' | 'tasks'> | null | undefined): boolean {
  if (!recs) return false;
  const chat = recs.tasks.find((t) => t.task === 'chat');
  return recs.budget.placement === 'cpu' || recs.budget.bytes < MODEST_BUDGET_BYTES || !!chat?.belowTargetSpeed;
}

/** "NVIDIA GeForce RTX 4060"; with models running from RAM, "Intel Iris Xe, 16 GB" or "16 GB computer" when there is no GPU to name. */
export function hardwareLabel(recs: Pick<Recommendations, 'hardware' | 'budget'>): string {
  const gb = `${Math.round(recs.hardware.memoryBytes / GIB)} GB`;
  if (recs.budget.placement === 'cpu') return recs.hardware.device ? `${recs.hardware.device}, ${gb}` : `${gb} computer`;
  return recs.hardware.device ?? 'computer';
}

/** The uses setup asks about, and which of the engine's tasks answer each (design v8 `USES`). */
export const USE_TASKS: Record<string, RecommendationTask[]> = {
  code: ['code'],
  design: ['vision', 'chat'],
  writing: ['chat'],
  research: ['chat'],
  work: ['chat'],
  learn: ['chat'],
  fun: ['chat'],
  explore: ['chat'],
};

/** The tasks the chosen uses need; with no answer yet (build 1 saves the uses), everyday help. */
export function tasksForUses(uses: readonly string[] | undefined): Set<RecommendationTask> {
  const out = new Set<RecommendationTask>();
  for (const u of uses?.length ? uses : ['explore']) for (const t of USE_TASKS[u] ?? ['chat']) out.add(t);
  return out;
}

const TASK_JOB: Partial<Record<RecommendationTask, string>> = { chat: 'Everyday help', code: 'Writing code', vision: 'Reads images' };
const SHOWN_TASKS: RecommendationTask[] = ['chat', 'code', 'vision'];

/** A model to download: from the machine's picks or from a search. */
export interface LocalPick {
  /** `repo:label`, stable across renders. */
  key: string;
  repo: string;
  /** The label `engineDownloadModel(repo, label)` takes. */
  quant: string;
  name: string;
  /** What it is for ("Everyday help"), or "From your search". */
  job: string;
  bytes: number;
  /** The fit in words. */
  fit: string;
  tight: boolean;
  /** Replies per second, with its `~` when estimated. */
  speed?: string;
  forYou: boolean;
  /** Where the files land, to tell when the library already has the model. */
  files: string[];
}

export const pickKey = (repo: string, quant: string) => `${repo}:${quant}`;

function fitWords(o: RecommendedOption, slow: boolean): { fit: string; tight: boolean } {
  if (slow) return { fit: 'Runs, a little slowly', tight: true };
  return o.fit === 'fits' ? { fit: 'Runs well', tight: false } : { fit: 'Fits, little room to spare', tight: true };
}

function speedWords(o: RecommendedOption): string | undefined {
  const s = o.speed;
  if (!s) return undefined;
  const n = Math.round(s.averageTokensPerSecond ?? s.tokensPerSecond);
  return s.basis === 'measuredHere' || s.basis === 'measured' ? `${n} tok/s` : `~${n} tok/s`;
}

/**
 * The engine's picks for chat, code and vision, one row per model (the same
 * model picked for two jobs is one row naming both), the ones for the chosen
 * uses first and badged "For you".
 */
export function localPicks(recs: Recommendations, uses?: readonly string[]): LocalPick[] {
  const wanted = tasksForUses(uses);
  const rows = new Map<string, LocalPick>();
  for (const task of SHOWN_TASKS) {
    const t = recs.tasks.find((x) => x.task === task);
    const o = t?.pick;
    if (!t || !o || o.fit === 'tooBig') continue;
    const key = pickKey(o.repo, o.downloadLabel);
    const job = TASK_JOB[task]!;
    const existing = rows.get(key);
    if (existing) {
      // One model for two jobs: the row names both, and claims what holds for both (the vision
      // pick can bring its image-reading file, and code can be slower than chat).
      existing.job = `${existing.job}, ${job.toLowerCase()}`;
      existing.forYou ||= wanted.has(task);
      existing.files = [...new Set([...existing.files, ...o.files])];
      existing.bytes = Math.max(existing.bytes, o.downloadBytes);
      const worse = fitWords(o, t.belowTargetSpeed);
      if (worse.tight && !existing.tight) Object.assign(existing, worse);
      continue;
    }
    const { fit, tight } = fitWords(o, t.belowTargetSpeed);
    rows.set(key, { key, repo: o.repo, quant: o.downloadLabel, name: o.name, job, bytes: o.downloadBytes, fit, tight, speed: speedWords(o), forYou: wanted.has(task), files: o.files });
  }
  return [...rows.values()].sort((a, b) => Number(b.forYou) - Number(a.forYou));
}

/**
 * A search hit as a pick, at the build the catalog marks best-balanced (Q4_K_M
 * when it has one), with a fit from its size against the engine's budget: no
 * speed is claimed. Too big when the file plus about a quarter for the context
 * does not fit what a model may use.
 */
export function searchPick(m: CatalogModel, budgetBytes: number): (LocalPick & { fits: boolean }) | null {
  const q = m.quants.find((x) => /^Q4_K_M$/i.test(x.label)) ?? m.quants.find((x) => x.sizeBytes) ?? m.quants[0];
  if (!q) return null;
  const bytes = q.sizeBytes ?? 0;
  const need = bytes * 1.25;
  const fits = !bytes || need <= budgetBytes;
  const tight = fits && need > budgetBytes * 0.8;
  return {
    key: pickKey(m.id, q.label),
    repo: m.id,
    quant: q.label,
    name: m.name,
    job: 'From your search',
    bytes,
    fit: !fits ? 'Too big for this computer' : tight ? 'Tight: slower replies' : 'Runs well',
    tight,
    forYou: false,
    files: [q.file],
    fits,
  };
}

/** One model another app already keeps on this computer. */
export interface FoundModel {
  id: string;
  name: string;
  /** "Ollama", "LM Studio": the app whose folder it is in. */
  app: string;
  /** The folder's provider id, to group by. */
  provider: string;
  sizeBytes: number;
}

/** A model server already running here (Ollama, LM Studio, vLLM), found by probing localhost. */
export interface FoundServer {
  id: string;
  label: string;
  baseUrl: string;
  config: ProviderConfig;
}

/**
 * What the library found in other apps' folders. Our own folder is not "found":
 * those are models this app downloaded. Embedding, speech, picture and draft
 * files are not chat models and are left out, as are files that would not read.
 */
export function foundModels(models: LocalModel[], folders: ModelFolderStatus[]): FoundModel[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: FoundModel[] = [];
  for (const m of models) {
    if (!m.folderId || m.folderId === 'primary') continue;
    if (m.readable === false) continue;
    if (m.modality && m.modality !== 'chat' && m.modality !== 'vision') continue;
    const folder = byId.get(m.folderId);
    if (folder && !folder.enabled) continue;
    const provider = folder?.provider ?? 'folder';
    const app = folder?.provider ? MODEL_FOLDER_PROVIDERS[folder.provider]?.label ?? 'Another app' : 'Another folder';
    out.push({ id: m.id, name: m.name, app, provider, sizeBytes: m.sizeBytes });
  }
  return out;
}

export function groupFound(found: FoundModel[]): Array<{ provider: string; app: string; models: FoundModel[] }> {
  const groups = new Map<string, { provider: string; app: string; models: FoundModel[] }>();
  for (const m of found) {
    const g = groups.get(m.provider) ?? { provider: m.provider, app: m.app, models: [] };
    g.models.push(m);
    groups.set(m.provider, g);
  }
  return [...groups.values()];
}

/** The apps named in one line: "Ollama and LM Studio", "Ollama, LM Studio and Jan". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// ----- cloud -----

export type CloudHow = 'plan' | 'key' | 'acct';

export interface CloudOption {
  id: ProviderSetupKind;
  name: string;
  sub: string;
  how: CloudHow;
  /** Where a plan signs in, or the shape of a key. */
  site?: string;
  /** Whether a saved provider is this one. */
  matches: (p: ProviderConfig) => boolean;
}

/** Every provider the Models page offers, as the cloud step lists them. */
export const CLOUD_OPTIONS: CloudOption[] = [
  { id: 'claude-code', name: 'Claude plan', sub: 'Pro, Max or Team', how: 'plan', site: 'claude.ai', matches: (p) => p.enabled !== false && p.kind === 'claude-code' && (!p.account || !!p.account.email) },
  { id: 'chatgpt', name: 'ChatGPT plan', sub: 'Plus, Pro or Business', how: 'plan', site: 'chatgpt.com', matches: (p) => p.enabled !== false && p.kind === 'chatgpt' },
  { id: 'anthropic', name: 'Claude API', sub: 'Anthropic API key', how: 'key', matches: (p) => p.enabled !== false && p.kind === 'anthropic' },
  { id: 'openai', name: 'OpenAI', sub: 'OpenAI API key', how: 'key', matches: (p) => p.enabled !== false && p.kind === 'openai' },
  { id: 'gemini', name: 'Google Gemini', sub: 'AI Studio API key', how: 'key', matches: (p) => p.enabled !== false && p.kind === 'openai-compat' && providerMarkKind(p) === 'gemini' },
  { id: 'openrouter', name: 'OpenRouter', sub: 'Hundreds of models, one key', how: 'key', matches: (p) => p.enabled !== false && p.kind === 'openrouter' },
  { id: 'ollama-cloud', name: 'Ollama Cloud', sub: 'Hosted models, API key', how: 'key', matches: (p) => p.enabled !== false && providerMarkKind(p) === 'ollama-cloud' },
  { id: 'openai-compat', name: 'OpenAI-compatible', sub: 'Any other service', how: 'key', matches: (p) => p.enabled !== false && p.kind === 'openai-compat' && providerMarkKind(p) === 'openai-compat' },
  { id: 'bedrock', name: 'Claude in Bedrock', sub: 'Your AWS account', how: 'acct', matches: (p) => p.enabled !== false && p.kind === 'bedrock' },
  { id: 'vertex', name: 'Claude on Vertex AI', sub: 'Your Google Cloud project', how: 'acct', matches: (p) => p.enabled !== false && p.kind === 'vertex' },
  { id: 'foundry', name: 'Claude in Foundry', sub: 'Your Azure account', how: 'acct', matches: (p) => p.enabled !== false && p.kind === 'foundry' },
];

export const CLOUD_GROUPS: Array<{ label: string; ids: ProviderSetupKind[] }> = [
  { label: 'Plans you pay for', ids: ['claude-code', 'chatgpt'] },
  { label: 'API keys', ids: ['anthropic', 'openai', 'gemini', 'openrouter', 'ollama-cloud', 'openai-compat'] },
  { label: 'Your cloud account', ids: ['bedrock', 'vertex', 'foundry'] },
];

export const cloudOption = (id: string): CloudOption => CLOUD_OPTIONS.find((o) => o.id === id)!;
/** "Claude", not "Claude plan". */
export const cloudShort = (id: string) => cloudOption(id).name.replace(/ plan$/, '');
export const cloudConnected = (id: string, providers: ProviderConfig[]) => providers.some(cloudOption(id).matches);

// ----- what was picked -----

export type StartOn = 'auto' | 'local' | 'cloud';

export interface ModelsSetupState {
  /** Found model ids the person unticked; everything found starts ticked. */
  foundOff: string[];
  /** Found server ids unticked. */
  serversOff: string[];
  /** Models to download. */
  picks: LocalPick[];
  /** Cloud providers ticked (`CloudOption.id`). */
  cloud: string[];
  startOn: StartOn;
  /** The cloud account on screen when `startOn` was chosen (`accountKey`): a yes to one is not a yes to another. */
  startOnCloud?: string;
  /** The picks were seeded from the machine's recommendations once; the person's changes win after that. */
  seeded: boolean;
  /** Setup has been started, so a remount does not start it again. */
  started: boolean;
  /** What the engine found on this computer, kept for the steps after the one that read it. */
  known: { found: FoundModel[]; servers: FoundServer[] } | null;
  setKnown: (found: FoundModel[], servers: FoundServer[]) => void;
  /** Why a row's request failed (an engine that would not install, a download that was refused). */
  failures: Record<string, string>;
  /** The queued engine install, kept across step remounts and setup replay. */
  engineJobId?: string;
  toggleFound: (id: string, on: boolean) => void;
  toggleServer: (id: string, on: boolean) => void;
  togglePick: (pick: LocalPick) => void;
  toggleCloud: (id: string) => void;
  seed: (picks: LocalPick[]) => void;
  setStartOn: (v: StartOn, cloud?: string) => void;
  markStarted: () => void;
  fail: (key: string, message: string) => void;
  reset: () => void;
}

const initial = { foundOff: [], serversOff: [], picks: [], cloud: [], startOn: 'local' as StartOn, seeded: false, started: false, failures: {}, known: null };

export const useModelsSetup = create<ModelsSetupState>((set) => ({
  ...initial,
  toggleFound: (id, on) => set((s) => ({ foundOff: on ? s.foundOff.filter((x) => x !== id) : [...new Set([...s.foundOff, id])] })),
  toggleServer: (id, on) => set((s) => ({ serversOff: on ? s.serversOff.filter((x) => x !== id) : [...new Set([...s.serversOff, id])] })),
  togglePick: (pick) => set((s) => ({ picks: s.picks.some((p) => p.key === pick.key) ? s.picks.filter((p) => p.key !== pick.key) : [...s.picks, pick] })),
  toggleCloud: (id) => set((s) => ({ cloud: s.cloud.includes(id) ? s.cloud.filter((x) => x !== id) : [...s.cloud, id] })),
  setKnown: (found, servers) => set({ known: { found, servers } }),
  seed: (picks) => set((s) => (s.seeded ? s : { seeded: true, picks })),
  setStartOn: (startOn, startOnCloud) => set({ startOn, startOnCloud }),
  markStarted: () => set({ started: true }),
  fail: (key, message) => set((s) => ({ failures: { ...s.failures, [key]: message } })),
  reset: () => set({ ...initial, startOnCloud: undefined }),
}));

/** What the person chose, against what exists. */
export interface Chosen {
  found: FoundModel[];
  servers: FoundServer[];
  picks: LocalPick[];
  /** Cloud ids to set up now (ticked, not yet connected). */
  cloud: string[];
  /** Cloud ids already connected before setup. */
  connected: string[];
}

export function chosen(
  s: Pick<ModelsSetupState, 'foundOff' | 'serversOff' | 'picks' | 'cloud'>,
  found: FoundModel[],
  servers: FoundServer[],
  providers: ProviderConfig[],
): Chosen {
  return {
    found: found.filter((m) => !s.foundOff.includes(m.id)),
    servers: servers.filter((v) => !s.serversOff.includes(v.id)),
    picks: s.picks,
    cloud: s.cloud.filter((id) => !cloudConnected(id, providers)),
    connected: CLOUD_OPTIONS.filter((o) => providers.some(o.matches)).map((o) => o.id),
  };
}

export const localCount = (c: Chosen) => c.found.length + c.servers.length + c.picks.length;
/** What there is to set up. */
export const setupCount = (c: Chosen) => localCount(c) + c.cloud.length;
/** Whether any model will exist when setup is done: a cloud account counts once it is connected. */
export const hasAnyModel = (c: Chosen) => setupCount(c) + c.connected.length > 0;

/** The primary button's words: it names what will be set up. */
export function setupLabel(c: Chosen): string {
  const n = setupCount(c);
  if (n === 0) return c.connected.length ? 'Continue' : 'Pick at least one';
  const names = [...groupFound(c.found.map((m) => ({ ...m }))).map((g) => `${g.app} models`), ...c.servers.map(() => 'Your local server'), ...c.picks.map((p) => p.name), ...c.cloud.map(cloudShort)];
  return names.length <= 2 && n <= 2 ? `Set up ${joinNames(names)}` : `Set up ${n} models`;
}

/** Whether there are local models and cloud ones: the ready step offers what new chats start on. */
export const mixOf = (c: Chosen): 'both' | 'local' | 'cloud' => {
  const local = localCount(c) > 0;
  const cloud = c.cloud.length + c.connected.length > 0;
  return local && cloud ? 'both' : local ? 'local' : 'cloud';
};

// ----- setup rows -----

export type RowStatus =
  | { kind: 'working'; label: string }
  | { kind: 'progress'; percent: number; label: string }
  | { kind: 'action'; label: string }
  | { kind: 'done'; label: string }
  | { kind: 'failed'; message: string };

export interface SetupRow {
  key: string;
  title: string;
  sub: string;
  status: RowStatus;
  /** Cloud rows: what opens under the row. */
  cloud?: CloudOption;
  /** Bytes done and total, for the "2.1 of 5.7 GB" line. */
  progressText?: string;
}

/** Percent of a download group, from the bytes the engine reports; 0 until it knows the total. */
export function groupPercent(g: DownloadGroup | undefined): number {
  if (!g) return 0;
  if (g.state === 'done') return 100;
  if (!g.totalBytes) return 0;
  return Math.min(100, Math.floor((g.receivedBytes / g.totalBytes) * 100));
}

export function groupBytesText(g: DownloadGroup | undefined, fallbackTotal?: number): string | undefined {
  const total = g?.totalBytes ?? fallbackTotal;
  if (!g || !total) return undefined;
  return `${formatBytes(Math.min(g.receivedBytes, total))} of ${formatBytes(total)}`;
}

/** The download group for one pick, from the jobs the engine reports. */
/** The catalog label each pick was downloaded as (`catalogLabelFor`), by pick key, so its progress is found. */
export const downloadedAs = new Map<string, string>();

export function downloadFor(pick: Pick<LocalPick, 'repo' | 'quant'> & { key?: string }, jobs: DownloadJob[]): DownloadGroup | undefined {
  const quant = (pick.key && downloadedAs.get(pick.key)) || pick.quant;
  const mine = jobs.filter((j) => matchesDownload({ model: pick.repo, quant }, j));
  return groupDownloads(mine)[0];
}

const base = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? '';
/** The model's weights are already in the library. */
export function inLibrary(pick: Pick<LocalPick, 'files'>, models: Pick<LocalModel, 'path'>[]): boolean {
  const files = new Set(models.map((model) => base(model.path)));
  return pick.files.length > 0 && pick.files.every((file) => !!base(file) && files.has(base(file)));
}

export interface SetupInputs {
  chosen: Chosen;
  /** Cloud ids ticked when setup began, connected since or not. */
  cloudIds: string[];
  providers: ProviderConfig[];
  jobs: DownloadJob[];
  models: Pick<LocalModel, 'path'>[];
  /** The engine that runs downloaded and found files is installed. */
  engineReady: boolean;
  engineJobId?: string;
  /** Servers saved this run. */
  serversSaved: string[];
  failures: Record<string, string>;
}

/** Every row setup shows, in the order the design lists them: found, servers, downloads, cloud. */
export function setupRows(i: SetupInputs): SetupRow[] {
  const rows: SetupRow[] = [];
  // A model file with no engine to run it is no more ready than one that never arrived.
  const engineJobs = i.jobs.filter((j) => j.kind === 'engine' && (!i.engineJobId || j.id === i.engineJobId));
  const failedInstall = i.engineJobId ? engineJobs.find((j) => j.state === 'failed' || j.state === 'cancelled') : undefined;
  const engineFailed = i.engineReady ? undefined : i.failures.engine ?? (failedInstall ? stoppedReason(failedInstall.message || 'The engine install stopped.') : undefined);
  const engineJob = groupDownloads(engineJobs).find((g) => isActive(g.state));
  for (const g of groupFound(i.chosen.found)) {
    const key = `found:${g.provider}`;
    const n = g.models.length;
    const failed = engineFailed;
    rows.push({
      key,
      title: `${g.app} · ${n} model${n === 1 ? '' : 's'}`,
      sub: 'Running them where they are · nothing to download',
      status: failed ? { kind: 'failed', message: failed } : i.engineReady ? { kind: 'done', label: 'Connected' } : engineJob ? { kind: 'progress', percent: groupPercent(engineJob), label: 'Getting the engine' } : { kind: 'working', label: 'Connecting…' },
    });
  }
  for (const v of i.chosen.servers) {
    const key = `server:${v.id}`;
    rows.push({
      key,
      title: v.label,
      sub: v.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1\/?$/, ''),
      status: i.failures[key] ? { kind: 'failed', message: i.failures[key] } : i.serversSaved.includes(v.id) ? { kind: 'done', label: 'Connected' } : { kind: 'working', label: 'Connecting…' },
    });
  }
  for (const p of i.chosen.picks) {
    const key = `dl:${p.key}`;
    const g = downloadFor(p, i.jobs);
    const installed = inLibrary(p, i.models) && !(g && isActive(g.state));
    const failure = installed ? engineFailed : i.failures[key] ?? (g?.state === 'failed' || g?.state === 'cancelled' ? stoppedReason(g.message ?? 'The download stopped.') : undefined) ?? engineFailed;
    const done = i.engineReady && (g?.state === 'done' || installed);
    const percent = groupPercent(g);
    rows.push({
      key,
      title: p.name,
      sub: p.job,
      progressText: groupBytesText(g, p.bytes),
      status: failure ? { kind: 'failed', message: failure } : done ? { kind: 'done', label: 'Ready' } : g && isActive(g.state) ? { kind: 'progress', percent, label: `${percent}%` } : engineJob ? { kind: 'working', label: 'Getting the engine' } : { kind: 'working', label: 'Starting…' },
    });
  }
  for (const id of i.cloudIds) {
    const o = cloudOption(id);
    const connected = cloudConnected(id, i.providers);
    rows.push({
      key: `cloud:${id}`,
      title: o.name,
      sub: o.how === 'plan' ? `Sign in at ${o.site}` : o.how === 'acct' ? o.sub : 'Paste a key from your provider',
      cloud: o,
      status: connected ? { kind: 'done', label: 'Connected' } : { kind: 'action', label: o.how === 'key' ? 'Add key' : o.how === 'acct' ? 'Connect' : 'Sign in' },
    });
  }
  return rows;
}

/** What setting up could not finish: its row's key and why. */
export const failedRows = (rows: SetupRow[]): Record<string, string> =>
  Object.fromEntries(rows.flatMap((r) => (r.status.kind === 'failed' ? [[r.key, r.status.message]] : [])));

/** The picks without the ones that failed: what Ready may promise and new chats may start on. */
export function withoutFailed(c: Chosen, failed: Record<string, string>): Chosen {
  return {
    ...c,
    found: c.found.filter((f) => !failed[`found:${f.provider}`]),
    servers: c.servers.filter((v) => !failed[`server:${v.id}`]),
    picks: c.picks.filter((p) => !failed[`dl:${p.key}`]),
  };
}

/** Every row finished, or one stopped: setup has nothing left to wait for. */
export const settled = (rows: SetupRow[]) => rows.every((r) => r.status.kind === 'done' || r.status.kind === 'failed');
export const allDone = (rows: SetupRow[]) => rows.every((r) => r.status.kind === 'done');
