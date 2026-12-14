import React, { useEffect, useRef, useState } from 'react';
import type { WorktreeOutput, WorktreeOutputPreview } from '@nekko-agent/shared';
import { formatBytes } from './storageFormat.js';

export function useWorktreeOutputsAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let closed = false;
    void window.nekko.worktreeOutputs?.({ action: 'available' }).then((ok) => { if (!closed) setAvailable(ok === true); }).catch(() => {});
    return () => { closed = true; };
  }, []);
  return available;
}

/** An output-only confirmation, independent of the checkout-removal flow. */
export function WorktreeOutputs({ onClose, onBusy, onChanged }: { onClose: () => void; onBusy: (busy: boolean) => void; onChanged: () => void }) {
  const [preview, setPreview] = useState<WorktreeOutputPreview>();
  const [picked, setPicked] = useState<WorktreeOutput>();
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    let closed = false;
    void window.nekko.worktreeOutputs!({ action: 'preview' }).then((value) => {
      if (closed) return;
      if (!Array.isArray(value?.offered)) throw new Error('No build output preview returned.');
      setPreview(value);
    }).catch((e: unknown) => { if (!closed) setError(String((e as Error)?.message ?? e)); });
    return () => { closed = true; };
  }, []);

  const clean = async () => {
    if (!picked || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    onBusy(true);
    try {
      const { files, freed, complete } = await window.nekko.worktreeOutputs!({ action: 'clean', root: picked.root, token: picked.token });
      if (files > 0) onChanged();
      if (complete) setResult(`Freed about ${formatBytes(freed)}. The checkout is still here.`);
      else setError(files ? `Freed about ${formatBytes(freed)} before the output changed. The checkout is still here. Check again.` : 'The output changed. Nothing was cleaned. Check again.');
    } catch (e) { setError(String((e as Error)?.message ?? e)); }
    finally { onBusy(false); setBusy(false); }
  };

  const ended = !!(result || error);
  return (
    <section data-worktree-outputs aria-label="Clean build output" className="mx-3 mb-(--q-inline) grid gap-(--q-inline) px-4 py-(--q-inline)">
      <h3 className="text-sm font-semibold">Clean build output</h3>
      {error ? <p role="alert" className="text-xs text-warning-text">{error}</p>
        : result ? <p role="status" className="text-sm">{result}</p>
          : !preview ? <p role="status" className="text-xs text-ink-soft">Checking for rebuildable output…</p>
            : <>
              <p className="text-xs text-ink-soft">Rust can rebuild these caches. Your checkout stays.</p>
              {preview.offered.length ? <fieldset className="grid max-h-[220px] gap-(--q-inline) overflow-auto" disabled={busy}>
                <legend className="sr-only">Choose a checkout</legend>
                {preview.offered.map((item) => <label key={item.token} className="quiet-row grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 px-2 py-1 text-sm">
                  <input type="radio" name="clean-build-output" className="mt-1 accent-(--accent)" checked={picked === item} onChange={() => setPicked(item)} />
                  <span className="min-w-0" title={item.root}><span className="block truncate">{item.root}</span><span className="block break-all font-mono text-xs text-ink-soft">{item.path}</span></span>
                  <span className="font-mono text-xs text-ink-soft">{formatBytes(item.bytes)}</span>
                </label>)}
              </fieldset> : <p role="status" className="text-sm">No build output can be cleaned right now.</p>}
              {preview.kept > 0 && <p className="text-xs text-ink-soft">{preview.kept} {preview.kept === 1 ? 'checkout kept' : 'checkouts kept'}: in use or not safe to clean.</p>}
            </>}
      {picked && !ended && <div role="alertdialog" aria-label="Confirm build output cleanup" className="grid gap-(--q-inline) rounded-xl bg-(--danger-soft) p-4">
        <p className="text-sm">Clean about {formatBytes(picked.bytes)} of build output from <strong>{picked.root.split('/').pop()}</strong>?</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost text-xs text-danger-text" disabled={busy} onClick={() => void clean()}>{busy ? 'Cleaning…' : 'Clean build output'}</button>
        </div>
      </div>}
      <button type="button" className="btn btn-ghost w-fit text-xs" disabled={busy} onClick={onClose}>{ended ? 'Done' : 'Cancel'}</button>
    </section>
  );
}
