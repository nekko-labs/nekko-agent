import { resolveCatalogLabel, stoppedReason } from './catalogLabel.js';
import { useCallback, useEffect, useState } from 'react';
import type { DownloadJob, EngineSettings, EngineStatus, LocalModel, Recommendations, RunOption, TaskRecommendation } from '@nekko-agent/shared';
import { modelKeyOf } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { ChatIcon, CheckIcon, CodeIcon, WarningIcon } from '../../icons.js';
import { formatBytes } from '../runtimes/verdict.js';
import { exampleLine, measuredFor, pickedCombos } from './runOptionNumbers.js';
import { Group } from '../primitives/index.js';
import { eta, groupDownloads, isActive, type DownloadGroup } from './downloadGroups.js';

/** The three preference options the first-model question offers. */
export const PREFERENCE_OPTIONS: Array<{
  key: NonNullable<EngineSettings['preference']>;
  title: string;
  blurb: string;
}> = [
  {
    key: 'recommended',
    title: 'Recommended',
    blurb: 'The Nekko team pick for this machine, chosen for the best balance of speed and stability.',
  },
  {
    key: 'fastest',
    title: 'Fastest',
    blurb: 'The combination with the highest measured decode speed for this GPU.',
  },
  {
    key: 'reliable',
    title: 'Most reliable',
    blurb: 'The standard llama.cpp engine with built-in speculation only. No separate downloads, most tested.',
  },
];

/**
 * The Model Server page for someone with no local model yet.
 *
 * The full page answers every question an experienced user has (which build,
 * which quant, how many tokens a second, which folder), and to a newcomer that
 * is a wall. This asks one: what will you use it for? The engine, the build and
 * the quantization are decided from the machine's own recommendations, and the
 * engine comes along with the model in one press, so nobody has to learn that
 * a "runtime" exists before their first reply. Everything else is one link away.
 */

const PROVIDER_ID = 'nekko-engine';
const POLL_MS = 6000;

/** The two jobs a newcomer can name. Routing, embeddings and vision are for later. */
export const FIRST_USES = [
  { task: 'chat', title: 'Everyday help', blurb: 'Writing, questions, summaries and planning.', Icon: ChatIcon },
  { task: 'code', title: 'Writing code', blurb: 'Reading, explaining and changing code.', Icon: CodeIcon },
] as const;

type Preference = NonNullable<EngineSettings['preference']>;

/** One comparable example per choice, from the same workload and run: "about 35 s a website, 397 tok/s, 545 W". */
export type PreferenceExamples = Partial<Record<Preference, string>>;

const base = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? '';

export type FirstModelPhase =
  | { kind: 'choose' }
  | { kind: 'working'; engine?: DownloadGroup; model?: DownloadGroup }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; model: LocalModel };

/** Where the newcomer is, read from what the engine reports rather than kept in the page. */
export function firstModelPhase(jobs: DownloadJob[], models: LocalModel[], picks: TaskRecommendation[]): FirstModelPhase {
  const groups = groupDownloads(jobs);
  const engine = groups.find((g) => g.jobs.some((j) => j.kind === 'engine') && isActive(g.state));
  const model = groups.find((g) => g.jobs.some((j) => j.kind === 'model') && isActive(g.state));
  if (engine || model) return { kind: 'working', engine, model };
  const failed = groups.find((g) => g.state === 'failed');
  const landed = models.find((m) => picks.some((t) => t.pick && base(m.path) === base(t.pick.files[0] ?? ''))) ?? models[0];
  if (landed) return { kind: 'ready', model: landed };
  if (failed) return { kind: 'failed', message: failed.message ?? 'The download stopped.' };
  return { kind: 'choose' };
}

/** "Runs well on your RTX 4060": the fit, in words, with no numbers to decode. */
export function fitSentence(t: TaskRecommendation, recs: Recommendations): string {
  const where = recs.hardware.device ? `your ${recs.hardware.device}` : 'this computer';
  const fit = t.pick?.fit === 'fits' ? `Runs well on ${where}.` : `Fits ${where}, with little room to spare.`;
  return t.belowTargetSpeed ? `${fit} Replies may be slow on this computer.` : fit;
}

export function FirstLocalModel({ onShowAll }: { onShowAll: () => void }) {
  const pushToast = useStore((s) => s.pushToast);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [models, setModels] = useState<LocalModel[]>([]);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const [task, setTask] = useState<string>('chat');
  const [busy, setBusy] = useState(false);
  /** Whether the preference question has been answered (or skipped). */
  const [preferenceAnswered, setPreferenceAnswered] = useState(false);
  const [examples, setExamples] = useState<PreferenceExamples>({});
  /** Model files on disk when this screen opened. */
  const [preinstalled, setPreinstalled] = useState<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    const [s, m, d] = await Promise.all([
      window.nekko.engineStatus().catch(() => null),
      window.nekko.engineModels().catch(() => []),
      window.nekko.engineDownloads().catch(() => []),
    ]);
    if (s) setStatus(s);
    setModels(m);
    setPreinstalled((p) => p ?? new Set(m.map((x) => x.path)));
    setJobs(d);
  }, []);

  useEffect(() => {
    void refresh();
    window.nekko.machineRecommendations().then(setRecs).catch(() => onShowAll());
    const t = setInterval(refresh, POLL_MS);
    const off = window.nekko.onDownloadsUpdated((next) => {
      setJobs(next);
      if (next.some((j) => j.state === 'done')) void refresh();
    });
    return () => { clearInterval(t); off(); };
  }, [refresh, onShowAll]);

  const picks = recs?.tasks.filter((t) => t.pick && FIRST_USES.some((u) => u.task === t.task)) ?? [];
  // Settings > Developer's First local model starts at the choice: models already here are hidden, one it downloads is not.
  const simulated = useStore((s) => s.devState === 'firstLocalModel');
  const phase = firstModelPhase(jobs, simulated ? models.filter((m) => !preinstalled?.has(m.path)) : models, picks);
  const landedModel = phase.kind === 'ready' ? phase.model : null;
  useEffect(() => {
    const key = landedModel ? modelKeyOf(landedModel.id, landedModel.name) : null;
    if (!key) return;
    let live = true;
    Promise.all([window.nekko.engineRunOptions(key), window.nekko.benchResults(true)])
      .then(([options, resp]: [RunOption[], Awaited<ReturnType<typeof window.nekko.benchResults>>]) => {
        if (!live) return;
        const picked = pickedCombos(resp.feed, key, resp.hardwareClass, options);
        const next: PreferenceExamples = {};
        for (const pref of ['recommended', 'fastest', 'reliable'] as const) {
          const id = picked[pref];
          const m = id ? measuredFor(resp.feed, id, resp.hardwareClass, resp.speedScale) : null;
          if (m) next[pref] = exampleLine(m);
        }
        setExamples(next);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [landedModel?.id, landedModel?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const engineReady = Boolean(status?.install.binPath);
  // Nothing to offer here (no picks, or no engine this platform can download):
  // the full page explains those cases, so send the reader there.
  const dead = (recs && !picks.length) || (status && !engineReady && !status.install.recommended);
  useEffect(() => { if (dead) onShowAll(); }, [dead, onShowAll]);
  if (!status || !recs || dead) return null;

  const chosen = picks.find((t) => t.task === task) ?? picks[0];

  const setUp = async () => {
    const p = chosen.pick!;
    setBusy(true);
    try {
      if (!engineReady) {
        const res = await window.nekko.engineInstall(status.install.recommended?.id);
        if (!res.ok) throw new Error(res.message);
      }
      const res = await window.nekko.engineDownloadModel(p.repo, await resolveCatalogLabel(p.repo, p.downloadLabel, p.files));
      if (!res.ok) throw new Error(res.message);
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const cancel = async () => {
    if (phase.kind !== 'working') return;
    const ids = [phase.engine, phase.model].flatMap((g) => g?.jobs.filter((j) => isActive(j.state)).map((j) => j.id) ?? []);
    await Promise.all(ids.map((id) => window.nekko.engineCancelDownload(id).catch(() => undefined)));
    void refresh();
  };

  const startChatting = async (model: LocalModel) => {
    setBusy(true);
    try {
      if (!status.running) {
        const res = await window.nekko.runtimeStart(PROVIDER_ID);
        if ('error' in res) throw new Error(res.error);
      }
      const store = useStore.getState();
      await store.refreshProviders();
      await store.selectProvider(PROVIDER_ID);
      // Without a model, newChat would send a newcomer to cloud setup; it is the only model here anyway.
      const served = useStore.getState().models;
      const listed = served.find((m) => m.id === model.id || base(m.id) === base(model.path)) ?? served[0];
      if (listed) store.selectModel(listed.id);
      await store.newChat();
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const savePreference = async (pref: NonNullable<EngineSettings['preference']> | null) => {
    setPreferenceAnswered(true);
    if (pref) {
      try {
        await window.nekko.engineSettingsSave({ preference: pref });
      } catch {
        // Non-fatal: the preference is advisory only.
      }
    }
  };

  return (
    <FirstModelSteps
      recs={recs}
      picks={picks}
      chosen={chosen}
      engineReady={engineReady}
      phase={phase}
      busy={busy}
      preferenceAnswered={preferenceAnswered}
      examples={examples}
      onChoose={setTask}
      onSetUp={() => void setUp()}
      onCancel={() => void cancel()}
      onStart={(m) => void startChatting(m)}
      onPreference={(pref) => void savePreference(pref)}
      onShowAll={onShowAll}
    />
  );
}

/** The screen itself, from props only. */
export function FirstModelSteps({
  recs,
  picks,
  chosen,
  engineReady,
  phase,
  busy = false,
  preferenceAnswered = false,
  examples = {},
  onChoose,
  onSetUp,
  onCancel,
  onStart,
  onPreference,
  onShowAll,
}: {
  recs: Recommendations;
  picks: TaskRecommendation[];
  chosen: TaskRecommendation;
  engineReady: boolean;
  phase: FirstModelPhase;
  busy?: boolean;
  /** Whether the run-preference question was answered or skipped (shows "Start chatting" directly). */
  preferenceAnswered?: boolean;
  /** One measured example line per preference; absent when the feed has none for this machine. */
  examples?: PreferenceExamples;
  onChoose: (task: string) => void;
  onSetUp: () => void;
  onCancel: () => void;
  onStart: (model: LocalModel) => void;
  /** Called when the user picks a preference or skips (null = skip). */
  onPreference: (pref: NonNullable<import('@nekko-agent/shared').EngineSettings['preference']> | null) => void;
  onShowAll: () => void;
}) {
  const showPreference = phase.kind === 'ready' && !preferenceAnswered;
  const [pref, setPref] = useState<Preference>('recommended');
  const step = phase.kind === 'ready' ? 3 : phase.kind === 'working' ? 2 : 1;
  const downloading = phase.kind === 'working' ? phase.model : undefined;
  const name = downloading ? (downloading.label.split(' · ')[0] ?? downloading.label) : chosen.pick!.name;
  const title =
    showPreference
      ? 'How do you want future downloads to run?'
      : phase.kind === 'ready'
        ? `${phase.model.name} is ready`
        : phase.kind === 'working'
          ? `Setting up ${name}`
          : 'Run AI on this computer';
  const lead =
    showPreference
      ? 'Nekko uses your answer when setting up the next local model. You can change it later in settings.'
      : phase.kind === 'ready'
        ? 'It runs on this computer, so what you type to it stays here.'
        : phase.kind === 'working'
          ? 'This can take a few minutes. You can keep using Nekko while it downloads.'
          : 'Free and private: your chats never leave this machine, and it works offline. Choose what you will mostly use it for, and Nekko sets up the rest.';

  return (
    <section className="mx-auto max-w-3xl py-4" data-first-local-model={phase.kind}>
      <div className="flex flex-col items-center text-center">
        <p className="text-xs font-medium text-ink-soft">Your first local model · Step {step} of 3</p>
        <h1 className="mt-3 text-2xl font-semibold">{title}</h1>
        <p className="mt-2 max-w-lg text-sm text-ink-soft">{lead}</p>
        <ol className="my-6 flex gap-5 text-xs text-ink-soft" aria-label="Setup progress">
          {['Choose', 'Download', 'Start chatting'].map((label, i) => (
            <li key={label} aria-current={step === i + 1 ? 'step' : undefined} style={{ color: step === i + 1 ? 'var(--accent)' : undefined }}>
              {i + 1}. {label}
            </li>
          ))}
        </ol>
      </div>

      <div key={showPreference ? 'preference' : phase.kind} className="provider-step">
        {showPreference ? (
          // ---- Preference question: a quiet radio list, one primary button ----
          <div>
            <Group label="How future downloads should run">
              <div role="radiogroup" aria-label="How future downloads should run" className="flex flex-col gap-2">
                {PREFERENCE_OPTIONS.map((opt) => {
                  const on = pref === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className="quiet-row flex items-start gap-3 py-2 text-left"
                      onClick={() => setPref(opt.key)}
                      data-preference={opt.key}
                    >
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full" style={{ color: on ? 'var(--accent)' : 'var(--ink-faint)' }}>
                        {on ? <CheckIcon className="h-4 w-4" /> : <span className="h-3 w-3 rounded-full" style={{ background: 'var(--surface-2)' }} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium" style={{ color: on ? 'var(--accent)' : undefined }}>{opt.title}</span>
                        <span className="block text-xs text-ink-faint">{opt.blurb}</span>
                        {examples[opt.key] && <span className="block text-xs tabular-nums text-ink-faint" data-preference-example>{examples[opt.key]}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Group>
            <div className="mt-5 flex flex-col items-center gap-2">
              <button className="btn btn-primary px-6" onClick={() => onPreference(pref)}>Continue</button>
              <button className="btn btn-ghost btn-sm" onClick={() => onPreference(null)}>Skip</button>
            </div>
          </div>
        ) : phase.kind === 'ready' ? (
          <div className="card p-6 text-center">
            <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full" style={{ background: 'color-mix(in srgb, var(--success) 16%, transparent)', color: 'var(--success)' }}>
              <CheckIcon className="h-5 w-5" />
            </span>
            <p className="mb-4 text-sm text-ink-soft">Nekko starts it for you whenever the app opens.</p>
            <button className="btn btn-primary" disabled={busy} onClick={() => onStart(phase.model)}>
              {busy ? 'Opening…' : 'Start chatting'}
            </button>
          </div>
        ) : phase.kind === 'working' ? (
          <div className="card p-6">
            <ul className="space-y-4" aria-label="Setup steps">
              {!engineReady && <Step state={phase.engine ? 'active' : 'done'} label="Get the free engine that runs models" />}
              <Step state={downloading ? 'active' : 'pending'} label={`Download ${name}`}>
                {downloading && <Progress group={downloading} />}
              </Step>
              <Step state="pending" label="Ready to chat" />
            </ul>
            <button className="btn btn-ghost mt-5 text-xs" onClick={onCancel}>Cancel</button>
          </div>
        ) : (
          <>
            {phase.kind === 'failed' && (
              <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border p-3 text-xs" style={{ borderColor: 'var(--danger)' }}>
                <span className="mt-0.5 shrink-0" style={{ color: 'var(--danger)' }}><WarningIcon className="h-4 w-4" /></span>
                <span>The download stopped. {stoppedReason(phase.message)} Press the button to try again; it picks up where it left off.</span>
              </p>
            )}
            <div role="radiogroup" aria-label="What will you use it for?" className="grid gap-3 sm:grid-cols-2">
              {picks.map((t) => {
                const use = FIRST_USES.find((u) => u.task === t.task)!;
                const on = t === chosen;
                return (
                  <button
                    key={t.task}
                    role="radio"
                    aria-checked={on}
                    className="card flex flex-col items-start gap-2 p-5 text-left transition-colors"
                    style={on ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : undefined}
                    onClick={() => onChoose(t.task)}
                  >
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                      <use.Icon className="h-[18px] w-[18px]" />
                    </span>
                    <span className="text-base font-semibold">{use.title}</span>
                    <span className="text-sm text-ink-soft">{use.blurb}</span>
                    <span className="mt-1 text-xs text-ink-faint">
                      {t.pick!.name} · {formatBytes(t.pick!.downloadBytes)} download
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-4 text-center text-xs text-ink-soft">{fitSentence(chosen, recs)}</p>
            <div className="mt-5 flex flex-col items-center gap-2">
              <button className="btn btn-primary px-6" disabled={busy} onClick={onSetUp}>
                {busy ? 'Starting…' : 'Download and set up'}
              </button>
              <p className="max-w-md text-center text-xs text-ink-faint">
                One download of {formatBytes(chosen.pick!.downloadBytes)}
                {engineReady ? '' : ', plus the small free engine that runs it'}. Nothing downloads until you press the button.
              </p>
            </div>
          </>
        )}
      </div>

      <p className="mt-8 text-center text-xs text-ink-faint">
        Already use Ollama or LM Studio, or want a different model?{' '}
        <button className="text-accent underline-offset-2 hover:underline" onClick={onShowAll}>
          Show all models and settings
        </button>
      </p>
    </section>
  );
}

export function Step({ state, label, children }: { state: 'done' | 'active' | 'pending'; label: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3" data-step={state}>
      <span
        aria-hidden
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${state === 'active' ? 'animate-spin border-t-transparent' : ''}`}
        style={{
          borderColor: state === 'pending' ? 'var(--line)' : state === 'done' ? 'var(--success)' : 'var(--accent)',
          borderTopColor: state === 'active' ? 'transparent' : undefined,
          background: state === 'done' ? 'var(--success)' : undefined,
          color: 'white',
        }}
      >
        {state === 'done' && <CheckIcon className="h-3 w-3" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${state === 'pending' ? 'text-ink-faint' : 'font-medium'}`}>{label}</p>
        {children}
      </div>
    </li>
  );
}

export function Progress({ group }: { group: DownloadGroup }) {
  const pct = group.totalBytes ? Math.min(100, (group.receivedBytes / group.totalBytes) * 100) : 0;
  const left = eta(group);
  return (
    <div className="mt-2">
      <div
        className="h-2 overflow-hidden rounded-full"
        style={{ background: 'var(--surface-2)' }}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-label="Download progress"
      >
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
      </div>
      <p className="mt-1 text-xs text-ink-faint">
        {formatBytes(group.receivedBytes)}
        {group.totalBytes ? ` of ${formatBytes(group.totalBytes)}` : ''}
        {left ? ` · about ${left}` : ''}
      </p>
    </div>
  );
}
