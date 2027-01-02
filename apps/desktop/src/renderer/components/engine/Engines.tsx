import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineBuild, EngineInstallPreview, EngineStatus } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { useVisibleInterval } from '../../visibleInterval.js';
import { ChevronIcon } from '../../icons.js';
import { GfDownloadIcon } from '../../gentleface-icons.js';
import { StatusDot } from '../primitives/index.js';
import { formatBytes } from '../runtimes/verdict.js';
import { EngineUpdateStatus } from './EngineUpdateStatus.js';
import { EngineInstallDialog } from './EngineInstallDialog.js';
import { useDownloadAction } from './useDownloadAction.js';
import { engineGroups, engineInUse, type EngineGroup, type EngineRow, type EngineRuntime } from './engineRows.js';
import { tx, useTexts } from '../../texts.js';

/** Matches the model server's own poll, so the page moves at one rhythm. */
const POLL_MS = 6000;

/**
 * What runs the models on this computer, one group per kind of model. Every
 * engine is listed: one is in use, the others this machine can run offer Use
 * or Install, and the ones it cannot run stay, with the reason. Folded until
 * asked for; the fold's one line names the engine in use.
 */
export function Engines({ onChanged }: { onChanged?: () => void }) {
  useTexts();
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [open, setOpen] = useState(false);
  const refresh = useCallback(async () => {
    const next = await window.nekko.engineStatus().catch(() => null);
    if (next) setStatus(next);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useVisibleInterval(() => void refresh(), open ? POLL_MS : null);
  // An engine that finishes installing changes which rows offer what.
  const landed = useRef(0);
  useEffect(() => window.nekko.onDownloadsUpdated((jobs) => {
    const done = jobs.filter((j) => j.kind === 'engine' && j.state === 'done').length;
    if (done !== landed.current) { landed.current = done; void refresh().then(onChanged); }
  }), [refresh, onChanged]);
  const changed = useCallback(() => { void refresh().then(onChanged); }, [refresh, onChanged]);
  const using = engineInUse(status);
  return <details data-models-section="engines" className="fold-panel"
    onToggle={(e) => { const now = e.currentTarget.open; setOpen(now); if (now) void refresh(); }}>
    <summary className="fold-panel-head">
      <span className="fold-panel-title">
        {tx('Engines')}
        <ChevronIcon className="fold-panel-chevron" aria-hidden="true" />
      </span>
      {using && <span className="ml-auto text-xs text-ink-faint" data-engine-in-use>{tx('{engine} in use', { engine: using.name })}</span>}
    </summary>
    <div className="fold-panel-body">
      <EngineGroups groups={engineGroups(status)} builds={status?.diffusionInstall?.available ?? []} loading={!status} open={open} onChanged={changed} />
    </div>
  </details>;
}

/** The block's body, apart from its fold and its data, so a fixture or a test can render any machine's rows. */
export function EngineGroups({ groups, builds = [], loading = false, open = true, onChanged }: {
  groups: EngineGroup[];
  /** The image engine's builds for this machine, offered while it is not installed. */
  builds?: EngineBuild[];
  loading?: boolean;
  /** Sizes are only looked up while the block is open. */
  open?: boolean;
  onChanged: () => void;
}) {
  useTexts();
  return <section className="min-w-0" aria-label={tx('Engines')}>
    <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('What runs your models. Nekko loads a model on the engine in use whenever that engine can run it.')}</p>
    {loading && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Checking engines…')}</p>}
    {groups.map((group) => <div key={group.id} className="mt-(--q-group)" data-engine-group={group.id}>
      <h3 className="quiet-group-label">{group.title}</h3>
      <ul className="-mx-2 mt-(--q-heading)" aria-label={tx('{group} engines', { group: group.title })}>
        {group.rows.map((row) => row.runtime
          ? <ManagedRow key={row.id} row={row} runtime={row.runtime} builds={row.id === 'diffusion' ? builds : []} open={open} onChanged={onChanged} />
          : <RowShell key={row.id} row={row} />)}
      </ul>
    </div>)}
  </section>;
}

/** A row's words: the name, what marks it, and one line under it. Selecting them does what `onSelect` says (install or use). */
function RowShell({ row, children, trailing, onSelect, selectLabel }: { row: EngineRow; children?: React.ReactNode; trailing?: React.ReactNode; onSelect?: () => void; selectLabel?: string }) {
  const words = <>
    <span className={`block text-sm font-medium ${row.disabled ? 'text-ink-faint' : row.inUse ? 'text-accent' : ''}`}>
      {row.name}
      {row.labels.map((label) => <span key={label} className="ml-2 whitespace-nowrap text-xs font-normal text-info-text">{label}</span>)}
      {row.inUse && <span className="ml-2 inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-normal text-ink-soft"><StatusDot tone="success" size={7} />{tx('In use')}</span>}
    </span>
    <span className="mt-(--q-tight) block text-xs text-ink-faint">{row.detail}</span>
  </>;
  // A row that cannot be picked takes no hover wash (`aria-disabled`) and has no actions to reveal.
  return <li className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!" data-quiet-row aria-disabled={row.disabled || undefined}
    data-engine={row.id} data-engine-state={row.disabled ? 'disabled' : row.inUse ? 'in-use' : row.installed ? 'installed' : 'available'}>
    {/* Wide enough to read: in a narrow column the version and the action drop to their own line. */}
    <div className="min-w-0 flex-[1_1_16rem]">
      {onSelect
        ? <button type="button" className="block w-full min-w-0 cursor-pointer text-left" title={selectLabel} onClick={onSelect} data-engine-select>{words}</button>
        : words}
      {children}
    </div>
    {trailing && <div className="flex min-w-0 flex-wrap items-center gap-2">{trailing}</div>}
  </li>;
}

/**
 * An engine Nekko installs itself: a download mark and its size before, its
 * progress during, Use or Uninstall after. Installing always asks first, with
 * the disk space and the parts it brings, read from the install preview.
 */
export function ManagedRow({ row, runtime, builds, open, onChanged, showTransfer = runtime !== 'llama' }: { row: EngineRow; runtime: EngineRuntime; builds: EngineBuild[]; open: boolean; onChanged: () => void; showTransfer?: boolean }) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const download = useDownloadAction({ runtime });
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<EngineInstallPreview | null>(null);
  const [buildId, setBuildId] = useState('');
  const [asking, setAsking] = useState(false);
  const [checked, setChecked] = useState(false);
  const missing = !row.installed && !row.disabled;

  useEffect(() => {
    if (!open || !missing) return;
    let live = true;
    setPreview(null);
    setChecked(false);
    window.nekko.engineInstallPreview(runtime, buildId || undefined)
      .then((p) => { if (live) setPreview(p); })
      .catch(() => undefined)
      .finally(() => { if (live) setChecked(true); });
    return () => { live = false; };
  }, [open, missing, runtime, buildId]);

  const act = async (work: () => Promise<{ ok: boolean; message: string } | null>) => {
    if (busy || download.active) return;
    setBusy(true);
    try {
      const res = await work();
      if (res) pushToast(res.ok ? 'info' : 'error', res.message);
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const install = () => { setAsking(false); void act(() => download.run(async () => {
    // The image engine is installed by build id, which only its release names.
    if (runtime !== 'diffusion') return window.nekko.engineInstall(undefined, runtime);
    const found = preview ?? await window.nekko.engineInstallPreview('diffusion', buildId || undefined);
    if (!found) return { ok: false, message: tx('No matching release could be read. Check the connection and try again.') };
    return window.nekko.engineInstall(found.build.id, 'diffusion');
  })); };
  const uninstall = () => {
    if (!window.confirm(`Remove ${row.name}? Models are kept. Stop the model server first.`)) return;
    void act(() => window.nekko.engineUninstall(runtime));
  };
  const use = () => act(async () => {
    if (row.id !== 'diffusion') await window.nekko.engineSettingsSave({ chatEngine: row.id });
    return null;
  });

  const size = missing && preview ? formatBytes(preview.sizeBytes) : undefined;
  const meta = row.meta ?? size;
  const waiting = busy || download.active;
  const ask = () => { if (!waiting) setAsking(true); };
  const select = row.action === 'install' && !waiting ? ask : row.action === 'use' && !waiting ? () => void use() : undefined;
  const selectLabel = row.action === 'install' ? tx('Install {name}', { name: row.name }) : row.action === 'use' ? tx('Use {name}', { name: row.name }) : undefined;
  return <RowShell row={row} onSelect={select} selectLabel={selectLabel} trailing={<>
    {meta && <span className="font-mono text-2xs text-ink-faint" data-engine-meta>{meta}</span>}
    {missing && builds.length > 1 && <select className="quiet-field py-1 text-xs" aria-label={tx('{name} build', { name: row.name })} disabled={waiting} value={buildId} onChange={(e) => setBuildId(e.target.value)}>
      <option value="">{tx('Recommended build')}</option>
      {builds.map((b) => <option key={b.id} value={b.id}>{b.backend} · {b.requires}</option>)}
    </select>}
    {row.action === 'use' && <button type="button" className="btn btn-ghost py-1 text-xs" disabled={waiting} onClick={() => void use()}>{tx('Use')}</button>}
    {row.action === 'install' && (waiting
      ? <span className="text-xs text-ink-faint" data-engine-installing>{download.active ? tx('Downloading…') : tx('Starting…')}</span>
      : <button type="button" className={`btn ${row.primary ? 'btn-primary' : 'btn-ghost'} px-2! py-1`} aria-label={tx('Install {name}', { name: row.name })} title={tx('Install {name}', { name: row.name })} onClick={ask} data-engine-install>
        <GfDownloadIcon className="h-4 w-4" />
      </button>)}
    {row.removable && <button type="button" className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text" disabled={waiting} onClick={uninstall}>{tx('Uninstall')}</button>}
  </>}>
    {/* On the Models page llama.cpp's transfer already shows under Model server, below. */}
    {showTransfer && <EngineUpdateStatus download={download} onChanged={onChanged} />}
    {asking && <EngineInstallDialog name={row.name} preview={preview} loading={!checked} onInstall={install} onClose={() => setAsking(false)} />}
  </RowShell>;
}
