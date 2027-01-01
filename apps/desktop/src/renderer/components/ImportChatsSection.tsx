import React, { useCallback, useEffect, useState } from 'react';
import type { ImportBatch, ImportPreview, ImportReceipt, ImportRequest, MemoryEntry } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { defaultImportPick, importBatchLine, importButtonLabel, importedNotes, importFailedLines, importOfferFor, importPreviewLines, importReceiptLines, importUndoAsk, importUndoneLine, runImport, type ImportFailure } from '../importedChats.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { SettingsSection } from './SettingsSection.js';
import './importChats.css';
import { tx } from '../texts.js';

/** What an export file holds, with a box per chat. Nothing is written until Import is pressed. */
export function ImportPreviewList({
  preview, picked, pickedMemories, account, busy, onToggle, onToggleMemory, onAll, onAccount, onImport, onCancel,
}: {
  preview: ImportPreview;
  picked: ReadonlySet<string>;
  /** Saved-memory entries the person has ticked. None start ticked. */
  pickedMemories: ReadonlySet<string>;
  /** The answer to "Which account is this export from?": a connected account's id, or a name. */
  account: string;
  busy: boolean;
  onToggle: (externalId: string) => void;
  onToggleMemory: (externalId: string) => void;
  /** Tick every chat that can be picked, or clear the pick. */
  onAll: (pick: boolean) => void;
  onAccount: (account: string) => void;
  onImport: () => void;
  onCancel: () => void;
}) {
  const pickable = preview.chats.filter((c) => !c.alreadyImported).length;
  const connected = (preview.connectedAccounts ?? []).filter((a) => a.accountId);
  const pickedConnected = connected.some((a) => a.accountId === account);
  const unanswered = !!preview.accountAsk && !account.trim();

  return (
    <div data-import-preview className="import-enter mt-(--q-inline)">
      <div role="status"><ul className="text-xs text-ink-soft">
        {importPreviewLines(preview).map((line) => <li key={line}>{line}</li>)}
      </ul></div>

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

      {preview.accountAsk && <fieldset data-import-account className="mt-(--q-inline) text-xs">
        <legend className="text-ink-soft">Which account is this export from?</legend>
        {connected.map((a) => (
          <label key={a.accountId} className="flex items-center gap-2 py-1">
            <input type="radio" name="import-account" value={a.accountId ?? ''} checked={account === a.accountId} disabled={busy} onChange={() => onAccount(a.accountId ?? '')} />
            <span className="min-w-0 flex-1 truncate">{a.email ?? a.accountId}</span>
          </label>
        ))}
        <input className="quiet-field mt-(--q-tight) w-full text-xs" data-import-account-name aria-label="Name the account" placeholder={connected.length ? 'Or name another account' : 'Name the account, e.g. Work'} maxLength={100 /* ACCOUNT_CHARS in crates/nekkod/src/import.rs */} disabled={busy} value={pickedConnected ? '' : account} onChange={(e) => onAccount(e.target.value)} />
      </fieldset>}

      <div className="mt-(--q-inline) flex gap-2">
        <button className="btn btn-ghost py-1 text-xs" data-import-apply disabled={busy || unanswered || picked.size + pickedMemories.size === 0} onClick={onImport}>{importButtonLabel(picked.size, pickedMemories.size)}</button>
        {pickable > 1 && <button className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => onAll(picked.size < pickable)}>{picked.size < pickable ? 'Select all' : 'Select none'}</button>}
        <button className="btn btn-ghost py-1 text-xs" data-import-cancel disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** An import's memory notes, each read in place. Read-only: the Memory view is where notes are edited. */
function ImportedNotes({ batchId }: { batchId: string }) {
  const [notes, setNotes] = useState<MemoryEntry[] | null>(null);
  useEffect(() => {
    void window.nekko.listMemory('global').then((all) => setNotes(importedNotes(all, batchId))).catch(() => setNotes([]));
  }, [batchId]);

  if (!notes) return null;

  return (
    <ul data-import-notes-list={batchId} className="import-enter ml-6 pb-1">
      {notes.map((note) => (
        <li key={note.id} className="py-1">
          <details>
            <summary className="cursor-pointer truncate">{note.title}</summary>
            <p className="mt-(--q-tight) whitespace-pre-wrap break-words text-ink-faint">{note.body}</p>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** Earlier imports that still have something here, each with its own undo, asked once with the
 *  count. One cut short and rolled back offers Retry, and Dismiss in place of Undo: nothing of it
 *  is here, so Dismiss does not ask. An import that brought memory notes lists them under its row. */
export function ImportBatchList({ batches, busy, onUndo, onRetry }: {
  batches: ImportBatch[];
  busy: boolean;
  onUndo: (batchId: string) => void;
  onRetry: (batch: ImportBatch) => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  if (!batches.length) return null;

  const button = 'btn btn-ghost shrink-0 py-1 text-xs';

  return (
    <ul data-import-batches className="mt-(--q-inline) text-xs text-ink-soft">
      {batches.map((batch) => (
        <li key={batch.batchId}>
          {asking === batch.batchId ? (
            <div data-import-confirm={batch.batchId} className="import-enter flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 truncate">{importUndoAsk(batch)}</span>
              <button className={button} data-import-remove={batch.batchId} disabled={busy} onClick={() => { setAsking(null); onUndo(batch.batchId); }}>Remove</button>
              <button className={button} data-import-keep={batch.batchId} onClick={() => setAsking(null)}>Keep</button>
            </div>
          ) : (
            <div className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 truncate">{importBatchLine(batch)}</span>
              {!batch.interrupted && batch.memories > 0 && <button className={button} data-import-notes={batch.batchId} aria-expanded={reading === batch.batchId} onClick={() => setReading(reading === batch.batchId ? null : batch.batchId)}>Notes</button>}
              {batch.interrupted && batch.request && <button className={button} data-import-retry={batch.batchId} disabled={busy} onClick={() => onRetry(batch)}>Retry</button>}
              <button className={button} data-import-undo={batch.batchId} disabled={busy} onClick={() => (batch.interrupted ? onUndo(batch.batchId) : setAsking(batch.batchId))}>{batch.interrupted ? 'Dismiss' : 'Undo'}</button>
            </div>
          )}
          {reading === batch.batchId && <ImportedNotes batchId={batch.batchId} />}
        </li>
      ))}
    </ul>
  );
}

/** An import that failed: why, that nothing came in, and Retry with the same request. */
export function ImportFailed({ message, busy, onRetry }: { message: string; busy: boolean; onRetry: () => void }) {
  return (
    <div role="alert" data-import-failed className="import-enter mt-(--q-inline) text-xs text-danger-text">
      {importFailedLines(message).map((line) => <p key={line}>{line}</p>)}
      <button className="btn btn-ghost mt-(--q-tight) py-1 text-xs" data-import-retry-failed disabled={busy} onClick={onRetry}>Retry</button>
    </div>
  );
}

/**
 * Bring chats in from another assistant's data export (#2259). The file is read on this
 * computer: first a preview of what it holds, then only the picked chats are staged and applied
 * whole, as read-only history that syncs like any chat. Grok's and ChatGPT's exports and the
 * conversations and memories files of Claude's are read today. Used in Settings and in first-run setup,
 * where `setup` makes the file button a full-size outlined one, centred like setup's other buttons.
 */
export function ImportChats({ setup = false }: { setup?: boolean } = {}) {
  const refreshSessions = useStore((s) => s.refreshSessions);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<{ path: string; preview: ImportPreview } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedMemories, setPickedMemories] = useState<Set<string>>(new Set());
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);
  const [undone, setUndone] = useState('');
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [account, setAccount] = useState('');
  const [failure, setFailure] = useState<ImportFailure | null>(null);
  /** Why reading a file or undoing failed, shown here until the next file reads or import works. */
  const [error, setError] = useState('');

  // Read from the chats and notes themselves, so an import can be undone after a restart.
  const loadBatches = useCallback(async () => {
    setBatches(await window.nekko.importBatches().catch(() => []));
  }, []);
  useEffect(() => { void loadBatches(); }, [loadBatches]);

  /** Run one call to the daemon with the buttons held, and say why under Import chats if it
   *  fails. A file that can't be read says why in its own words (#4096). */
  const run = async (what: string | null, work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      const why = (e as Error).message;
      setError(what ? `${what} failed: ${why}` : why);
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const [path] = await window.nekko.openFilesDialog();
    if (!path) return;

    setUndone('');
    setReceipt(null);
    setFailure(null);
    await run(null, async () => {
      const preview = await window.nekko.previewImport({ path });
      setError('');
      setFile({ path, preview });
      setPicked(defaultImportPick(preview));
      setPickedMemories(new Set());
      setAccount('');
    });
  };

  /** The set with `id` flipped in or out. */
  const flipped = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);

    return next;
  };

  /** Run an import; a failure leaves nothing behind (it is staged), so it is shown with Retry.
   *  `retrying` is an import cut short whose row goes once its retry has run. */
  const importNow = async (request: ImportRequest, retrying?: string) => {
    setBusy(true);
    setFailure(null);
    setUndone('');
    const out = await runImport(window.nekko, request, retrying);
    setReceipt(out.receipt);
    setFailure(out.failure);
    if (out.receipt) {
      setFile(null);
      setError('');
    }
    setBusy(false);
    // The import is done either way; a list that can't refresh now catches up on its next load.
    await Promise.all([refreshSessions(), loadBatches()]).catch(() => undefined);
  };

  const apply = () => {
    if (!file) return;
    const named = account.trim();

    void importNow({ path: file.path, only: [...picked], memories: [...pickedMemories], ...(named ? { account: named } : {}) });
  };

  const undo = (batchId: string) => run('Undo', async () => {
    // Dismissing an import that was cut short removes its row; there is nothing to report.
    const dismissed = batches.some((b) => b.batchId === batchId && b.interrupted);
    const result = await window.nekko.undoImport(batchId);
    setError('');
    setUndone(dismissed ? '' : importUndoneLine(result));
    if (receipt?.batchId === batchId) setReceipt(null);
    await Promise.all([refreshSessions(), loadBatches()]);
  });

  return (
    <>
      {!file && <div className={setup ? 'mt-1 flex justify-center' : 'mt-(--q-inline) flex gap-2'}>
        <button className={setup ? 'btn btn-outline' : 'btn btn-ghost py-1 text-xs'} data-import-choose disabled={busy} onClick={() => { void choose(); }}>Choose export file…</button>
      </div>}

      {error && <p role="alert" data-import-error className="import-enter mt-(--q-inline) text-xs text-danger-text">{error}</p>}

      {file && <ImportPreviewList
        preview={file.preview}
        picked={picked}
        pickedMemories={pickedMemories}
        busy={busy}
        onToggle={(id) => setPicked(flipped(picked, id))}
        onToggleMemory={(id) => setPickedMemories(flipped(pickedMemories, id))}
        account={account}
        onAll={(pick) => setPicked(pick ? defaultImportPick(file.preview) : new Set())}
        onAccount={setAccount}
        onImport={apply}
        onCancel={() => { setFile(null); setFailure(null); }}
      />}

      {failure && <ImportFailed message={failure.message} busy={busy} onRetry={() => { void importNow(failure.request, failure.retrying); }} />}

      {receipt && <div role="status" data-import-receipt className="import-enter mt-(--q-inline)"><ul className="text-xs text-ink-soft">
        {importReceiptLines(receipt).map((line) => <li key={line}>{line}</li>)}
      </ul></div>}
      {!file && <ImportBatchList batches={batches} busy={busy} onUndo={(batchId) => { void undo(batchId); }} onRetry={(batch) => { if (batch.request) void importNow(batch.request, batch.batchId); }} />}
      {undone && <p role="status" data-import-undone className="import-enter mt-(--q-inline) text-xs text-ink-soft">{undone}</p>}
    </>
  );
}

/** Once a provider is connected: offer to bring that assistant's chats in (Q5). Nothing for a
 *  provider with no export to bring. */
export function ImportOffer({ kind, before }: { kind: string; before?: () => Promise<unknown> }) {
  const name = importOfferFor(kind);
  if (!name) return null;

  return (
    <p className="import-enter mt-(--q-inline) text-xs text-ink-soft">
      <button type="button" className="btn btn-ghost py-1 text-xs" data-import-offer={kind} onClick={() => { void (before?.() ?? Promise.resolve()).catch(() => undefined).then(() => openSettingsGroup('import-chats')); }}>Import your {name} chats</button>
    </p>
  );
}

/** Settings › System › Import chats. */
export function ImportChatsSection() {
  return (
    <SettingsSection id="import-chats" title={tx('Import chats')} help="Bring your chats in from a Grok, ChatGPT or Claude data export, and Claude's saved memory. Chats arrive as read-only history and sync like your other chats.">
      <ImportChats />
    </SettingsSection>
  );
}
