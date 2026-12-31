import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogModel, CatalogModelDetail, CatalogQuant, ComputerModelsChannel, ComputerStatus, DownloadJob, LocalModel } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { managesModels, useComputerChoices } from '../../computerChoices.js';
import { DownloadIcon, SearchIcon } from '../../icons.js';
import { formatBytes, formatCount } from '../runtimes/verdict.js';
import { ComputerModelServer, type ComputerModelServerSettings } from '../MonitorsDock.js';
import { Group, Row } from '../primitives/Quiet.js';
import { DownloadRows, listedDownloads } from './DownloadsPanel.js';
import { isActive } from './downloadGroups.js';
import { ENGINE_PROVIDER_ID } from './localModelShortcuts.js';
import { ModelRowActions, useModelRowActions } from './ModelRowActions.js';
import { localTypeLabel } from './modelFacts.js';
import { tx, useTexts } from '../../texts.js';

type Installed = LocalModel & { loaded: boolean };
interface Server { running?: boolean; resident?: { id: string }[]; settings?: ComputerModelServerSettings }

const failure = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The models of a connected computer, managed from here. Only a computer on
 * this same Nekko Cloud account answers (its own gate decides); for any other
 * the page says what is missing.
 */
export function ComputerModels({ computer }: { computer: ComputerStatus }) {
  useTexts();
  if (computer.state !== 'online') return <p className="text-sm text-ink-soft">{tx('{name} is offline. Its models show here when it is back.', { name: computer.name })}</p>;
  if (!managesModels(computer)) return <p className="max-w-prose text-sm text-ink-soft" data-computer-models-denied>{tx('You can use the models on {name}, but not manage them from here. Sign in to the same Nekko Cloud account on both computers, and update Nekko Agent on {name}.', { name: computer.name })}</p>;
  return <OwnComputerModels key={computer.id} computer={computer} />;
}

function OwnComputerModels({ computer }: { computer: ComputerStatus }) {
  const { id, name } = computer;
  const [models, setModels] = useState<Installed[] | null>(null);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [server, setServer] = useState<Server | null>(null);
  const [error, setError] = useState<string | null>(null);
  const call = useCallback((channel: ComputerModelsChannel, args?: unknown[]) => window.nekko.computerModels(id, channel, args), [id]);
  const refresh = useCallback(async () => {
    try {
      const [m, d, s] = await Promise.all([call('engine:models'), call('engine:downloads'), window.nekko.computerEngineStatus(id)]);
      setModels(Array.isArray(m) ? m as Installed[] : []);
      setJobs(Array.isArray(d) ? d as DownloadJob[] : []);
      setServer(s as Server | null);
      setError(null);
    } catch (e) { setError(failure(e)); }
  }, [call, id]);
  const downloading = jobs.some((j) => isActive(j.state));
  useEffect(() => { void refresh(); }, [refresh]);
  // Its news does not reach this window, so the page asks: often while a file is coming down, and not while hidden.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, downloading ? 2000 : 6000);
    return () => clearInterval(t);
  }, [refresh, downloading]);
  useComputerChoices(id);
  const actions = useModelRowActions(ENGINE_PROVIDER_ID, refresh, computer);
  const toast = useStore((s) => s.pushToast);
  const change = (channel: 'model:load' | 'engine:unloadAll' | 'engine:settings', args: unknown[] = []) => {
    void window.nekko.computerModelServer(id, channel, args).catch((e) => toast('error', failure(e))).finally(() => void refresh());
  };
  const download = async (repo: string, quant: CatalogQuant) => {
    try {
      const r = await call('engine:downloadModel', [repo, quant.label]) as { ok: boolean; message: string };
      toast(r.ok ? 'success' : 'error', r.ok ? tx('Downloading to {name}.', { name }) : r.message);
    } catch (e) { toast('error', failure(e)); }
    await refresh();
  };
  if (!models) return <p className="text-sm text-ink-soft" role={error ? 'alert' : 'status'}>{error ?? tx('Loading models…')}</p>;
  return <div className="space-y-(--q-section)" data-computer-models={id}>
    {error && <p className="text-sm text-danger-text" role="alert">{error}</p>}
    <Group title={tx('Models on {name}', { name })} meta={models.length ? String(models.length) : undefined}>
      <DownloadRows groups={listedDownloads(jobs.filter((j) => j.kind === 'model'))} onChanged={() => void refresh()}
        api={{ engineCancelDownload: (job) => call('engine:cancelDownload', [job]), engineDismissDownload: (job) => call('engine:dismissDownload', [job]) }} />
      {models.length === 0 && <p className="text-sm text-ink-faint">{tx('No models there yet. Search below to add one.')}</p>}
      {models.map((m) => <Row key={m.id} title={m.name} data-computer-model={m.id}
        detail={[localTypeLabel(m), m.sizeBytes ? formatBytes(m.sizeBytes) : null].filter(Boolean).join(' · ')}
        meta={m.loaded ? <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--success)' }} aria-hidden="true" />{tx('Loaded')}</span> : undefined}
        trailing={<ModelRowActions model={m} actions={actions} />} />)}
    </Group>
    <AddModel call={call} name={name} models={models} onDownload={download} />
    {server?.running && server.settings && <Group title={tx('Model server')}>
      <div className="max-w-md text-xs"><ComputerModelServer id={id} server={server.settings} resident={(server.resident ?? []).map((r) => r.id)} change={change} /></div>
    </Group>}
  </div>;
}

/** Hugging Face, searched by that computer; a result opens to its builds, sized for the download. */
function AddModel({ call, name, models, onDownload }: {
  call: (channel: ComputerModelsChannel, args?: unknown[]) => Promise<unknown>;
  name: string; models: Installed[]; onDownload: (repo: string, quant: CatalogQuant) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<CatalogModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<CatalogModelDetail | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const q = query.trim();
  useEffect(() => {
    setFound(null);
    setError(null);
    setOpen(null);
    if (q.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      call('engine:catalog', [q]).then((r) => { if (live) setFound(Array.isArray(r) ? r as CatalogModel[] : []); }, (e) => { if (live) setError(failure(e)); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [q, call]);
  const wanted = useRef<string | null>(null);
  const show = async (repo: string) => {
    const next = open === repo ? null : repo;
    wanted.current = next;
    setOpen(next);
    setDetail(null);
    if (!next) return;
    try {
      const page = await call('engine:catalogDetail', [repo]) as CatalogModelDetail | null;
      if (wanted.current === repo) setDetail(page);
    } catch (e) { if (wanted.current === repo) setError(failure(e)); }
  };
  const start = async (repo: string, quant: CatalogQuant) => {
    setStarting(`${repo}:${quant.label}`);
    try { await onDownload(repo, quant); } finally { setStarting(null); }
  };
  return <Group title={tx('Add a model to {name}', { name })}>
    <label className="relative block max-w-xl">
      <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
      <input className="quiet-field w-full text-sm" style={{ paddingLeft: 36 }} value={query} placeholder={tx('Search Hugging Face')} aria-label={tx('Search Hugging Face')} onChange={(e) => setQuery(e.target.value)} />
    </label>
    {error && <p className="mt-(--q-inline) text-sm text-danger-text" role="alert">{error}</p>}
    {q.length >= 2 && !found && !error && <p className="mt-(--q-inline) text-sm text-ink-faint" role="status">{tx('Searching…')}</p>}
    {found?.length === 0 && <p className="mt-(--q-inline) text-sm text-ink-faint">{tx('No models match.')}</p>}
    {found?.map((m) => <div key={m.id}>
      <Row title={m.name} detail={[m.owner, m.downloads ? tx('{n} downloads', { n: formatCount(m.downloads) }) : null].filter(Boolean).join(' · ')} onClick={() => void show(m.id)} aria-expanded={open === m.id} data-computer-catalog={m.id} />
      {open === m.id && <div className="pl-4">
        {!detail ? !error && <p className="px-3 py-2 text-sm text-ink-faint" role="status">{tx('Loading…')}</p>
          : detail.quants.filter((x) => !x.companion).map((x) => {
            const here = models.some((i) => i.sourceRepo === m.id && i.path.replace(/\\/g, '/').endsWith(`/${x.file.split('/').pop()}`));
            return <Row key={x.file} title={x.label} detail={x.sizeBytes ? formatBytes(x.sizeBytes) : undefined}
              trailing={here ? <span className="px-3 text-xs text-ink-faint">{tx('Installed')}</span>
                : x.stock === false ? <span className="px-3 text-xs text-ink-faint">{tx("Can't run there")}</span>
                  : <button type="button" className="btn btn-ghost py-1 text-xs text-accent" disabled={starting !== null} aria-label={tx('Download {name}', { name: `${m.name} ${x.label}` })} onClick={() => void start(m.id, x)}>
                    <DownloadIcon className="mr-1 inline h-3 w-3" />{tx('Download')}
                  </button>} />;
          })}
      </div>}
    </div>)}
  </Group>;
}
