import React, { useState } from 'react';
import type { PromptTemplate } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { Modal } from './primitives/Modal.js';
import { download } from './StyleExport.js';

/*
 * One saved prompt as a Style plugin (#5463): the engine writes a .nekko
 * package with the prompt's text and nothing that runs. Whoever installs it
 * reads the whole text first.
 */

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function SharePromptSheet({ prompt, onClose }: { prompt: PromptTemplate; onClose: () => void }) {
  const [name, setName] = useState(prompt.name.slice(0, 60));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const out = await window.nekko.exportPromptPlugin!({ name: name.trim(), text: prompt.body });
      download(out.fileName, out.data);
      useStore.getState().pushToast('success', `Exported ${out.fileName}.`);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Share this prompt" labelledBy="share-prompt-title" onClose={() => { if (!busy) onClose(); }} zIndex={100} overlayClassName="p-4" className="w-full max-w-[440px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-share-prompt>
        <h2 id="share-prompt-title" className="text-base font-semibold">Share this prompt</h2>
        <p className="mt-(--q-tight) text-sm text-ink-soft">
          Saves it as a plugin file to send to someone. They add it in Plugins, with Add plugin, and read the whole text first.
        </p>
        <label className="mt-(--q-group) block text-sm font-medium" htmlFor="share-prompt-name">Name</label>
        <input
          id="share-prompt-name"
          className="input mt-1 w-full"
          value={name}
          maxLength={60}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && name.trim() && !busy) void run(); }}
        />
        <div className="mt-(--q-group) text-sm font-medium">What they get</div>
        <p className="mt-1 max-h-48 overflow-y-auto rounded-lg bg-surface-2 p-3 text-sm whitespace-pre-wrap" data-share-prompt-text>{prompt.body}</p>
        <p className="mt-(--q-inline) text-xs text-ink-faint">Check it for names, links or keys you would rather not share.</p>
        {error && <p className="mt-(--q-inline) text-xs text-danger-text" role="alert">{error}</p>}
        <div className="mt-(--q-group) flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void run()} data-share-prompt-go>Save plugin file</button>
        </div>
      </div>
    </Modal>
  );
}
