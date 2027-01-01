import React, { useEffect, useId, useRef, useState } from 'react';
import type { CreateDependencyProject, DependencyProjectSetup } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { tx } from '../texts.js';
import { SettingsSection } from './SettingsSection.js';

export function RepositoryProjects({ active }: { active: boolean }) {
  const [setup, setSetup] = useState<DependencyProjectSetup>();
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active) { setEditing(false); return; }
    let current = true;
    setProblem('');
    setSetup(undefined);
    void window.nekko.dependencyProjectSetup().then(
      (value) => { if (current) setSetup(value); },
      (error: unknown) => { if (current) setProblem(message(error)); },
    );
    return () => { current = false; };
  }, [active, retry]);

  function close() {
    setEditing(false);
    requestAnimationFrame(() => add.current?.focus({ preventScroll: true }));
  }

  return <SettingsSection bare title={tx('Repository projects')}>
    {!setup ? <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
      {problem || tx('Loading repository projects…')}
      {problem && <button type="button" className="btn" onClick={() => setRetry((n) => n + 1)}>{tx('Try again')}</button>}
    </div> : <>
      {!setup.projects.length && <p className="text-xs text-ink-faint">{tx('No repository projects in this profile.')}</p>}
      {!!setup.projects.length && <ul className="space-y-2" aria-label={tx('Saved repository projects')}>
        {setup.projects.map((project) => {
          const names = project.workspaceIds.map((id) => setup.workspaces.find((folder) => folder.id === id)?.name).filter(Boolean);
          return <li key={project.id} className="min-w-0 break-words py-1">
            <div className="text-sm font-medium">{project.name}</div>
            <div className="text-xs text-ink-faint">{tx('Repository group · Not a security domain')}{' · '}{project.reuse === 'project' ? tx('Project reuse requested') : tx('Private to each worktree')}</div>
            <div className="text-xs text-ink-soft">{names.length ? names.join(', ') : tx('No saved folders remain')}</div>
          </li>;
        })}
      </ul>}
      {!editing && <button ref={add} type="button" className="btn btn-primary mt-2" data-testid="repository-project-new" onClick={() => setEditing(true)}>{tx('New project')}</button>}
      {editing && active && <ProjectForm setup={setup} onCancel={close} onSave={(project) => {
        setSetup((now) => now && { ...now, projects: [...now.projects, project] });
        close();
        void useStore.getState().refreshSettings(false);
      }} />}
    </>}
  </SettingsSection>;
}

function message(error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  return tx(detail.replace(/^dependencyProjects:(?:setup|create): /, ''));
}

function ProjectForm({ setup, onCancel, onSave }: {
  setup: DependencyProjectSetup;
  onCancel: () => void;
  onSave: (project: DependencyProjectSetup['projects'][number]) => void;
}) {
  const prefix = useId();
  const first = useRef<HTMLInputElement>(null);
  const [boundary, setBoundary] = useState<CreateDependencyProject['boundary']>();
  const [name, setName] = useState('');
  const [reuse, setReuse] = useState<CreateDependencyProject['reuse']>('private');
  const [selected, setSelected] = useState<string[]>([]);
  const [trusted, setTrusted] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const assigned = new Set(setup.projects.flatMap((project) => project.workspaceIds));
  const available = setup.workspaces.filter((folder) => !assigned.has(folder.id));
  const selection = available.filter((folder) => selected.includes(folder.id));
  const ready = boundary === 'group' && !!name.trim() && !!selection.length && understood && (reuse === 'private' || trusted);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setProblem('');
    try {
      onSave(await window.nekko.createDependencyProject({
        profileId: setup.profileId, name, boundary: 'group', reuse, confirmTrusted: trusted,
        workspaceIds: selection.map((folder) => folder.id), workspacePaths: selection.map((folder) => folder.path),
      }));
    } catch (error) {
      setProblem(message(error));
      setSaving(false);
    }
  }

  return <form className="models-open-in mt-5" onSubmit={(e) => void submit(e)}
    onKeyDown={(e) => { if (e.key === 'Escape' && !saving) { e.stopPropagation(); onCancel(); } }} aria-label={tx('New repository project')}>
    <fieldset disabled={saving} className="flex min-w-0 flex-col gap-5">
      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold">{tx('How should this project be separated?')}</legend>
        <Choice inputRef={first} name={`${prefix}-boundary`} checked={boundary === 'group'} onChange={() => setBoundary('group')}
          label={tx('Group repositories')} detail={tx('Organize repositories together without restricting what tools or code can already access.')} />
        <Choice name={`${prefix}-boundary`} checked={boundary === 'separateDomain'} onChange={() => setBoundary('separateDomain')}
          label={tx('Separate security domain')} detail={tx('Separate code, credentials and activity. Setup and builds can be slower and use more storage.')} />
        {boundary === 'separateDomain' && <p className="models-open-in mt-2 text-xs text-info" role="status">{tx(setup.separateDomainUnavailable)}</p>}
      </fieldset>
      {boundary === 'group' && <div className="models-open-in flex min-w-0 flex-col gap-5">
        <p className="text-xs text-info">{tx('New chats with these folders need a local macOS worktree and built-in tools. External agents and interactive terminals aren’t supported.')}</p>
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          {tx('Project name')}
          <input className="quiet-field min-w-0" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <fieldset className="min-w-0">
          <legend className="text-sm font-semibold">{tx('Saved folders')}</legend>
          {!available.length && <p className="mt-2 text-xs text-ink-faint">{tx('Add a folder from the chat’s Environment picker, then reopen project setup.')}</p>}
          {available.map((folder) => <Choice key={folder.id} checked={selected.includes(folder.id)} label={folder.name} detail={folder.path} path
            onChange={() => {
              setSelected((old) => old.includes(folder.id) ? old.filter((id) => id !== folder.id) : [...old, folder.id]);
              setTrusted(false);
            }} />)}
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="text-sm font-semibold">{tx('Dependency reuse')}</legend>
          <Choice name={`${prefix}-reuse`} checked={reuse === 'private'} onChange={() => { setReuse('private'); setTrusted(false); }}
            label={tx('Private to each worktree')} detail={tx('The default for managed worktrees. Private caches are not a sandbox.')} />
          <Choice name={`${prefix}-reuse`} checked={reuse === 'project'} onChange={() => setReuse('project')}
            label={tx('Reuse within this project')} detail={tx('Only for trusted, compatible repositories and registries. Untrusted work stays private.')} />
          {reuse === 'project' && <Choice checked={trusted} onChange={() => setTrusted(!trusted)}
            label={tx('I trust all selected repositories and their package registries.')} />}
        </fieldset>
        <Choice label={tx('I understand the requirements for new chats.')} checked={understood} onChange={() => setUnderstood(!understood)}
          detail={tx('Existing checkouts stay as they are. You can’t edit or remove the group here yet.')} />
      </div>}
      {problem && <p className="text-xs text-danger-text" role="alert">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn" data-testid="repository-project-cancel" onClick={onCancel}>{tx('Cancel')}</button>
        {boundary === 'group' && <button type="submit" className="btn btn-primary" data-testid="repository-project-create" disabled={!ready || saving}>{saving ? tx('Creating…') : tx('Create repository group')}</button>}
      </div>
    </fieldset>
  </form>;
}

/** Native form controls retain keyboard navigation and share the quiet Settings row. */
function Choice({ label, detail, path, name, checked, onChange, inputRef }: {
  label: string; detail?: string; path?: boolean; name?: string; checked: boolean; onChange: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const id = useId();
  return <label className="quiet-row items-start gap-2 py-2">
    <input ref={inputRef} type={name ? 'radio' : 'checkbox'} name={name} checked={checked} onChange={onChange}
      aria-labelledby={`${id}-label`} aria-describedby={detail ? `${id}-detail` : undefined} className="mt-0.5 shrink-0" />
    <span className="min-w-0 flex-1">
      <span id={`${id}-label`} className={`block break-words text-sm ${checked ? 'text-accent' : ''}`}>{label}</span>
      {detail && <span id={`${id}-detail`} title={path ? detail : undefined}
        className={`mt-1 block text-xs text-ink-faint ${path ? 'truncate' : ''}`}>{detail}</span>}
    </span>
  </label>;
}
