import { useStore } from '../store.js';
import { ocrProgress, useOcr } from '../useOcr.js';
import { setInstallForFiles } from './InstallForFileDialog.js';
import { Toggle } from './primitives/Toggle.js';
import { formatBytes } from './storageFormat.js';

/** The optional model that reads scans and photos: installed when the user says so, once or for every file, and removed by them only. */
export function OcrSettings() {
  const { status, error, install, cancel, uninstall } = useOcr();
  const always = useStore((s) => s.settings?.installForFiles === true);
  return <section className="mt-(--q-group) min-w-0" aria-label="Scans and photos">
    <h3 className="text-sm font-semibold">Scans and photos</h3>
    <ul className="-mx-2 mt-(--q-inline)">
      <li className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!" data-quiet-row data-ocr-row>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">OvisOCR3</p>
          <p className={`mt-(--q-tight) text-xs ${error ? 'text-danger-text' : 'text-ink-faint'}`} role={error ? 'alert' : undefined}>
            {error || (status?.installing ? ocrProgress(status)
              : `Reads the text in files a model can't, on this computer${status ? ` · ${formatBytes(status.bytes)}` : ''}`)}
          </p>
        </div>
        {status && !status.installed && !status.installing && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void install()}>Install</button>}
        {status?.installing && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void cancel()}>Cancel download</button>}
        {status?.installed && <button type="button" className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text" onClick={() => { if (window.confirm(`Uninstall OvisOCR3? This frees ${formatBytes(status.bytes)}. ${always ? 'After a restart, the next file that needs it installs it again.' : 'You can install it again any time.'}`)) void uninstall(); }}>Uninstall</button>}
      </li>
      <li className="quiet-row min-h-(--q-row) gap-2 px-2!" data-quiet-row data-install-for-files>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Always install what files need</p>
          <p className="mt-(--q-tight) text-xs text-ink-faint">{always ? 'Installs without asking when you attach a file that needs it' : 'Asks first when you attach a file that needs a model'}</p>
        </div>
        <Toggle value={always} label="Always install what files need" onChange={(v) => void setInstallForFiles(v)} />
      </li>
    </ul>
  </section>;
}
