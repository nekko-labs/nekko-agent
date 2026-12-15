import React, { useEffect, useRef, useState } from 'react';
import type { ChatNote } from '@nekko-agent/shared';
import { ChevronDownIcon, ChevronUpIcon, PinIcon2, TrashIcon } from '../icons.js';
import { getCachedSession, loadSession, putCachedSession } from '../sessionCache.js';
import { removeWithUndo } from '../undoableRemoval.js';
import { addNote, deleteNote, moveNote, NOTE_BODY_MAX, NOTE_TITLE_MAX, orderedNotes, togglePin } from '../notes.js';

/**
 * A chat's notes, beside the chat (Changes' companion pattern: the same column on the
 * Agents wall and the same window in the Chat view). Cards are pinned-first, then in
 * manual order; pin and move change only the stored order. The list lives on the chat
 * itself (`notes` on the session, saved with `session:setOptions`), so it comes back
 * after a restart. Saves run one at a time, each sending the whole list.
 */
export function NotesPane({ sessionId }: { sessionId: string }) {
  const [notes, setNotesState] = useState<ChatNote[]>(() => getCachedSession(sessionId)?.notes ?? []);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Deleted notes wait here until their Undo toast leaves; they are not saved before then.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const latest = useRef(notes);
  const current = useRef(sessionId);
  const edited = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const setNotes = (next: ChatNote[]) => { latest.current = next; setNotesState(next); };

  useEffect(() => {
    current.current = sessionId;
    edited.current = false;
    setHidden(new Set());
    setError(null);
    setNotes(getCachedSession(sessionId)?.notes ?? []);
    let live = true;
    loadSession(sessionId)
      .then((s) => { if (live && s && !edited.current) setNotes(s.notes ?? []); })
      .catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  /** Save the whole list for this chat, after any save already on its way. Resolves to a problem message, if any. */
  const persist = (next: ChatNote[]): Promise<string | void> => {
    const sid = sessionId;
    edited.current = true;
    if (current.current === sid) { setNotes(next); setError(null); }
    const run = queue.current.then(async (): Promise<string | void> => {
      try {
        const saved = await window.nekko.setSessionOptions(sid, { notes: next });
        if (!saved) return 'The chat did not save the notes. Try again.';
        const cached = getCachedSession(sid);
        if (cached) putCachedSession({ ...cached, notes: next });
      } catch {
        return 'Could not save the notes. Try again.';
      }
    });
    queue.current = run.then(() => undefined, () => undefined);
    return run.then((problem) => {
      if (problem && current.current === sid) setError(problem);
      return problem;
    });
  };

  const add = () => {
    const next = addNote(latest.current, { title, body }, newId());
    if (next.length === latest.current.length) return;
    void persist(next);
    setTitle('');
    setBody('');
  };

  const remove = (note: ChatNote) => {
    const setHiddenId = (on: boolean) => setHidden((prev) => {
      const next = new Set(prev);
      if (on) next.add(note.id); else next.delete(note.id);
      return next;
    });
    removeWithUndo({
      message: `Deleted the note “${note.title}”`,
      hide: setHiddenId,
      commit: async () => {
        const problem = await persist(deleteNote(latest.current, note.id));
        setHiddenId(false);
        return problem || undefined;
      },
    });
  };

  const visible = orderedNotes(notes).filter((n) => !hidden.has(n.id));
  const count = visible.length;

  return (
    <div className="flex h-full flex-col overflow-hidden" style={{ background: 'var(--paper)' }} data-notes-pane>
      <div className="flex min-h-(--q-row) items-center gap-2 px-(--q-pad) py-(--q-inline) text-xs">
        <span className="text-sm font-semibold">Notes</span>
        <span className="text-ink-faint tabular-nums" data-notes-count>{count} note{count === 1 ? '' : 's'}</span>
      </div>
      <form
        className="flex flex-col gap-2 px-(--q-pad) pb-(--q-inline)"
        onSubmit={(e) => { e.preventDefault(); if (title.trim()) add(); }}
      >
        <input
          className="quiet-field text-sm"
          aria-label="Note title"
          placeholder="Title"
          maxLength={NOTE_TITLE_MAX}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          className="quiet-field text-sm"
          aria-label="Note text"
          placeholder="Write a note"
          rows={3}
          maxLength={NOTE_BODY_MAX}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <div className="flex justify-end">
          <button type="submit" className="btn btn-primary min-h-8! px-3 py-1 text-xs touch:min-h-11!" disabled={!title.trim()}>Add note</button>
        </div>
      </form>
      {error && <p role="alert" className="px-(--q-pad) pb-(--q-inline) text-2xs text-danger-text">{error}</p>}
      <ul className="min-h-0 flex-1 overflow-auto pb-(--q-pad)" aria-label="Notes">
        {count === 0 ? (
          <li className="px-(--q-pad) py-(--q-inline) text-center text-sm text-ink-faint">No notes yet. Add one above to keep it beside this chat.</li>
        ) : visible.map((note, i) => {
          const before = visible[i - 1], after = visible[i + 1];
          const canUp = !!before && !!before.pinned === !!note.pinned;
          const canDown = !!after && !!after.pinned === !!note.pinned;
          return (
            <li key={note.id} className="mx-(--q-inline) mt-(--q-inline) overflow-hidden rounded-lg px-(--q-pad) py-(--q-inline)" style={{ background: 'var(--surface)' }} data-note-id={note.id} data-pinned={note.pinned ? '' : undefined}>
              <p className="flex min-w-0 items-center gap-1 text-sm font-medium">
                {note.pinned && <PinIcon2 className="h-3 w-3 shrink-0 text-accent" />}
                <span className="truncate">{note.title}</span>
              </p>
              {note.body && <p className="mt-1 whitespace-pre-wrap wrap-break-word text-xs text-ink-soft">{note.body}</p>}
              <div className="mt-1 flex items-center justify-end gap-1">
                <button type="button" className="btn btn-ghost quiet-row-action px-2 py-0.5 text-2xs" onClick={() => void persist(togglePin(latest.current, note.id))}>{note.pinned ? 'Unpin' : 'Pin'}</button>
                <button type="button" className="btn btn-ghost quiet-row-action px-2 py-0.5 text-2xs" aria-label={`Move “${note.title}” up`} title="Move up" disabled={!canUp} onClick={() => void persist(moveNote(latest.current, note.id, -1))}><ChevronUpIcon className="h-3.5 w-3.5" /></button>
                <button type="button" className="btn btn-ghost quiet-row-action px-2 py-0.5 text-2xs" aria-label={`Move “${note.title}” down`} title="Move down" disabled={!canDown} onClick={() => void persist(moveNote(latest.current, note.id, 1))}><ChevronDownIcon className="h-3.5 w-3.5" /></button>
                <button type="button" className="btn btn-ghost quiet-row-action px-2 py-0.5 text-2xs text-danger-text" aria-label={`Delete “${note.title}”`} title="Delete note" onClick={() => remove(note)}><TrashIcon className="h-3.5 w-3.5" /></button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function newId(): string {
  return `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
