import { useEffect, useState } from 'react';
import type { AttachmentInspection, ModelMediaSupport } from '@nekko-agent/shared';
import { attachmentName, attachmentReading, isPdf } from '../composerAttachments.js';
import { CloseIcon, FileIcon } from '../icons.js';

/** A file attached to the chat, and what the selected model gets from it. */
export function AttachmentChip({ path, support, opensFiles, note, onRemove }: {
  path: string;
  support: ModelMediaSupport;
  /** The engine opens photos and PDFs from their path itself (Claude Code). */
  opensFiles: boolean;
  /** Why this file was attached by path (too large to preview). */
  note?: string;
  onRemove: () => void;
}) {
  const [inspection, setInspection] = useState<AttachmentInspection | null>();
  useEffect(() => {
    if (!isPdf(path)) return;
    let live = true;
    // A check that fails leaves the chip plain; the turn says what went wrong.
    window.nekko.inspectAttachment(path).then((found) => { if (live) setInspection(found); }, () => {});
    return () => { live = false; };
  }, [path]);
  const { reads, label, detail } = attachmentReading(path, { support, inspection, opensFiles, note });
  const name = attachmentName(path);
  return (
    <span
      className={`composer-media-in group inline-flex h-7 max-w-[260px] shrink-0 items-center gap-2 rounded-lg border px-2 text-xs ${reads ? 'border-line text-ink-soft' : 'border-dashed border-line text-ink-faint'}`}
      title={detail ? `${path}\n${detail}` : path}
      data-composer-file
    >
      <FileIcon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{name}</span>
      {label && <span className="shrink-0 text-xs text-ink-faint">{label}</span>}
      <button
        className="ml-0.5 shrink-0 rounded opacity-60 hover:opacity-100"
        onClick={onRemove}
        title="Remove file"
        aria-label={`Remove ${name}`}
      >
        <CloseIcon className="h-3 w-3" />
      </button>
    </span>
  );
}
