import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderConfig } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { CheckIcon, WarningIcon } from '../../icons.js';
import { AddProvider } from '../providers/AddProvider.js';
import { ProviderMark } from '../providers/ProviderMark.js';
import {
  allDone,
  cloudConnected,
  cloudOption,
  cloudShort,
  downloadFor,
  groupFound,
  groupPercent,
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
import { useChosen } from './useChosen.js';
import { useDownloads, useModelsData } from './useModelsData.js';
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
  return [
    { id: 'auto', title: 'Fusion', detail: `${ln} for quick, private jobs; ${cn} for big ones` },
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
  startOn: StartOn;
  onStartOn: (v: StartOn) => void;
}

/** Ready to run: each model named; with local and cloud both, what new chats start on. */
export function ModelsReady({ c, pending, startOn, onStartOn }: ReadyProps) {
  const names = readyNames(c);
  return (
    <div className="w-full" data-models-step="ready">
      <h1 className="text-center text-2xl font-semibold tracking-tight">I&rsquo;m ready to run!</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft" data-models-lead>{readySub(c)}</p>
      <ul className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2" aria-label="Models">
        {names.map((n) => (
          <li key={n} className="flex items-center gap-1 text-sm">
            <span className="inline-flex" style={{ color: 'var(--success)' }}><CheckIcon className="h-4 w-4" /></span>
            {n}
            {pending[n] !== undefined && <span className="text-xs text-ink-faint"> · still downloading, {pending[n]}%</span>}
          </li>
        ))}
      </ul>
      {mixOf(c) === 'both' && (
        <section className="mt-6" aria-label="New chats start on" data-start-on>
          <h2 className="mb-2 text-sm font-semibold">New chats start on</h2>
          <div role="radiogroup" aria-label="New chats start on" className="flex flex-col">
            {startOnOptions(c).map((o) => (
              <PickRow key={o.id} on={startOn === o.id} title={o.title} detail={o.detail} onToggle={() => onStartOn(o.id)} data-start-on-option={o.id} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ----- the step -----

/**
 * Saves what new chats start on. One kind of model, or Auto, needs no choice:
 * Auto leaves the default as the app picks it (there is no router yet, so Auto
 * does not pin a provider). Best effort: a default that cannot be saved never
 * stops setup.
 */
export async function applyStartOn(c: Chosen, startOn: StartOn, providers: ProviderConfig[]): Promise<void> {
  const m = mixOf(c);
  const which: StartOn = m === 'both' ? startOn : m;
  if (which === 'auto') return;
  let providerId: string | undefined;
  let modelId: string | undefined;
  if (which === 'cloud') {
    const id = c.cloud[0] ?? c.connected[0];
    const p = id ? providers.find(cloudOption(id).matches) : undefined;
    providerId = p?.id;
  } else if (c.picks.length || c.found.length) {
    providerId = NEKKO_ENGINE;
    const served = await window.nekko.listModels(NEKKO_ENGINE).catch(() => []);
    const want = (c.picks[0]?.name ?? c.found[0]?.name ?? '').toLowerCase();
    modelId = served.find((x: { id: string; name: string }) => want && (x.name.toLowerCase().includes(want) || x.id.toLowerCase().includes(want)))?.id;
  } else {
    providerId = providers.find((p) => p.kind === c.servers[0]?.config.kind)?.id;
  }
  if (!providerId) return;
  try {
    const next = await window.nekko.updateSettings({ defaultProviderId: providerId, ...(modelId ? { defaultModelId: modelId } : {}) });
    useStore.setState({ settings: next });
  } catch { /* the default is a convenience */ }
}

/** Starts what the person picked: the engine, the downloads, the servers. Cloud rows wait for the person. */
async function startSetup(c: Chosen, engineReady: boolean, installId: string | undefined, models: Parameters<typeof inLibrary>[1], providers: ProviderConfig[], fail: (k: string, m: string) => void) {
  const needsEngine = c.found.length > 0 || c.picks.length > 0;
  if (needsEngine && !engineReady) {
    try {
      if (!installId) throw new Error('This computer has no engine to download yet. Models can still use a server you run.');
      const res = await window.nekko.engineInstall(installId);
      if (!res.ok) throw new Error(res.message);
    } catch (e) { fail('engine', (e as Error).message); }
  }
  for (const p of c.picks) {
    if (inLibrary(p, models)) continue;
    try {
      const res = await window.nekko.engineDownloadModel(p.repo, p.quant);
      if (!res.ok) throw new Error(res.message);
    } catch (e) { fail(`dl:${p.key}`, (e as Error).message); }
  }
  for (const v of c.servers) {
    if (providers.some((p) => p.kind === v.config.kind && p.baseUrl === v.config.baseUrl)) continue;
    try {
      await window.nekko.saveProvider(v.config);
      await window.nekko.testProvider(v.config.id).catch(() => undefined);
    } catch (e) { fail(`server:${v.id}`, (e as Error).message); }
  }
  await useStore.getState().refreshProviders();
}

/**
 * Setting up, then Ready to run, as one step. Setup starts once on arrival and
 * runs on after this step is left: downloads are the engine's. Next (or the
 * link) while setting up moves on to Ready; Next on Ready saves what new chats
 * start on and goes on to the next step.
 */
export function ModelsSetupStep({ commitRef }: { commitRef: CommitRef; onSubmit?: () => void }) {
  const s = useModelsSetup();
  const providers = useStore((st) => st.providers);
  const refreshProviders = useStore((st) => st.refreshProviders);
  const c = useChosen();
  const data = useModelsData();
  const jobs = useDownloads();
  const [phase, setPhase] = useState<'setting-up' | 'ready'>('setting-up');
  const cloudIds = useRef<string[] | null>(null);
  if (!cloudIds.current && s.cloud.length) cloudIds.current = s.cloud;

  // Start once, when what was picked is known.
  useEffect(() => {
    if (!c || s.started || !data.status) return;
    s.markStarted();
    void startSetup(c, !!data.status.install.binPath, data.status.install.recommended?.id, data.models, providers, s.fail).then(() => data.refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c !== null, data.status !== null]);

  // The engine and the library change as setup runs.
  useEffect(() => {
    const t = setInterval(() => void data.refresh(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(
    () => (c ? setupRows({ chosen: c, cloudIds: cloudIds.current ?? s.cloud, providers, jobs, models: data.models, engineReady: !!data.status?.install.binPath, serversSaved: c.servers.filter((v) => providers.some((p) => p.kind === v.config.kind && p.baseUrl === v.config.baseUrl)).map((v) => v.id), failures: s.failures }) : []),
    [c, s.cloud, s.failures, providers, jobs, data.models, data.status],
  );

  const finished = !!c && s.started && rows.length > 0 && allDone(rows);
  useEffect(() => {
    if (phase !== 'setting-up' || !c) return;
    // Nothing to wait for (a cloud account that was already connected), or everything done: show Ready.
    if ((s.started && rows.length === 0) || finished) { const t = setTimeout(() => setPhase('ready'), 900); return () => clearTimeout(t); }
  }, [phase, c, finished, rows.length, s.started]);

  const startOn = s.startOn;
  useEffect(() => {
    commitRef.current = async () => {
      if (phase === 'setting-up') { setPhase('ready'); return false; }
      if (c) await applyStartOn(c, startOn, useStore.getState().providers);
      return true;
    };
    return () => { commitRef.current = null; };
  }, [commitRef, phase, c, startOn]);

  const pending = useMemo(() => {
    const out: Record<string, number> = {};
    if (c) for (const p of c.picks) { const g = downloadFor(p, jobs); if (!(g?.state === 'done' || inLibrary(p, data.models))) out[p.name] = groupPercent(g); }
    return out;
  }, [c, jobs, data.models]);

  const renderCloud = useCallback((o: CloudOption) => <AddProvider fixedKind={o.id} bare onDone={() => void refreshProviders()} />, [refreshProviders]);

  if (!c) return <p className="text-sm text-ink-faint" role="status">One moment…</p>;
  if (phase === 'ready') return <ModelsReady c={c} pending={pending} startOn={startOn} onStartOn={s.setStartOn} />;
  return <ModelsSettingUp line={setupLine(c)} rows={rows} onKeepGoing={() => setPhase('ready')} renderCloud={renderCloud} />;
}
