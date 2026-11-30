import React, { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ImportBatch, ImportPreview, ImportReceipt } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { defaultImportPick, importBatchLine, importButtonLabel, importPreviewLines, importReceiptLines, importUndoneLine } from '../importedChats.js';
import { SettingsSection } from './SettingsSection.js';
import './importChats.css';

/** What an export file holds, with a box per chat. Nothing is written until Import is pressed. */
export function ImportPreviewList({
  preview, picked, pickedMemories, busy, onToggle, onToggleMemory, onAll, onImport, onCancel,
}: {
  preview: ImportPreview;
  picked: ReadonlySet<string>;
  /** Saved-memory entries the person has ticked. None start ticked. */
  pickedMemories: ReadonlySet<string>;
  busy: boolean;
  onToggle: (externalId: string) => void;
  onToggleMemory: (externalId: string) => void;
  /** Tick every chat that can be picked, or clear the pick. */
  onAll: (pick: boolean) => void;
  onImport: () => void;
  onCancel: () => void;
}) {
  const pickable = preview.chats.filter((c) => !c.alreadyImported).length;

  return (
    <div data-import-preview className="import-enter mt-(--q-inline)">
      <ul role="status" className="text-xs text-ink-soft">
        {importPreviewLines(preview).map((line) => <li key={line}>{line}</li>)}
      </ul>

      {preview.chats.length > 0 && <ul className="mt-(--q-inline) max-h-64 overflow-y-auto text-xs">
        {preview.chats.map((chat) => (
          <li key={chat.externalId}>
            <label className={`flex items-center gap-2 py-1 ${chat.alreadyImported ? 'text-ink-faint' : ''}`}>
              <input type="checkbox" aria-label={chat.title} checked={picked.has(chat.externalId)} disabled={busy || chat.alreadyImported} onChange={() => onToggle(chat.externalId)} />
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              <span className="shrink-0 text-ink-faint">{chat.alreadyImported ? 'Already here' : `${chat.messages} ${chat.messages === 1 ? 'message' : 'messages'} · ${new Date(chat.updatedAt).toLocaleDateString()}`}</span>
            </label>
          </li>
        ))}
      </ul>}

      {preview.memories.length > 0 && <ul data-import-memories className="mt-(--q-inline) max-h-64 overflow-y-auto text-xs">
        {preview.memories.map((entry) => (
          <li key={entry.externalId} className="py-1">
            <label className={`flex items-center gap-2 ${entry.alreadyImported ? 'text-ink-faint' : ''}`}>
              <input type="checkbox" aria-label={entry.title} checked={pickedMemories.has(entry.externalId)} disabled={busy || entry.alreadyImported} onChange={() => onToggleMemory(entry.externalId)} />
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              {entry.alreadyImported && <span className="shrink-0 text-ink-faint">Already here</span>}
            </label>
            <details className="ml-6 text-ink-soft">
              <summary className="cursor-pointer text-ink-faint">Read it</summary>
              <p className="mt-(--q-tight) whitespace-pre-wrap break-words">{entry.body}</p>
            </details>
          </li>
        ))}
      </ul>}

      <div className="mt-(--q-inline) flex gap-2">
        <button className="btn btn-ghost py-1 text-xs" data-import-apply disabled={busy || picked.size + pickedMemories.size === 0} onClick={onImport}>{importButtonLabel(picked.size, pickedMemories.size)}</button>
        {pickable > 1 && <button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => onAll(picked.size < pickable)}>{picked.size < pickable ? 'Select all' : 'Select none'}</button>}
        <button className="btn btn-ghost py-1 text-xs" data-import-cancel disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Earlier imports that still have something here, each with its own undo. */
export function ImportBatchList({ batches, busy, onUndo }: { batches: ImportBatch[]; busy: boolean; onUndo: (batchId: string) => void }) {
  if (!batches.length) return null;

  return (
    <ul data-import-batches className="mt-(--q-inline) text-xs text-ink-soft">
      {batches.map((batch) => (
        <li key={batch.batchId} className="flex items-center gap-2 py-1">
          <span className="min-w-0 flex-1 truncate">{importBatchLine(batch)}</span>
          <button className="btn btn-ghost shrink-0 py-1 text-xs" data-import-undo={batch.batchId} disabled={busy} onClick={() => onUndo(batch.batchId)}>Undo</button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Bring chats in from another assistant's data export (#2259). The file is read on this
 * computer: first a preview of what it holds, then only the picked chats are written, as read-only
 * history kept off sync. Grok's and ChatGPT's exports and the conversations and memories files of Claude's are read today.
 */
export function ImportChatsSection() {
  const { pushToast, refreshSessions } = useStore(useShallow((s) => ({ pushToast: s.pushToast, refreshSessions: s.refreshSessions })));
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<{ path: string; preview: ImportPreview } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedMemories, setPickedMemories] = useState<Set<string>>(new Set());
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);
  const [undone, setUndone] = useState('');
  const [batches, setBatches] = useState<ImportBatch[]>([]);

  // Read from the chats and notes themselves, so an import can be undone after a restart.
  const loadBatches = useCallback(async () => {
    setBatches(await window.nekko.importBatches().catch(() => []));
  }, []);
  useEffect(() => { void loadBatches(); }, [loadBatches]);

  /** Run one call to the daemon with the buttons held, and say why if it fails. */
  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      pushToast('error', `${what} failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const [path] = await window.nekko.openFilesDialog();
    if (!path) return;

    setUndone('');
    setReceipt(null);
    await run('Reading the export', async () => {
      const preview = await window.nekko.previewImport({ path });
      setFile({ path, preview });
      setPicked(defaultImportPick(preview));
      setPickedMemories(new Set());
    });
  };

  /** The set with `id` flipped in or out. */
  const flipped = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);

    return next;
  };

  const apply = () => run('Import', async () => {
    if (!file) return;

    setReceipt(await window.nekko.importExport({ path: file.path, only: [...picked], memories: [...pickedMemories] }));
    setFile(null);
    await Promise.all([refreshSessions(), loadBatches()]);
  });

  const undo = (batchId: string) => run('Undo', async () => {
    setUndone(importUndoneLine(await window.nekko.undoImport(batchId)));
    if (receipt?.batchId === batchId) setReceipt(null);
    await Promise.all([refreshSessions(), loadBatches()]);
  });

  return (
    <SettingsSection id="import-chats" title="Import chats" help="Bring your chats in from a Grok, ChatGPT or Claude data export, and Claude's saved memory. Chats arrive as read-only history; everything stays on this computer.">
      {!file && <div className="mt-(--q-inline) flex gap-2">
        <button className="btn btn-ghost py-1 text-xs" data-import-choose disabled={busy} onClick={() => { void choose(); }}>Choose export file…</button>
      </div>}

      {file && <ImportPreviewList
        preview={file.preview}
        picked={picked}
        pickedMemories={pickedMemories}
        busy={busy}
        onToggle={(id) => setPicked(flipped(picked, id))}
        onToggleMemory={(id) => setPickedMemories(flipped(pickedMemories, id))}
        onAll={(pick) => setPicked(pick ? defaultImportPick(file.preview) : new Set())}
        onImport={() => { void apply(); }}
        onCancel={() => setFile(null)}
      />}

      {receipt && <ul role="status" data-import-receipt className="import-enter mt-(--q-inline) text-xs text-ink-soft">
        {importReceiptLines(receipt).map((line) => <li key={line}>{line}</li>)}
      </ul>}
      {!file && <ImportBatchList batches={batches} busy={busy} onUndo={(batchId) => { void undo(batchId); }} />}
      {undone && <p role="status" data-import-undone className="import-enter mt-(--q-inline) text-xs text-ink-soft">{undone}</p>}
    </SettingsSection>
  );
}
