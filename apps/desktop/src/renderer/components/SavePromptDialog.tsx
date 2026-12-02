import React, { useId, useRef, useState } from 'react';
import { matchSkills } from '@nekko-agent/shared';
import type { PromptSaveKind } from '../promptReuse.js';
import { useStore } from '../store.js';
import { Modal } from './primitives/Modal.js';

export function SavePromptDialog({ kind, initialBody, onClose }: {
  kind: PromptSaveKind;
  initialBody: string;
  onClose: () => void;
}) {
  const skill = kind === 'skill';
  const title = skill ? 'Save as skill' : 'Save prompt';
  const id = useId();
  const [name, setName] = useState('');
  const [body, setBody] = useState(initialBody);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving.current || !name.trim() || !body.trim()) return;
    const cleanName = name.trim();
    const text = body.trim();
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (skill) {
        const slug = cleanName.toLowerCase();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('Use letters, numbers, and hyphens for the skill name.');
        const store = useStore.getState();
        await store.refreshSkills();
        if (matchSkills(slug, useStore.getState().installedSkillDefs).some(s => s.name.toLowerCase() === slug)) {
          throw new Error('A skill with that name already exists.');
        }
        const skillId = `custom:${slug}`;
        const result = await window.nekko.installSkill(skillId, 'nekko-agent', {
          id: skillId, name: slug, description: 'Personal skill', author: 'You', source: 'community',
          category: 'Imported', template: text, instructions: '',
        });
        if (!result.ok || result.message === 'Already installed.') throw new Error(result.message ?? 'Could not save the skill.');
        await store.refreshSkills();
      } else {
        const current = await window.nekko.getSettings();
        const prompts = current.prompts ?? [];
        if (prompts.some(p => p.name.toLowerCase() === cleanName.toLowerCase())) throw new Error('A prompt with that name already exists.');
        const settings = await window.nekko.updateSettings({ prompts: [...prompts, { id: crypto.randomUUID(), name: cleanName, body: text }] }, prompts);
        useStore.setState({ settings });
      }
      useStore.getState().pushToast('success', skill ? 'Skill saved.' : 'Prompt saved.');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return <Modal title={title} onClose={onClose} closeOnEscape={!busy} closeOnScrimClick={!busy}
    className="w-[calc(100%-32px)] max-w-md rounded-xl bg-surface p-5 shadow-(--shadow-float)">
    <form onSubmit={(event) => { void save(event); }} className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">{title}</h2>
      <label htmlFor={`${id}-name`} className="flex flex-col gap-2 text-xs text-ink-soft">
        Name
        <input id={`${id}-name`} className="quiet-field w-full px-2 text-sm text-ink" maxLength={64}
          placeholder={skill ? 'weekly-review' : 'Weekly review'} value={name} onChange={e => setName(e.target.value)} />
      </label>
      <label htmlFor={`${id}-body`} className="flex flex-col gap-2 text-xs text-ink-soft">
        {skill ? 'Instructions' : 'Prompt'}
        <textarea id={`${id}-body`} className="quiet-field min-h-24 w-full resize-y px-2 py-2 text-sm text-ink"
          value={body} onChange={e => setBody(e.target.value)} />
      </label>
      {error && <p className="text-xs text-danger-text" role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim() || !body.trim()}>Save</button>
      </div>
    </form>
  </Modal>;
}
