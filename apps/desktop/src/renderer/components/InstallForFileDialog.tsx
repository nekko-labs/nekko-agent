import { useRef, useState } from 'react';
import type { OcrStatus } from '@nekko-agent/shared';
import { attachmentName } from '../composerAttachments.js';
import { useStore } from '../store.js';
import { Modal } from './primitives/Modal.js';
import { formatBytes } from './storageFormat.js';

/** Save whether what a file needs installs without asking (`installForFiles`). False when it could not be saved. */
export async function setInstallForFiles(on: boolean): Promise<boolean> {
  try {
    useStore.setState({ settings: await window.nekko.updateSettings({ installForFiles: on }) });
    return true;
  } catch (e) {
    useStore.getState().pushToast('error', `Could not save the setting: ${(e as Error).message}`);
    return false;
  }
}

/** Asked when a file is attached that only an optional model can read. */
export function InstallForFileDialog({ files, status, onInstall, onClose }: {
  files: string[];
  status: OcrStatus;
  onInstall: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Focus starts on the question: Enter from someone still typing must not answer it.
  const question = useRef<HTMLHeadingElement>(null);
  const one = files.length === 1;
  const always = async () => {
    setBusy(true);
    const saved = await setInstallForFiles(true);
    setBusy(false);
    if (saved) onInstall();
  };
  return <Modal title={`Install a model to read ${one ? 'this file' : 'these files'}?`} labelledBy="install-for-file-title" initialFocus={question} onClose={onClose} closeOnEscape={!busy} closeOnScrimClick={false}
    className="w-[calc(100%-32px)] max-w-md rounded-xl bg-surface p-5 shadow-(--shadow-float)">
    <div data-install-for-file>
      <h2 id="install-for-file-title" ref={question} tabIndex={-1} className="text-base font-semibold outline-hidden">Install a model to read {one ? 'this file' : 'these files'}?</h2>
      <p className="mt-(--q-inline) text-sm text-ink-soft">
        <span className="break-words text-ink">{files.length > 2 ? `${files.length} files` : files.map(attachmentName).join(' and ')}</span>
        {one ? ' is a picture' : ' are pictures'} your chat model can't read. OvisOCR3 reads the text on this computer. {formatBytes(status.bytes)} download.
      </p>
      <p className="mt-(--q-inline) text-xs text-ink-faint">Always install also covers what later files need. Change it in Models, under System models.</p>
      <div className="mt-(--q-group) flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Not now</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void always()}>Always install</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onInstall}>Install</button>
      </div>
    </div>
  </Modal>;
}
