import { useCallback, useEffect, useRef, useState } from 'react';
import type { DownloadJob, EngineStatus, ImageCompanionStatus } from '@nekko-agent/shared';
import { formatBytes } from '../runtimes/verdict.js';
import { FoldSub } from './FoldSub.js';
import { tx, useTexts } from '../../texts.js';

export function photoReadyLabel(runtime: boolean, companions: ImageCompanionStatus | null): string {
  if (!runtime || !companions?.ready) return tx('Finish photo setup');
  const capabilities = companions.capabilities ?? [];
  if (capabilities.includes('video')) return tx('Ready to make short clips (experimental)');
  return capabilities.includes('create') && capabilities.includes('edit') ? tx('Ready to create and edit photos')
    : capabilities.includes('edit') ? tx('Ready to edit photos') : tx('Ready to create pictures');
}

function OfficialDecoder({ offer, busy, onInstall }: {
  offer: NonNullable<ImageCompanionStatus['officialDecoder']>;
  busy: boolean;
  onInstall: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  return <FoldSub title={tx('Official VAE (optional)')} meta={formatBytes(offer.bytes)}>
    <div className="space-y-2">
      <a href={offer.licenseUrl} target="_blank" rel="noreferrer" className="text-accent underline">{tx('Read the license terms')}</a>
      <label className="flex items-start gap-2 text-ink-soft">
        <input type="checkbox" className="mt-0.5 accent-accent" checked={accepted} disabled={busy} onChange={e => setAccepted(e.target.checked)} />
        <span>I’ll use the official VAE only for noncommercial research, and I accept the license terms.</span>
      </label>
      <button type="button" className="btn" disabled={!accepted || busy} onClick={() => {
        if (!accepted || busy) return;
        setAccepted(false);
        onInstall();
      }}>{tx('Download official VAE')}</button>
    </div>
  </FoldSub>;
}

/** A local model is a package, not just weights. Readiness includes the engine.
 * Unknown companion sets remain an advanced setup, not a false ready claim. */
export function PhotoPackageStatus({ modelId, onChanged, onDefaults }: {
  modelId: string; onChanged: () => void; onDefaults: (d: ImageCompanionStatus['defaults']) => void;
}) {
  useTexts();
  const [setup, setSetup] = useState<{ engine: EngineStatus; files: ImageCompanionStatus | null } | null>(null);
  const [error, setError] = useState('');
  const [installing, setInstalling] = useState<'default' | 'official' | null>(null);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const lock = useRef(false);
  const live = useRef(false);
  const refresh = useCallback(async () => {
    const [engine, files, downloads] = await Promise.all([window.nekko.engineStatus(), window.nekko.engineImageCompanions(modelId), window.nekko.engineDownloads()]);
    if (live.current) { setSetup({ engine, files }); setJobs(downloads); }
    return { engine, files };
  }, [modelId]);
  useEffect(() => {
    live.current = true;
    void refresh().catch(e => { if (live.current) setError(tx('Could not check photo setup. {message}', { message: e.message })); });
    const off = window.nekko.onDownloadsUpdated(() => { void refresh().catch(() => {}); });
    return () => { live.current = false; off(); };
  }, [refresh]);
  useEffect(() => { if (setup?.files) onDefaults(setup.files.defaults); }, [setup?.files?.setId]);
  const relevant = jobs.filter(j => j.target === modelId && j.id.startsWith('image-companions:') || j.kind === 'engine' && j.id.startsWith('engine:diffusion:'));
  const active = relevant.some(j => ['queued', 'downloading', 'verifying'].includes(j.state));
  const stopped = relevant.find(j => j.state === 'failed' || j.state === 'cancelled');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => { void refresh().catch(() => {}); }, 3000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  const runtime = !!setup?.engine.diffusionInstall?.binPath;
  const ready = runtime && setup?.files?.ready === true;
  const offer = setup?.files?.officialDecoder;
  const busy = installing !== null || active;
  const install = async (choice: 'default' | 'official') => {
    if (!setup || active || lock.current || (choice === 'official' && !offer)) return;
    lock.current = true; setInstalling(choice); setError('');
    try {
      if (!runtime) {
        const build = setup.engine.diffusionInstall?.recommended;
        if (!build) throw Error(tx('No image engine is available for this computer. Check Models → Runtimes.'));
        const result = await window.nekko.engineInstall(build.id, 'diffusion');
        if (!result.ok) throw Error(result.message);
      }
      if (choice === 'official' || (setup.files && !setup.files.ready)) {
        const result = choice === 'official'
          ? await window.nekko.engineDownloadImageCompanions(modelId, { acceptOfficialDecoderLicense: true })
          : await window.nekko.engineDownloadImageCompanions(modelId);
        if (!result.ok) throw Error(result.message);
      }
      await refresh(); onChanged();
    } catch (e) { if (live.current) setError(`${(e as Error).message} ${tx('Downloaded files are kept; retry to finish setup.')}`); }
    finally { lock.current = false; if (live.current) setInstalling(null); }
  };
  return <div className="text-xs" data-photo-package>
    <p className="text-sm font-medium">{setup ? photoReadyLabel(runtime, setup.files) : tx('Checking photo setup…')}</p>
    <p className="mt-1 text-ink-soft">{tx('A photo model needs a few parts. Nekko handles them together: the model, supporting files that understand your words and make the picture, and the image engine that runs it.')}</p>
    <p className="mt-2 text-ink-faint">Generation runs on your Nekko computer. Setup downloads files from Hugging Face and GitHub; it does not send them your prompts or photos.</p>
    {setup && <ul className="mt-3 space-y-1" aria-label={tx('Photo setup checklist')}>
      <li>{tx('✓ Photo model · on this computer')}</li>
      <li>{runtime ? '✓' : '○'} {runtime ? tx('Image engine · installed') : tx('Image engine · download needed')}</li>
      <li>{setup.files?.ready ? '✓' : '○'} {setup.files?.ready ? tx('Supporting files · on this computer') : setup.files ? tx('Supporting files · {size} to download', { size: formatBytes(setup.files.missingBytes) }) : tx('Supporting files · custom setup — not automatically verified')}</li>
    </ul>}
    {!ready && setup && (!runtime || setup.files) && <button type="button" className="btn mt-2" disabled={busy} onClick={() => void install('default')}>{installing === 'default' || (active && !installing) ? tx('Setting up…') : tx('Finish photo setup')}</button>}
    {offer && <div className="mt-2">
      <OfficialDecoder key={offer.licenseUrl} offer={offer} busy={busy} onInstall={() => void install('official')} />
    </div>}
    {installing === 'official' && !active && <p role="status" className="mt-2">{tx('Setting up official VAE…')}</p>}
    {active && <p role="status" className="mt-2">{tx('Downloading setup files… You can follow progress or cancel at the top of the Models list.')}</p>}
    {stopped && !busy && (!ready || offer) && !error && <p role="status" className="mt-2">{tx('Setup stopped. Downloaded files are kept; retry to finish the missing parts.')}</p>}
    {!ready && setup?.files && <p className="mt-2 text-ink-faint">{tx('Supporting-file size excludes the image engine. Downloads and cancellation are at the top of the Models list.')}</p>}
    {error && <p role="alert" className="mt-2 text-danger-text">{error}</p>}
    {!setup && error && <button type="button" className="btn mt-2" onClick={() => { setError(''); void refresh().catch(e => setError(e.message)); }}>{tx('Check again')}</button>}
    {setup?.files && <details className="mt-3 text-ink-faint"><summary className="cursor-pointer">{tx('Package details')}</summary><ul className="mt-2 space-y-1">
      {setup.files.files.map(f => <li className="break-words" key={f.role}>{f.role} · {f.path ? tx('On this computer') : formatBytes(f.bytes)}{f.gated ? ` · ${tx('license approval required')}` : ''}{f.usingFallback ? ` · ${tx('compact fallback; detail may be softer')}` : ''}</li>)}
    </ul></details>}
  </div>;
}
