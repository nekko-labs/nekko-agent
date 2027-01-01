import { useDownloadAction } from './useDownloadAction.js';
import { EngineUpdateStatus } from './EngineUpdateStatus.js';
import { engineNotice, engineUpdateText, engineNewestReleaseText, modelsNeedingNewerEngine } from './engineNotice.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DownloadJob, EngineStatus, LocalModel } from '@nekko-agent/shared';
import { modelsProbeFailedAtVersion, setEngineBackend } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { Toggle } from '../primitives/index.js';
import { CheckIcon, ChevronIcon, CopyIcon } from '../../icons.js';
import { SettingsIcon } from '../../gentleface-icons.js';
import { EngineInstallCard } from './EngineInstallCard.js';
import { ModelsHome } from './ModelsHome.js';
import { ResidentModels } from './ResidentModels.js';
import { EngineServerSettings } from './EngineServerSettings.js';
import { UseWithOpenClaw } from './UseWithOpenClaw.js';
import { ModelFolders } from './ModelFolders.js';
import { DecisionModels } from './DecisionModels.js';
import { ServerPowerSwitch } from '../server/ServerPowerSwitch.js';
import { ServiceLoadState } from '../ServiceLoadState.js';
import { ErrorBoundary } from '../ErrorBoundary.js';
import { Shown } from '../ModeViews.js';
import { tx, useTexts } from '../../texts.js';
import { NetworkAskNote, useNetworkAsk } from '../../networkAsk.js';

/**
 * The engine Nekko Agent runs itself, and the models it serves.
 *
 * These are one block rather than two because they are one thing: the server and
 * the models it can load are useless apart, and the questions people actually
 * arrive with ("is it running", "what have I got", "where did that come from",
 * "get me another one") interleave. Splitting them into a server card and a
 * model card made you cross the page to answer any of them.
 *
 * The models are one list: downloads leading, then what is on this machine,
 * then what a search finds on Hugging Face, with the folders that feed the
 * library folded above it. The server's own configuration sits in its header.
 */

/** Matches the runtime cards' poll, so the whole page moves at one rhythm. */
const POLL_MS = 6000;
const PROVIDER_ID = 'nekko-engine';

export function EngineSection({
  onProvidersChanged,
  onOpenModel,
  refreshKey = 0,
}: {
  /** Changes when the Engines block above changed something this section shows. */
  refreshKey?: number;
  onProvidersChanged: () => void;
  /** Open one catalog model's own page, which the whole view takes over for. */
  onOpenModel: (id: string) => void;
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<Array<LocalModel & { loaded: boolean }>>([]);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [busy, setBusy] = useState<'starting' | 'stopping' | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const waitsForNetwork = useNetworkAsk((s) => s.waiting.includes('model-server-lan'));
  // Open by default: what is in memory (or that nothing is) is the first thing this panel answers.
  const [serverOpen, setServerOpen] = useState(true);
  const logRef = useRef<HTMLElement>(null);
  // A failed start opens Configure on the logs, so the reason is in view.
  const showLog = () => {
    setConfigOpen(true);
    requestAnimationFrame(() => logRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const runtimeDownload = useDownloadAction({ runtime: 'llama' });
  const repairing = runtimeDownload.active;

  const refresh = useCallback(async () => {
    const [s, m, d] = await Promise.allSettled([
      window.nekko.engineStatus().then((s) => {
        if (!s) throw new Error(tx('Nekko service returned no model server status.'));
        return s;
      }),
      window.nekko.engineModels().then((models) => {
        if (!Array.isArray(models)) throw new Error(tx('Nekko service returned no model list.'));
        return models;
      }),
      window.nekko.engineDownloads().then((jobs) => {
        if (!Array.isArray(jobs)) throw new Error(tx('Nekko service returned no download list.'));
        return jobs;
      }),
    ]);
    if (s.status === 'fulfilled') {
      setEngineBackend(s.value.install?.backend);
      setStatus(s.value);
    }
    if (m.status === 'fulfilled') setModels(m.value);
    if (d.status === 'fulfilled') setJobs(d.value);
    const failure = [s, m, d].find((result) => result.status === 'rejected');
    setError(failure?.status === 'rejected' ? (failure.reason instanceof Error ? failure.reason.message : tx('Nekko service is unavailable.')) : null);
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh, refreshKey]);

  // Progress arrives as events, so the panel stays live between polls; a finished
  // download also means a new model, hence the library refresh.
  useEffect(() => {
    return window.nekko.onDownloadsUpdated((next) => {
      setJobs(next);
      if (next.some((j) => j.state === 'done')) void refresh();
    });
  }, [refresh]);

  // A load in flight moves faster than the quiet poll: while any are, tick
  // quickly so the progress bar and the in-memory row feel live.
  const loadingCount = status?.loading?.length ?? 0;
  useEffect(() => {
    if (!loadingCount) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [loadingCount, refresh]);

  if (!status) return <ServiceLoadState label={tx('model server')} error={error} retry={refresh} />;

  const { install, running } = status;
  const installed = Boolean(install.binPath || status.diffusionInstall?.binPath);
  const needNewer = modelsNeedingNewerEngine(models);
  // Models where the probe failed at the pinned version: no standard update helps them,
  // only the newest release from GitHub. Only relevant when the engine is at pin.
  const modelsAtPin = !install.outdated ? modelsProbeFailedAtVersion(models, install.version ?? '') : 0;
  const notice = engineNotice(install, needNewer, modelsAtPin);
  // Engine downloads have their own progress in the server header; the list shows models.
  // Engine jobs that belong to a model's download group are included so they appear
  // in the downloads panel alongside the model's other files.
  const modelGroupIds = new Set(jobs.filter((j) => j.kind === 'model' && j.group).map((j) => j.group!));
  const modelJobs = jobs.filter((job) => job.kind === 'model' || (job.kind === 'engine' && job.group && modelGroupIds.has(job.group)));

  // One click puts a broken engine right: the same build, downloaded again into
  // a clean folder. The server is stopped by the host just before the swap.
  // The CUDA upgrade takes the same path: a different build, downloaded into
  // its own folder, swapped in when it lands. So does the update of an old
  // engine: the installed build again, at the pinned release.
  const reinstall = async (buildId: string | undefined, started: string) => {
    if (!buildId) return;
    const res = await runtimeDownload.run(() => window.nekko.engineInstall(buildId));
    if (!res) return;
    pushToast(res.ok ? 'info' : 'error', res.ok ? started : res.message);
    await refresh();
  };

  // "Get newest llama.cpp": install the latest published release via
  // engine:installLatest rather than overloading the build id.
  const installLatest = async (started: string) => {
    const res = await runtimeDownload.run(() => window.nekko.engineInstallLatest());
    if (!res) return;
    pushToast(res.ok ? 'info' : 'error', res.ok ? started : res.message);
    await refresh();
  };

  const toggle = async () => {
    setBusy(running ? 'stopping' : 'starting');
    const res = running
      ? await window.nekko.runtimeStop(PROVIDER_ID, true).catch((e: Error) => ({ ok: false, message: e.message }))
      : await window.nekko.runtimeStart(PROVIDER_ID).catch((e: Error) => ({ error: e.message }));
    setBusy(null);
    // `runtimeStart` answers with a status or an error; `runtimeStop` with ok +
    // a message. Both failure shapes end up in the same toast.
    const failure =
      'error' in res ? (res as { error: string }).error : 'ok' in res && !res.ok ? res.message : null;
    if (failure) {
      pushToast('error', failure);
      showLog();
    }
    await refresh();
    onProvidersChanged();
  };

  // Lives outside the settings accordion on purpose: it is part of "is the
  // server on", not part of its configuration, and a finished download flips
  // it on automatically.
  const saveAutoStart = async (on: boolean) => {
    try {
      await window.nekko.engineSettingsSave({ autoStart: on });
      await refresh();
    } catch (e) {
      pushToast('error', (e as Error).message);
    }
  };

  const address = `http://127.0.0.1:${status.settings.port}/v1`;

  return (
    <section className="min-w-0 space-y-8">
      {error && <ServiceLoadState label={tx('model server')} error={error} retry={refresh} />}
      {/* The agent server is in Settings > Connectors and tools: this page is about models. */}
      {/* One raised panel, like Engines and System models above it: the
          header, the server's settings behind Configure, and the models in
          memory, open by default. */}
      <div className="fold-panel" data-open={serverOpen ? '' : undefined} data-model-server-panel>
      {/* The header is the server's whole state: the dot and the Serving
          switch say whether it is up, the address is what other apps point
          at, and Configure (beside the title) holds everything else. There used to be a
          "Running" row under it repeating the switch. A click on the header's
          empty space folds it, like the other panels' headers. */}
      <div
        className="fold-panel-head"
        data-model-server
        onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a, input, select, label')) setServerOpen((o) => !o); }}
      >
        <StatusDot running={running && installed} busy={busy !== null} />
        {/* The header stays: it is the server's state. Folded beneath it are the loaded models. */}
        <h2 className="m-0">
          <button type="button" className="fold-panel-title" aria-expanded={serverOpen} onClick={() => setServerOpen((o) => !o)}>
            {tx('Model server')}
            <ChevronIcon className="fold-panel-chevron" aria-hidden="true" />
          </button>
        </h2>
        <button
          type="button"
          className={`btn btn-ghost gap-2 text-xs ${configOpen ? 'text-accent' : ''}`}
          aria-expanded={configOpen}
          aria-controls="model-server-configure"
          title={tx('Server settings, runtimes and logs')}
          data-icon-hover
          data-model-server-configure
          onClick={() => setConfigOpen((o) => !o)}
        >
          <SettingsIcon className="h-4 w-4" />
          {tx('Configure')}
        </button>
        {!serverOpen && status.resident.length > 0 && <span className="text-xs text-ink-faint">{tx('{n} loaded', { n: status.resident.length })}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
          {installed && running && <AddressPill address={address} />}
          {installed && <UseWithOpenClaw />}
          <ServerPowerSwitch
            running={running}
            busy={busy !== null}
            unavailable={installed ? undefined : tx('Not installed')}
            onToggle={() => void toggle()}
            labelWhat="model server"
          />
          <label
            className="flex items-center gap-2 text-xs text-ink-soft"
            title={tx('Bring the engine up when the app opens')}
          >
            {tx('Start Server on Nekko Launch')}
            <Toggle
              value={status.settings.autoStart}
              onChange={(v) => void saveAutoStart(v)}
              label={tx('Start the model server with Nekko')}
            />
          </label>
        </div>
      </div>

      {/* Server settings and logs: what you reach for when setting
          the server up or when a start fails, folded behind Configure. It
          opens itself when a start fails, on the logs. */}
      <div id="model-server-configure" className="library-fold px-5" data-open={configOpen ? '' : undefined} inert={!configOpen}>
        <div>
          <div className="mt-(--q-inline) mb-(--q-pad) space-y-(--q-group) border-t border-line pt-(--q-group)" data-model-server-config>
            <Shown id="engine">
              <section>
                <h3 className="quiet-group-label">{tx('Server')}</h3>
                <div className="mt-(--q-heading)">
                  <EngineServerSettings settings={status.settings} install={install} running={running} onChanged={() => { void refresh(); onProvidersChanged(); }} />
                </div>
              </section>
            </Shown>
            {/* The engine's own output: when a start fails this is where you look. */}
            <section ref={logRef}>
              <h3 className="quiet-group-label">{tx('Server logs')}</h3>
              {status.log.length > 0 ? (
                <pre className="mt-(--q-heading) max-h-40 overflow-auto rounded bg-[color-mix(in_srgb,var(--ink-faint)_8%,transparent)] p-2 font-mono text-2xs">
                  {status.log.join('\n')}
                </pre>
              ) : (
                <p className="mt-(--q-heading) text-xs text-ink-faint">{tx('Nothing logged yet.')}</p>
              )}
            </section>
          </div>
        </div>
      </div>

      {/* The install card used to be the *whole* card until an engine existed,
          which hid the library behind it — so a machine with twenty models
          already on it showed "not installed" and nothing else. What we have is
          true whether or not the runtime is downloaded; only running it isn't. */}
      {!install.binPath && <div className="min-w-0 px-5 pb-(--q-pad)"><EngineInstallCard install={install} onChanged={refresh} /></div>}

      {/* Notices about the engine itself, shown folded or open. */}
      <div className="min-w-0 px-5 not-empty:pb-(--q-pad)" data-model-server-notices>
        {installed && (
          <>

            {notice === 'repair' && install.problem && (
              <div
                role="alert"
                className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border p-3"
                style={{ borderColor: 'var(--warning)' }}
              >
                <p className="min-w-0 flex-1 text-xs">{install.problem.message}</p>
                <button
                  className="btn btn-primary py-1 text-xs"
                  onClick={() => void reinstall(install.problem?.repairBuildId, tx('Repairing the engine. Models will use your graphics card once it finishes.'))}
                  disabled={repairing}
                >
                  {repairing ? tx('Downloading…') : tx('Repair engine')}
                </button>
              </div>
            )}

            {notice === 'switch' && install.upgrade && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border p-3" style={{ borderColor: 'var(--line)' }}>
                <p className="min-w-0 flex-1 text-xs text-ink-soft">{install.upgrade.message}</p>
                <button
                  className="btn py-1 text-xs"
                  onClick={() => void reinstall(install.upgrade?.buildId, tx('Downloading the CUDA engine. Nekko switches to it once it finishes.'))}
                  disabled={repairing}
                >
                  {repairing ? tx('Downloading…') : tx('Switch to CUDA')}
                </button>
              </div>
            )}

            {notice === 'update' && install.outdated && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border p-3" style={{ borderColor: 'var(--line)' }}>
                <p className="min-w-0 flex-1 text-xs text-ink-soft">{engineUpdateText(install.outdated, needNewer)}</p>
                <button
                  className="btn py-1 text-xs"
                  onClick={() => void reinstall(install.outdated?.buildId, tx('Updating the engine. The server stops while it swaps in, so switch it back on once it finishes.'))}
                  disabled={repairing}
                >
                  {repairing ? tx('Downloading…') : tx('Update')}
                </button>
              </div>
            )}

            {notice === 'newest-release' && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border p-3" style={{ borderColor: 'var(--line)' }}>
                <p className="min-w-0 flex-1 text-xs text-ink-soft">
                  {engineNewestReleaseText(modelsAtPin)}
                  {' '}
                  {tx('Installing the latest llama.cpp release from GitHub may fix it.')}
                </p>
                <button
                  className="btn py-1 text-xs"
                  onClick={() => void installLatest(tx('Fetching the latest llama.cpp release. The server stops while it swaps in; switch it back on once it finishes.'))}
                  disabled={repairing}
                  data-newest-release
                >
                  {repairing ? tx('Downloading…') : tx('Get newest llama.cpp')}
                </button>
              </div>
            )}

            {install.binPath && <EngineUpdateStatus download={runtimeDownload} onChanged={refresh} />}

            {status.settings.bind === 'lan' && running && <NetworkAskNote id="model-server-lan" />}
            {status.settings.bind === 'lan' && running && !waitsForNetwork && (
              <p className="mt-2 text-xs" style={{ color: 'var(--warning)' }}>
                Reachable from your whole network on port {status.settings.port}
                {status.settings.apiKey ? ', and a key is required.' : '. No key is set, so anything on it can use your models.'}
              </p>
            )}
          </>
        )}
      </div>
      {/* What is running leads: "is it loaded, and how much does it hold" is
          the question a load click is really asking. Open by default, with
          its empty line when nothing is in memory. */}
      {installed && serverOpen && (
        <div className="fold-panel-body">
          <ErrorBoundary label="Running models">
            <ResidentModels providerId={PROVIDER_ID} airllmBackend={status.airllmInstall?.available[0]?.backend} resident={status.resident} loading={status.loading} models={models} settings={status.settings} memory={status.memory} onChanged={refresh} />
          </ErrorBoundary>
        </div>
      )}
      </div>
      {/* Models and Decision models are raised panels like Engines and the
          Model server above: the header row folds each, Models starts open. */}
      <details data-models-section="library" className="fold-panel mt-(--q-group)" open>
        <summary className="fold-panel-head">
          <span className="fold-panel-title"><ChevronIcon className="fold-panel-chevron" aria-hidden="true" />{tx('Models')}</span>
          <span className="ml-auto text-xs text-ink-faint" data-fold-summary>{tx('{n} on this machine', { n: models.length })}</span>
        </summary>
        <div className="fold-panel-body">
          <ErrorBoundary label="Model folders">
            <ModelFolders models={models} onChanged={refresh} />
          </ErrorBoundary>
          <div className="mt-(--q-group)">
            <ErrorBoundary label="Model library">
              <ModelsHome
                providerId={PROVIDER_ID}
                models={models}
                jobs={modelJobs}
                canLoad={installed}
                memory={status.memory}
                resident={status.resident}
                settings={status.settings}
                onChanged={refresh}
                onOpenModel={onOpenModel}
                mlx={Boolean(status.mlxInstall?.available.length)}
                airllmBackend={status.airllmInstall?.available[0]?.backend}
                engines={status.engines}
              />
            </ErrorBoundary>
          </div>
        </div>
      </details>

      <details data-decisions-subgroup className="fold-panel mt-(--q-section)">
        <summary className="fold-panel-head">
          <span className="fold-panel-title"><ChevronIcon className="fold-panel-chevron" aria-hidden="true" />{tx('Decision models')}</span>
          <span className="ml-auto text-xs text-ink-faint" data-fold-summary>{tx('Routing, triage and guardrails')}</span>
        </summary>
        <div className="fold-panel-body">
          <ErrorBoundary label="Decision models">
            <DecisionModels />
          </ErrorBoundary>
        </div>
      </details>
    </section>
  );
}

/** The address, one click from the clipboard: it is what other tools need. */
function AddressPill({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      className="inline-flex items-center gap-2 rounded-full border px-2 py-1 font-mono text-2xs text-ink-faint hover:text-ink"
      style={{ borderColor: 'var(--line)' }}
      title={tx('Copy the address other tools should point at')}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(address);
          setCopied(true);
        } catch {
          /* clipboard denied, nothing worth surfacing */
        }
      }}
    >
      {address}
      {copied ? (
        <span style={{ color: 'var(--success)' }}>
          <CheckIcon className="h-3 w-3" />
        </span>
      ) : (
        <CopyIcon className="h-3 w-3" />
      )}
    </button>
  );
}

function StatusDot({ running, busy }: { running: boolean; busy: boolean }) {
  const color = busy ? 'var(--warning)' : running ? 'var(--accent)' : 'var(--ink-faint)';
  return (
    <span
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ background: color, opacity: busy ? 0.7 : 1 }}
      aria-hidden
    />
  );
}
