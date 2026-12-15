import { useEffect, useRef, useState } from 'react';
import { mediaKindOf, type AttachmentInspection, type ModelMediaSupport } from '@nekko-agent/shared';
import { attachmentReading, isPdf } from '../composerAttachments.js';
import { CloseIcon } from '../icons.js';
import { ocrProgress, useOcr } from '../useOcr.js';
import { AttachmentChip } from './AttachmentChip.js';
import { formatBytes } from './storageFormat.js';

/** "Not now" holds until the app restarts; Models always has the install. */
let declined = false;

type Found = Record<string, AttachmentInspection | null>;

/** The files attached to the chat. One only OCR can read offers to install it. */
export function AttachedFiles({ paths, support, opensFiles, notes, onRemove }: {
  paths: string[];
  support: ModelMediaSupport;
  /** The engine opens photos and PDFs from their path itself (Claude Code). */
  opensFiles: boolean;
  /** Why a file was attached by path (too large to preview). */
  notes: Record<string, string>;
  onRemove: (path: string) => void;
}) {
  const [inspected, setInspected] = useState<Found>({});
  const [recognized, setRecognized] = useState<Found>({});
  const asked = useRef(new Set<string>());
  const [hidden, setHidden] = useState(declined);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const scan = (path: string) => isPdf(path) && inspected[path]?.state === 'scan';
  const photo = (path: string) => mediaKindOf(path) === 'image';
  const wanted = opensFiles ? [] : paths.filter((p) => scan(p) || photo(p));
  const ocr = useOcr(wanted.length > 0);
  const installed = ocr.status?.installed === true;

  const pdfs = paths.filter(isPdf).join('\n');
  useEffect(() => {
    for (const path of pdfs ? pdfs.split('\n') : []) {
      // A check that fails leaves the chip plain; the turn says what went wrong.
      window.nekko.inspectAttachment(path).then((found) => { if (live.current) setInspected((all) => ({ ...all, [path]: found })); }, () => {});
    }
  }, [pdfs]);

  // Read on attach, so the message does not wait for it.
  const toRead = wanted.join('\n');
  useEffect(() => {
    if (!installed) { asked.current.clear(); setRecognized({}); return; }
    for (const path of toRead ? toRead.split('\n') : []) {
      if (asked.current.has(path)) continue;
      asked.current.add(path);
      window.nekko.ocrRead(path).then(
        (found) => { if (live.current) setRecognized((all) => ({ ...all, [path]: found })); },
        (e: Error) => { if (live.current) setRecognized((all) => ({ ...all, [path]: { state: 'unreadable', reason: e.message } })); },
      );
    }
  }, [installed, toRead]);

  const offer = ocr.status && !installed && (ocr.status.installing || !hidden)
    && wanted.some((p) => scan(p) || support.image === 'no');
  return <>
    {paths.map((path) => (
      <AttachmentChip
        key={path}
        path={path}
        reading={attachmentReading(path, {
          support, opensFiles, note: notes[path], inspection: inspected[path],
          ocr: installed && wanted.includes(path) ? recognized[path] ?? 'reading' : undefined,
        })}
        onRemove={() => onRemove(path)}
      />
    ))}
    {offer && ocr.status && (
      <div className="flex min-h-7 basis-full items-center gap-2 text-xs text-ink-soft" data-ocr-offer>
        <span className="min-w-0" role={ocr.error ? 'alert' : undefined}>
          {ocr.status.installing ? ocrProgress(ocr.status)
            : ocr.error || `Nekko can read the text in scans and photos on this computer. ${formatBytes(ocr.status.bytes)} download.`}
        </span>
        {ocr.status.installing
          ? <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void ocr.cancel()}>Cancel</button>
          : <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void ocr.install()}>{ocr.error ? 'Try again' : 'Install'}</button>}
        {!ocr.status.installing && (
          <button type="button" className="rounded opacity-60 hover:opacity-100" title="Not now. Install it any time from Models > System models." aria-label="Not now" onClick={() => { declined = true; setHidden(true); }}>
            <CloseIcon className="h-3 w-3" />
          </button>
        )}
      </div>
    )}
  </>;
}
