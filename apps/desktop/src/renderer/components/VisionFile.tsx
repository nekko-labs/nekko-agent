import { useEffect, useRef, useState } from 'react';
import type { DownloadJob } from '@nekko-agent/shared';
import { tx } from '../texts.js';
import { useStore } from '../store.js';
import { AskToInstall } from './InstallForFileDialog.js';
import { formatBytes } from './storageFormat.js';

/** Models already asked about, until the app restarts. */
const answered = new Set<string>();

/** Forget the answers above (tests). */
export function resetVisionAnswers() { answered.clear(); }

const isFor = (modelId: string) => (j: DownloadJob) => j.id.startsWith(`companions:${modelId}:`) && /mmproj/i.test(j.id);
const running = (j: DownloadJob | undefined) => !!j && ['queued', 'downloading', 'verifying'].includes(j.state);

/**
 * Under the composer's photos, for a local model that lacks the file it needs
 * to see them: asks to download it, or downloads it when the user chose that,
 * then shows the progress. A message sent meanwhile is answered once it is here.
 */
export function VisionFile({ modelId, name, photo }: {
  modelId: string;
  name: string;
  /** A photo waits in the composer. */
  photo: boolean;
}) {
  const [offer, setOffer] = useState<{ bytes: number; held: boolean } | null>();
  const [job, setJob] = useState<DownloadJob>();
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [, setAnswers] = useState(0);
  // Always install, answered in the dialog, starts the download itself.
  const asked = useRef(false);
  const always = useStore((s) => s.settings?.installForFiles === true);

  useEffect(() => {
    let live = true;
    const take = (jobs: DownloadJob[]) => { if (live) setJob(jobs.find(isFor(modelId))); };
    const off = window.nekko.onDownloadsUpdated(take);
    window.nekko.engineDownloads().then(take, () => {});
    return () => { live = false; off(); };
  }, [modelId]);

  const busy = running(job);
  useEffect(() => {
    if (!photo || busy) return;
    let live = true;
    window.nekko.engineVisionFile(modelId).then((o) => { if (live) setOffer(o); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [modelId, photo, busy]);

  const answer = () => { answered.add(modelId); setAnswers((n) => n + 1); };
  const download = async () => {
    answer();
    setError('');
    setStarting(true);
    try {
      const r = await window.nekko.engineDownloadCompanions(modelId);
      if (!r.ok) setError(r.message);
    } catch (e) { setError((e as Error).message); }
    setStarting(false);
  };
  const failed = error || (job?.state === 'failed' ? job.message || tx('The download failed.') : '');
  const open = photo && !!offer && !busy && job?.state !== 'done' && !failed;
  const byItself = open && always && !offer.held && !answered.has(modelId) && !asked.current;
  const asks = open && !byItself && !answered.has(modelId);
  useEffect(() => { if (asks) asked.current = true; }, [asks]);
  useEffect(() => {
    if (byItself) void download();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byItself]);

  if (asks) {
    return <AskToInstall title={tx('Download what {name} needs to see photos?', { name })} action={tx('Download')} onInstall={() => void download()} onClose={answer}>
      {tx('It reads only text until it has one more file. {size} download. Send your message any time: the answer comes when the file is here.', { size: formatBytes(offer.bytes) })}
    </AskToInstall>;
  }
  const percent = Math.floor(((job?.receivedBytes ?? 0) / (job?.totalBytes || Infinity)) * 100);
  const line = busy ? tx('Downloading what {name} needs to see photos… {percent}%. It answers when the file is here.', { name, percent })
    : !photo || job?.state === 'done' || starting || byItself ? ''
      : failed || (offer ? tx('{name} needs one more file to see photos. {size} download.', { name, size: formatBytes(offer.bytes) })
        : offer === null ? tx('Nekko found no file that lets {name} see photos. Pick a model that can.', { name }) : '');
  if (!line) return null;
  return <div className="flex min-h-7 shrink-0 items-center gap-2 px-3 py-1 text-xs text-ink-soft" data-vision-file>
    <span className="min-w-0" role={failed && !busy ? 'alert' : undefined}>{line}</span>
    {busy ? <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void window.nekko.engineCancelDownload(job!.id).catch((e: Error) => setError(e.message))}>{tx('Cancel')}</button>
      : (failed || offer) && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void download()}>{failed ? tx('Try again') : tx('Download')}</button>}
  </div>;
}
