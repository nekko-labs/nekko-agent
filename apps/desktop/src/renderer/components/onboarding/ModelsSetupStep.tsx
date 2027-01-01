import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderConfig } from '@nekko-agent/shared';
import { resolveCatalogLabel } from '../engine/catalogLabel.js';
import { accountIdentity } from '../../providerAccounts.js';
import { forgetSetup } from '../../lastSetup.js';
import { useStore } from '../../store.js';
import { CheckIcon, WarningIcon } from '../../icons.js';
import { AddProvider } from '../providers/AddProvider.js';
import { ProviderMark } from '../providers/ProviderMark.js';
import {
  allDone,
  downloadedAs,
  cloudConnected,
  cloudOption,
  cloudShort,
  downloadFor,
  groupFound,
  failedRows,
  groupPercent,
  withoutFailed,
  inLibrary,
  joinNames,
  localCount,
  mixOf,
  setupRows,
  settled,
  useModelsSetup,
  type Chosen,
  type CloudOption,
  type SetupRow,
  type StartOn,
} from './modelsSetup.js';
import { localOnlyDefault } from './offlineDefault.js';
import { useChosen } from './useChosen.js';
import { useDownloads, useModelsData, useReportBusy, useStillLoading } from './useModelsData.js';
import { PickRow } from './modelsStepParts.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

const NEKKO_ENGINE = 'nekko-engine';

// ----- words -----

/** Under the title while setting up: what is happening now, in one line (design v8 `setupLine`). */
export function setupLine(c: Chosen): string {
  const mix = mixOf(c);
  const local = c.picks.length
    ? `Downloading ${joinNames([...new Set(c.picks.map((p) => p.name))])}`
    : c.found.length
      ? `Connecting to your ${joinNames(groupFound(c.found).map((g) => g.app))} models`
      : 'Connecting to your local server';
  if (mix === 'cloud') return 'Sign in and I’ll be ready.';
  if (mix === 'local') return `${local}.${c.picks.length ? ' This only happens once.' : ''}`;
  return `${local}. Sign in to ${joinNames(c.cloud.map(cloudShort))} meanwhile.`;
}

/** The first local model's name: what new chats would run on this computer. */
export function localShort(c: Chosen): string {
  return c.picks[0]?.name ?? c.found[0]?.name ?? c.servers[0]?.label ?? 'your local model';
}

export function firstCloudName(c: Chosen): string {
  const id = c.cloud[0] ?? c.connected[0];
  return id ? cloudShort(id) : 'the cloud';
}

/** Under "Ready to run" (design v8 `readySub`). */
export function readySub(c: Chosen): string {
  if (!localCount(c) && !c.connected.length) return 'Nothing is set up yet. Add a model any time in Models.';
  const m = mixOf(c);
  if (m === 'both') return `${localShort(c)} runs on this computer, so what you send it stays here. ${firstCloudName(c)} takes the bigger jobs.`;
  if (m === 'local') return `${localShort(c)} runs on this computer. Nothing you send leaves it, and I work offline.`;
  return `Running on ${firstCloudName(c)}. Add a model on this computer any time in Models.`;
}

/** Each model, named: one entry per app's models, server, download and cloud account. */
export function readyNames(c: Chosen): string[] {
  return [
    ...groupFound(c.found).map((g) => `${g.app} models`),
    ...c.servers.map((s) => `${s.label} server`),
    ...c.picks.map((p) => p.name),
    ...[...c.cloud, ...c.connected.filter((id) => !c.cloud.includes(id))].map(cloudShort),
  ];
}

export function startOnOptions(c: Chosen): Array<{ id: StartOn; title: string; detail: string }> {
  const ln = localShort(c);
  const cn = firstCloudName(c);
  // No Fusion choice until a router sends quick jobs local and big ones to the cloud: it would only pin the local model.
  return [
    { id: 'local', title: ln, detail: 'Everything stays on this computer' },
    { id: 'cloud', title: cn, detail: 'The strongest answers, on your plan' },
  ];
}

// ----- setting up -----

function Progress({ percent }: { percent: number }) {
  return (
    <div className="mt-1 h-1 w-full overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="h-full rounded-full" style={{ width: `${percent}%`, background: 'var(--accent)', transition: 'width var(--dur-slow) var(--ease-out)' }} />
    </div>
  );
}

function StatusWords({ row, onOpen, open }: { row: SetupRow; onOpen?: () => void; open?: boolean }) {
  const st = row.status;
  if (st.kind === 'done') return <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--success-text)' }}><CheckIcon className="h-3.5 w-3.5" />{st.label}</span>;
  if (st.kind === 'failed') return <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--danger-text)' }} role="alert"><WarningIcon className="h-3.5 w-3.5" />{st.message}</span>;
  if (st.kind === 'action') return <button type="button" className="btn btn-primary py-1 text-xs" aria-expanded={open} onClick={onOpen}>{open ? 'Close' : st.label}</button>;
  return <span className="text-xs tabular-nums text-ink-soft" role="status">{st.label}</span>;
}

export interface SettingUpProps {
  line: string;
  rows: SetupRow[];
  onKeepGoing: () => void;
  /** What opens under a cloud row: the provider's own sign-in or key flow. */
  renderCloud?: (o: CloudOption) => React.ReactNode;
}

/** Setting up: every row side by side, each with its own real progress or action. */
export function ModelsSettingUp({ line, rows, onKeepGoing, renderCloud }: SettingUpProps) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="w-full" data-models-step="setting-up">
      <h1 className="text-center text-2xl font-semibold tracking-tight">{line}</h1>
      <div className="mt-6 flex flex-col">
        {rows.map((r) => (
          <div key={r.key} data-setup-row={r.key} data-status={r.status.kind}>
            <div className="quiet-row flex items-center gap-2 py-2">
              {r.cloud && <ProviderMark kind={r.cloud.id} tile label={r.cloud.name} />}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{r.title}</div>
                <div className="truncate text-xs text-ink-faint">{r.sub}{r.progressText ? ` · ${r.progressText}` : ''}</div>
                {r.status.kind === 'progress' && <Progress percent={r.status.percent} />}
              </div>
              <StatusWords row={r} open={open === r.key} onOpen={() => setOpen(open === r.key ? null : r.key)} />
            </div>
            {r.cloud && open === r.key && r.status.kind !== 'done' && renderCloud && <div className="pb-4 pl-10">{renderCloud(r.cloud)}</div>}
          </div>
        ))}
      </div>
      <p className="mt-6 text-center">
        <button type="button" className="text-sm text-ink-soft hover:text-ink" onClick={onKeepGoing}>Keep going; I&rsquo;ll finish in the background</button>
      </p>
    </div>
  );
}

// ----- ready -----

export interface ReadyProps {
  c: Chosen;
  /** Models still arriving when the person left setup: name, percent. */
  pending: Record<string, number>;
  /** What could not be set up: its row's key and why (`failedRows`). */
  failed?: Record<string, string>;
  startOn: StartOn;
  /** The cloud account new chats would use. */
  account?: ProviderConfig;
  onStartOn: (v: StartOn) => void;
}

/** Ready to run: each model named; with local and cloud both, what new chats start on. */
export function ModelsReady({ c: picked, pending, failed = {}, startOn, account, onStartOn }: ReadyProps) {
  // Which account: two can share a service.
  // The label and the consent key must describe the same provider snapshot.
  const identity = account && accountIdentity(account);
  const who = [identity?.email, (identity?.organization || !identity?.email) && identity?.name].filter(Boolean).join(' · ') || undefined;
  const c = readyChosen(withoutFailed(picked, failed));
  const names = readyNames(c);
  const stopped = failedNames(picked, failed);
  const any = names.length > 0;
  const waiting = names.filter((n) => pending[n] !== undefined);
  // Nothing can answer yet: every model named is still on its way.
  const allWaiting = any && waiting.length === names.length;
  // Stays up once ticked, so the choice can be seen and taken back.
  const askCloud = onlyCloudLeft(picked, failed, 'local');
  const unused = askCloud && startOn !== 'cloud';
  return (
    <div className="w-full" data-models-step="ready">
      <h1 className="text-center text-2xl font-semibold tracking-tight">{any && !allWaiting && !unused ? <>I&rsquo;m ready to run!</> : 'Almost there'}</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft" data-models-lead>
        {allWaiting ? `${joinNames(waiting)} ${waiting.length > 1 ? 'are' : 'is'} still downloading. Carry on; you can chat as soon as ${waiting.length > 1 ? 'one' : 'it'} is here.` : unused ? `${firstCloudName(c)} is connected, but not used yet.` : readySub(c)}
      </p>
      {stopped.length > 0 && (
        <p className="mx-auto mt-2 max-w-md text-center text-sm" style={{ color: 'var(--danger-text)' }} data-setup-failed>
          {joinNames(stopped.map((f) => f.name))} couldn’t be set up. Try again any time in Models.
        </p>
      )}
      {picked.cloud.length > 0 && (
        <p className="mx-auto mt-2 max-w-md text-center text-xs text-ink-faint" data-sign-in-later>
          {joinNames(picked.cloud.map(cloudShort))} {picked.cloud.length > 1 ? 'aren’t' : 'isn’t'} signed in yet. Sign in any time in Models.
        </p>
      )}
      <ul className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2" aria-label="Models">
        {names.map((n) => (
          <li key={n} className="flex items-center gap-1 text-sm">
            {pending[n] === undefined && <span className="inline-flex" style={{ color: 'var(--success)' }}><CheckIcon className="h-4 w-4" /></span>}
            {n}
            {pending[n] !== undefined && <span className="text-xs text-ink-faint"> · still downloading, {pending[n]}%</span>}
          </li>
        ))}
        {stopped.map((f) => (
          <li key={f.name} className="flex max-w-full flex-wrap items-center justify-center gap-x-1 text-center text-sm" data-failed>
            <span className="inline-flex" style={{ color: 'var(--danger-text)' }}><WarningIcon className="h-4 w-4" /></span>
            {f.name}
            <span className="min-w-0 text-xs text-ink-soft [overflow-wrap:anywhere]"> · {f.reason}</span>
          </li>
        ))}
      </ul>
      {mixOf(c) === 'both' && (
        <section className="mt-6" aria-label="New chats start on" data-start-on>
          <h2 className="mb-2 text-sm font-semibold">New chats start on</h2>
          <div role="radiogroup" aria-label="New chats start on" className="flex flex-col">
            {startOnOptions(c).map((o) => (
              <PickRow key={o.id} on={startOn === o.id} title={o.title} detail={o.id === 'cloud' && who ? who : o.detail} onToggle={() => onStartOn(o.id)} data-start-on-option={o.id} />
            ))}
          </div>
        </section>
      )}
      {askCloud && (
        <section className="mt-6" aria-label="New chats start on" data-start-on>
          <h2 className="mb-1 text-sm font-semibold">Start new chats on {firstCloudName(c)}?</h2>
          <p className="mb-2 text-xs text-ink-faint">What you send goes to {firstCloudName(c)}. Leave this off and new chats stay on this computer, and need a model here first.</p>
          <PickRow on={startOn === 'cloud'} title={firstCloudName(c)} detail={who ?? 'The strongest answers, on your plan'} onToggle={() => onStartOn(startOn === 'cloud' ? 'local' : 'cloud')} data-start-on-option="cloud" />
        </section>
      )}
    </div>
  );
}

/**
 * What Ready can promise: the models on this computer and the cloud accounts
 * actually connected. A cloud account ticked but not signed in yet is left out,
 * so Ready never says it "takes the bigger jobs" before it can.
 */
export function readyChosen(c: Chosen): Chosen {
  return { ...c, cloud: [] };
}

/** Only connected cloud accounts remain, including after a restart with no saved picks. */
export function onlyCloudLeft(picked: Chosen, failed: Record<string, string>, startOn: StartOn): boolean {
  return startOn !== 'cloud' && picked.connected.length > 0 && mixOf(readyChosen(withoutFailed(picked, failed))) === 'cloud';
}

/** Each pick that could not be set up, named as the Ready list names it, with why. */
export function failedNames(c: Chosen, failed: Record<string, string>): Array<{ name: string; reason: string }> {
  return [
    ...groupFound(c.found).map((g) => ({ name: `${g.app} models`, reason: failed[`found:${g.provider}`] })),
    ...c.servers.map((v) => ({ name: `${v.label} server`, reason: failed[`server:${v.id}`] })),
    ...c.picks.map((p) => ({ name: p.name, reason: failed[`dl:${p.key}`] })),
  ].filter((f): f is { name: string; reason: string } => !!f.reason);
}

/** The cloud account new chats would use: the first connected kind's first account. */
const cloudAccount = (c: Chosen | null, providers: ProviderConfig[]) => (c?.connected[0] ? providers.find(cloudOption(c.connected[0]).matches) : undefined);

/** One login in one organization: another can sign in under the same provider, and under the same email. */
export const accountKey = (p: ProviderConfig | undefined) => p && JSON.stringify([p.id, p.kind, p.tokenKey, p.accountId, p.claudeCode?.account, p.account?.email, p.account?.orgId, p.account?.name, p.account?.plan, p.label]);

// ----- the step -----

/**
 * Saves what new chats start on. One kind of model, or Auto, needs no choice:
 * Auto leaves the default as the app picks it (there is no router yet, so Auto
 * does not pin a provider). A default that cannot be saved is thrown, so Ready
 * stays and says so; the picker not catching up does not stop setup.
 */
export async function applyStartOn(picked: Chosen, startOn: StartOn, providers: ProviderConfig[], landed = true): Promise<void> {
  const c = readyChosen(picked);
  if (!localCount(c) && !c.connected.length) return;
  const m = mixOf(c);
  // There is no router behind Fusion yet, so it pins the model on this computer: new chats need a default.
  const which: StartOn = m === 'both' ? (startOn === 'auto' ? 'local' : startOn) : m;
  let providerId: string | undefined;
  let modelId: string | undefined;
  if (which === 'cloud') {
    const id = c.cloud[0] ?? c.connected[0];
    const p = id ? providers.find(cloudOption(id).matches) : undefined;
    providerId = p?.id;
  } else if (c.picks.length || c.found.length) {
    providerId = NEKKO_ENGINE;
    // The engine was installed during setup but nothing started it: start it, so the first chat has its model.
    await window.nekko.runtimeStart(NEKKO_ENGINE).catch(() => undefined);
    // A just-started engine lists its models a moment later: wait for them (up to ~15 s).
    const want = (c.picks[0]?.name ?? c.found[0]?.name ?? '').toLowerCase();
    // With every download still running there is nothing to wait for, so Next moves on at once.
    for (let i = 0; i < (landed ? 15 : 1) && !modelId; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1000));
      const served: Array<{ id: string; name: string }> = await window.nekko.listModels(NEKKO_ENGINE).catch(() => []);
      modelId = (served.find((x) => want && (x.name.toLowerCase().includes(want) || x.id.toLowerCase().includes(want))) ?? served[0])?.id;
    }
  } else {
    providerId = providers.find((p) => p.kind === c.servers[0]?.config.kind && p.baseUrl === c.servers[0]?.config.baseUrl)?.id;
  }
  if (!providerId) return;
  // New chats start in a mode that uses this choice: Fusion (the starter default) picks for itself
  // and, with no router yet, asked for a model instead of using the one just set up.
  const mode = which === 'cloud' ? { defaultSavedModeId: 'cloud', defaultSessionOptions: { autoModel: true, autoProviderSwitch: false, offline: false, cloudOnly: true } } : localOnlyDefault(useStore.getState().settings);
  const next = await window.nekko.updateSettings({ defaultProviderId: providerId, ...mode, ...(modelId ? { defaultModelId: modelId } : {}) });
  useStore.setState({ settings: next });
  forgetSetup();
  try {
    // The first chat opens on it too, not on whatever the picker held.
    const store = useStore.getState();
    await store.refreshProviders();
    await store.selectProvider(providerId);
    if (modelId) useStore.getState().selectModel(modelId);
  } catch { /* the picker reads it again when a chat opens */ }
}

/** The engine install was asked for in this run of the app. */
let engineRequested = false;

/**
 * Starts what the person picked: the engine, the downloads, the servers. Cloud
 * rows wait for the person. Safe to run again: what was already asked for is
 * skipped, so going Back and picking more starts only the new picks.
 */
async function startSetup(c: Chosen, engineReady: boolean, installId: string | undefined, models: Parameters<typeof inLibrary>[1], providers: ProviderConfig[], fail: (k: string, m: string) => void, connected: (id: string) => void, current: () => boolean) {
  // A new attempt starts clean: an old refusal would outlive the download that then worked.
  const attempt = (k: string) => useModelsSetup.setState((s) => { const { [k]: _old, ...failures } = s.failures; return { failures }; });
  for (const v of c.servers) {
    if (!current()) return;
    const existing = providers.find((p) => p.kind === v.config.kind && p.baseUrl === v.config.baseUrl);
    attempt(`server:${v.id}`);
    try {
      if (!existing) await window.nekko.saveProvider(v.config);
      if (!current()) return;
      const probe = await window.nekko.testProvider(existing?.id ?? v.config.id);
      if (!current()) return;
      if (!probe.ok) throw new Error(probe.message || 'Connection failed.');
      if (!existing) {
        const listed = await window.nekko.listProviders();
        if (!current()) return;
        if (!listed.some((p) => p.id === v.config.id)) throw new Error('The server was not saved.');
        useStore.setState({ providers: listed });
      }
      connected(v.id);
    } catch (e) { if (current()) fail(`server:${v.id}`, (e as Error).message); }
  }
  if (!current()) return;
  const needsEngine = c.found.length > 0 || c.picks.length > 0;
  if (needsEngine && !engineReady && !engineRequested) {
    engineRequested = true;
    attempt('engine');
    try {
      if (!installId) throw new Error('This computer has no engine to download yet. Models can still use a server you run.');
      const res = await window.nekko.engineInstall(installId);
      if (!res.ok) throw new Error(res.message);
      useModelsSetup.setState({ engineJobId: res.jobId });
    } catch (e) { engineRequested = false; fail('engine', (e as Error).message); }
  }
  // Picks unticked since setup started (Back, then a change of mind): stop their downloads.
  if (!current()) return;
  const keep = new Set(c.picks.map((p) => p.key));
  const dropped = [...downloadedAs].filter(([key]) => !keep.has(key));
  if (dropped.length) {
    const jobs = await window.nekko.engineDownloads().catch(() => []);
    for (const [key, label] of dropped) {
      const repo = key.slice(0, key.lastIndexOf(':'));
      const g = downloadFor({ repo, quant: label }, jobs);
      for (const j of g?.jobs ?? []) {
        if (!current()) return;
        if (j.state !== 'done') await window.nekko.engineCancelDownload(j.id).catch(() => undefined);
      }
      downloadedAs.delete(key);
    }
  }
  for (const p of c.picks) {
    // Already asked for (setup started before, then Back changed the picks): never twice.
    if (inLibrary(p, models) || downloadedAs.has(p.key)) continue;
    attempt(`dl:${p.key}`);
    try {
      const label = await resolveCatalogLabel(p.repo, p.quant, p.files);
      if (!current()) return;
      downloadedAs.set(p.key, label);
      const res = await window.nekko.engineDownloadModel(p.repo, label);
      if (!res.ok) throw new Error(res.message);
    } catch (e) { fail(`dl:${p.key}`, (e as Error).message); }
  }
  await useStore.getState().refreshProviders();
}

/**
 * Setting up, then Ready to run, as one step. Setup starts once on arrival and
 * runs on after this step is left: downloads are the engine's. Next (or the
 * link) while setting up moves on to Ready; Next on Ready saves what new chats
 * start on and goes on to the next step.
 */
let setupPass = 0;

export function ModelsSetupStep({ commitRef, onBusy, savingPage = false }: {
  savingPage?: boolean;
  commitRef: CommitRef;
  onSubmit?: () => void;
  /** True until what was picked is known ("One moment…"), so setup can hide its buttons until then. */
  onBusy?: (busy: boolean) => void;
}) {
  const s = useModelsSetup();
  const providers = useStore((st) => st.providers);
  const refreshProviders = useStore((st) => st.refreshProviders);
  const c = useChosen();
  const data = useModelsData();
  const jobs = useDownloads();
  const [phase, setPhase] = useState<'setting-up' | 'ready'>('setting-up');
  const [saving, setSaving] = useState(false);
  const cloudIds = useRef<string[] | null>(null);
  if (!cloudIds.current && s.cloud.length) cloudIds.current = s.cloud;
  useReportBusy(useStillLoading(!c), onBusy);

  // Start when what was picked is known, and again when Back changed it (only the new picks start).
  const [verified, setVerified] = useState<string[]>([]);
  const picked = c ? [...c.picks.map((p) => p.key), ...c.found.map((f) => f.id), ...c.servers.map((v) => v.id)].join('|') : null;
  useEffect(() => {
    if (picked === null || !c || (!data.status && data.found === null && (c.found.length || c.picks.length))) return;
    let live = true;
    const pass = ++setupPass;
    setVerified([]);
    s.markStarted();
    void startSetup(c, !!data.status?.install.binPath, data.status?.install.recommended?.id, data.models, providers,
      (key, reason) => { if (live || key === 'engine' || key.startsWith('dl:')) s.fail(key, reason); },
      (id) => { if (live) setVerified((ids) => [...ids, id]); }, () => pass === setupPass).then(() => { if (live) void data.refresh(); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, data.status !== null, data.found === null && !!(c?.found.length || c?.picks.length)]);

  // The engine and the library change as setup runs.
  useEffect(() => {
    const t = setInterval(() => void data.refresh(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(
    () => (c ? setupRows({ chosen: c, cloudIds: cloudIds.current ?? s.cloud, providers, jobs, models: data.models, engineReady: !!data.status?.install.binPath, engineJobId: s.engineJobId, serversSaved: verified, failures: s.failures }) : []),
    [c, verified, s.cloud, s.failures, s.engineJobId, providers, jobs, data.models, data.status],
  );

  const failed = useMemo(() => failedRows(rows), [rows]);
  const usable = useMemo(() => c && withoutFailed(c, failed), [c, failed]);
  const probing = rows.some((r) => r.key.startsWith('server:') && r.status.kind === 'working');
  const finished = !!c && s.started && rows.length > 0 && allDone(rows);
  useEffect(() => {
    if (phase !== 'setting-up' || !c) return;
    // Nothing to wait for (a cloud account that was already connected), or everything done: show Ready.
    if ((s.started && rows.length === 0) || finished) { const t = setTimeout(() => setPhase('ready'), 900); return () => clearTimeout(t); }
  }, [phase, c, finished, rows.length, s.started]);

  const account = cloudAccount(c, providers);
  const startOn = s.startOn === 'cloud' && s.startOnCloud !== accountKey(account) ? 'local' : s.startOn;
  const pendingRef = useRef<Record<string, number>>({});
  useEffect(() => {
    commitRef.current = async () => {
      if (probing) return false;
      if (phase === 'setting-up') { setPhase('ready'); return false; }
      // The account may have changed since the screen was drawn: ask about the new one.
      if (startOn === 'cloud') {
        try {
          const listed = await window.nekko.listProviders();
          const current = cloudAccount(c, listed);
          if (!current || accountKey(current) !== s.startOnCloud) {
            useStore.setState({ providers: listed });
            return false;
          }
          if (current.kind === 'claude-code') {
            const live = await window.nekko.getClaudeCodeStatus(current.id);
            if (!live.installed || !live.loggedIn || !live.email || live.email !== current.account?.email ||
              (live.orgId ?? '') !== (current.account?.orgId ?? '') ||
              (!live.orgId && (!live.subscriptionType || live.subscriptionType !== current.account?.plan ||
                (current.account.scope !== 'personal' && (!live.orgName || live.orgName !== current.account.name))))) {
              useStore.getState().pushToast?.('error', 'Could not verify the cloud account. Try again or choose Local.');
              await useStore.getState().refreshProviders();
              return false;
            }
          }
          useStore.setState({ providers: listed });
        } catch {
          useStore.getState().pushToast?.('error', 'Could not verify the cloud account. Try again or choose Local.');
          return false;
        }
      }
      const latest = useModelsSetup.getState();
      if (startOn === 'cloud' && (latest.startOn !== 'cloud' || latest.startOnCloud !== s.startOnCloud)) return false;
      const available = usable && (data.status?.install.binPath ? usable : { ...usable, found: [], picks: [] });
      setSaving(true);
      try {
        if (available && startOn !== 'cloud' && !localCount(available) && (available.connected.length || (c && localCount(c)))) {
          const settings = await window.nekko.updateSettings({
            ...localOnlyDefault(useStore.getState().settings), defaultProviderId: '', defaultModelId: '',
          });
          useStore.setState({ settings, activeProviderId: null, activeModelId: null });
          forgetSetup();
        } else if (available) {
          await applyStartOn(available, startOn, useStore.getState().providers, available.found.length > 0 || available.picks.some((p) => pendingRef.current[p.name] === undefined));
        }
      } finally { setSaving(false); }
      return true;
    };
    return () => { commitRef.current = null; };
  }, [commitRef, phase, probing, c, failed, usable, startOn, s.startOnCloud, data.status]);

  const pending = useMemo(() => {
    const out: Record<string, number> = {};
    if (usable && !data.status?.install.binPath) {
      for (const g of groupFound(usable.found)) out[g.app + ' models'] = 0;
    }
    if (usable) for (const p of usable.picks) { const g = downloadFor(p, jobs); if (!data.status?.install.binPath || !(g?.state === 'done' || inLibrary(p, data.models))) out[p.name] = groupPercent(g); }
    return out;
  }, [usable, jobs, data.models, data.status]);

  pendingRef.current = pending;

  const renderCloud = useCallback((o: CloudOption) => <AddProvider fixedKind={o.id} bare onDone={() => void refreshProviders()} />, [refreshProviders]);

  if (!c) return <p className="text-sm text-ink-faint" role="status">One moment…</p>;
  if (phase === 'ready' && !probing) return (
    <fieldset disabled={saving || savingPage} aria-busy={saving || savingPage} className="w-full disabled:opacity-60">
      {(saving || savingPage) && <progress className="w-full" />}
      <ModelsReady c={c} pending={pending} failed={failed} startOn={startOn} account={account} onStartOn={(v) => s.setStartOn(v, accountKey(account))} />
    </fieldset>
  );
  return <ModelsSettingUp line={setupLine(c)} rows={rows} onKeepGoing={() => setPhase('ready')} renderCloud={renderCloud} />;
}
