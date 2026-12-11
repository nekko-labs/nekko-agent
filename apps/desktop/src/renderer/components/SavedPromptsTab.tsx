import React, { useState } from 'react';
import type { PromptTemplate } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { CloseIcon, PlusIcon } from '../icons.js';

/**
 * The saved prompts: the ones the composer's `/` menu and **+** menu offer and
 * a chat's Mode panel can add to its system prompt. Add one, edit its text, or
 * delete it. Names are unique, ignoring case.
 */
export function SavedPromptsTab() {
  const prompts = useStore((s) => s.settings?.prompts) ?? [];
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');

  /** Write the whole list, against the list this screen read, so a change from another window is not overwritten. */
  const save = async (next: PromptTemplate[]) => {
    const settings = await window.nekko.updateSettings({ prompts: next }, prompts);
    useStore.setState({ settings });
  };
  const open = (p: PromptTemplate | null) => { setEditing(p ? p.id : 'new'); setName(p?.name ?? ''); setBody(p?.body ?? ''); setError(''); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const text = body.trim();
    if (!cleanName || !text) return;
    if (prompts.some((p) => p.id !== editing && p.name.toLowerCase() === cleanName.toLowerCase())) { setError('A prompt with that name already exists.'); return; }
    try {
      await save(editing === 'new' ? [...prompts, { id: crypto.randomUUID(), name: cleanName, body: text }] : prompts.map((p) => (p.id === editing ? { ...p, name: cleanName, body: text } : p)));
      setEditing(null);
    } catch (err) { setError(String((err as Error).message ?? err)); }
  };
  const remove = async (id: string) => {
    try { await save(prompts.filter((p) => p.id !== id)); } catch (err) { useStore.getState().pushToast('error', String(err)); }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6" data-saved-prompts>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-medium">Saved prompts</h2>
        <button type="button" className="btn text-xs" onClick={() => open(null)} data-saved-prompt-new><PlusIcon className="h-3 w-3" /> New prompt</button>
      </div>
      <p className="text-xs text-ink-soft">Reusable text. Type <span className="font-mono">/</span> in the composer to insert one, or add it to a chat's system prompt from its Mode panel.</p>
      {editing && (
        <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)} data-saved-prompt-form>
          <input className="quiet-field w-full text-xs" aria-label="Prompt name" placeholder="Name" value={name} autoFocus onChange={(e) => { setName(e.target.value); setError(''); }} />
          <textarea className="quiet-field min-h-24 w-full text-xs" aria-label="Prompt text" placeholder="What the prompt says" value={body} onChange={(e) => setBody(e.target.value)} />
          {error && <p className="text-xs text-(--danger-text)" role="alert">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="btn text-xs" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="btn btn-primary text-xs" disabled={!name.trim() || !body.trim()}>Save</button>
          </div>
        </form>
      )}
      {prompts.length === 0 && !editing && <p className="text-xs text-ink-faint">No saved prompts yet.</p>}
      <ul className="flex flex-col gap-1">
        {prompts.map((p) => (
          <li key={p.id} className="flex items-start gap-2 rounded-lg px-2 py-2 hover:bg-(--q-wash)" data-saved-prompt={p.id}>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => open(p)} title="Edit">
              <span className="block truncate text-xs font-medium">{p.name}</span>
              <span className="line-clamp-2 text-2xs text-ink-faint">{p.body}</span>
            </button>
            <button type="button" className="shrink-0 rounded-md p-1 text-ink-soft hover:text-(--danger-text)" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => void remove(p.id)}>
              <CloseIcon className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
