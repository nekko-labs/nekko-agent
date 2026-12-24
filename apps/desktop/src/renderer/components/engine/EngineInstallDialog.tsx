import { useId, useRef } from 'react';
import type { EngineInstallPreview } from '@nekko-agent/shared';
import { Modal } from '../primitives/Modal.js';
import { formatBytes } from '../runtimes/verdict.js';
import { tx, useTexts } from '../../texts.js';

/** What the confirmation says about one install, from the daemon's preview and nothing else. */
export interface InstallSummary {
  /** "About 2.7 GB of disk space", or null while the size is unknown. */
  space: string | null;
  /** Each part the install downloads, with its size. */
  parts: Array<{ name: string; size: string }>;
  /** One line on what comes with the engine. */
  note: string;
}

export function installSummary(name: string, preview: EngineInstallPreview | null): InstallSummary {
  if (!preview) return { space: null, parts: [], note: tx('Nekko could not read what {name} needs. It installs whatever its release lists.', { name }) };
  const parts = preview.files.map((f) => ({ name: f.name, size: formatBytes(f.sizeBytes) }));
  return {
    space: preview.sizeBytes > 0 ? tx('About {size} of disk space', { size: formatBytes(preview.sizeBytes) }) : null,
    parts,
    note: parts.length > 1
      ? tx("{name} and the dependencies it needs go into Nekko's own folder. Uninstall removes them all.", { name })
      : tx("One download, into Nekko's own folder. Uninstall removes it."),
  };
}

/**
 * Asks before an engine is downloaded: how much disk it takes and what it
 * brings with it. Nothing is fetched until Install is pressed.
 */
export function EngineInstallDialog({ name, preview, loading, onInstall, onClose }: {
  name: string;
  preview: EngineInstallPreview | null;
  /** The preview is still being read. */
  loading: boolean;
  onInstall: () => void;
  onClose: () => void;
}) {
  useTexts();
  const titleId = useId();
  const install = useRef<HTMLButtonElement>(null);
  const s = installSummary(name, preview);
  return <Modal title={tx('Install {name}?', { name })} labelledBy={titleId} initialFocus={install} zIndex={100} overlayClassName="p-4"
    className="engine-install-dialog w-full max-w-md rounded-xl border border-line bg-surface p-5 text-ink shadow-(--shadow-float)" onClose={onClose}>
    <div data-engine-install-dialog>
      <h2 id={titleId} className="text-base font-semibold">{tx('Install {name}?', { name })}</h2>
      {loading
        ? <p className="mt-(--q-inline) text-sm text-ink-soft">{tx('Checking what it needs…')}</p>
        : <>
          {s.space && <p className="mt-(--q-inline) text-sm text-ink-soft" data-install-space>{s.space}{preview?.version ? `, ${preview.version}.` : '.'}</p>}
          {s.parts.length > 0 && <>
            <h3 className="quiet-group-label mt-(--q-group)">{tx('Downloads')}</h3>
            <ul className="mt-(--q-heading)" aria-label={tx('What it downloads')}>
              {s.parts.map((p) => <li key={p.name} className="flex min-w-0 items-baseline gap-4 py-1 text-sm" data-install-part>
                <span className="min-w-0 flex-1 wrap-anywhere">{p.name}</span>
                <span className="shrink-0 font-mono text-2xs text-ink-faint">{p.size}</span>
              </li>)}
            </ul>
          </>}
          <p className="mt-(--q-inline) text-xs text-ink-faint">{s.note}</p>
        </>}
      <div className="mt-(--q-group) flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onClose}>{tx('Cancel')}</button>
        <button ref={install} type="button" className="btn btn-primary" disabled={loading} onClick={onInstall} data-install-confirm>{tx('Install')}</button>
      </div>
    </div>
  </Modal>;
}
