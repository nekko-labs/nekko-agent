import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DependencyProject, DependencySetupStatus, NekkoApi, Session, WorkspaceFolder } from '@nekko-agent/shared';
import { tx } from '../texts.js';
import { Modal } from './primitives/Modal.js';
import { StatusDot } from './primitives/Badge.js';
import { DependencyCache, DependencyPilots, dependencyError } from './ManagedDependencyOptions.js';

type Prepare = NonNullable<NekkoApi['prepareDependencies']>;
type Folder = Pick<WorkspaceFolder, 'id' | 'name'>;

/** The daemon supplies the ownership marker and is the final authority for every request. */
export function managedDependencyCheckouts(session: Session, projects: DependencyProject[] = []) {
  if (session.id.startsWith('@') || session.incognito || session.offline ||
      (session.executionMode ?? (session.gitIsolation === false ? 'unified' : 'worktree')) !== 'worktree') return [];
  const roots = new Set<string>();
  return [...new Set([session.workspaceId, ...(session.supportingWorkspaceIds ?? [])])].flatMap((id) => {
    const checkout = id ? session.gitWorktrees?.[id] : undefined;
    if (!id || !checkout?.managedProjectId || !checkout.root || checkout.followUpFrom != null || roots.has(checkout.root)) return [];
    roots.add(checkout.root);
    return [{
      id, root: checkout.root,
      projectReuse: projects.some((project) => project.id === checkout.managedProjectId &&
        project.boundary === 'group' && project.reuse === 'project' && project.workspaceIds.includes(id)),
    }];
  });
}

export function ManagedDependencies({ sessionId, folders, checkouts, prepare }: {
  sessionId: string; folders?: Folder[]; checkouts: ReturnType<typeof managedDependencyCheckouts>; prepare: Prepare;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const title = useId();
  const checkout = checkouts.find(({ id }) => id === selected) ?? checkouts[0];
  if (!checkout) return null;
  const name = (id: string) => folders?.find((folder) => folder.id === id)?.name || tx('Saved folder');
  return <>
    <button type="button" className="btn btn-ghost shrink-0 px-2 text-xs" aria-haspopup="dialog" aria-expanded={open} data-testid="chat-dependencies"
      onClick={() => setOpen(true)}>{tx('Dependencies')}</button>
    {open && <Modal title={tx('Dependencies')} labelledBy={title} onClose={() => setOpen(false)}
      scrim="color-mix(in srgb, var(--paper) 68%, transparent)" zIndex={100} className="models-open-in mx-2 max-h-[calc(100dvh-32px)] w-[480px] max-w-full overflow-y-auto rounded-2xl bg-surface p-5 text-ink shadow-(--shadow-float)">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={title} className="text-base font-semibold">{tx('Dependencies')}</h2>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>{tx('Close')}</button>
      </div>
      {checkouts.length > 1 && <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        {tx('Checkout')}
        <select className="quiet-field min-w-0 max-w-full" value={checkout.id} onChange={(e) => setSelected(e.target.value)}>
          {checkouts.map(({ id }) => <option key={id} value={id}>{name(id)}</option>)}
        </select>
      </label>}
      <DependencySetup key={JSON.stringify([checkout.id, checkout.root])} sessionId={sessionId}
        workspaceId={checkout.id} projectReuse={checkout.projectReuse} prepare={prepare} name={name} />
    </Modal>}
  </>;
}

const statusText = (status: DependencySetupStatus['status']) => ({
  pending: tx('Review the saved commands before running them offline.'),
  running: tx('Running setup…'),
  ready: tx('Saved setup completed for this checkout.'),
  canceled: tx('Setup canceled. Partial files may remain.'),
  failed: tx('Setup failed. Check the Agent commands terminal before trying again.'),
})[status];

function DependencySetup({ sessionId, workspaceId, projectReuse, prepare, name }: {
  sessionId: string; workspaceId: string; projectReuse: boolean; prepare: Prepare; name: (id: string) => string;
}) {
  const [setup, setSetup] = useState<DependencySetupStatus>();
  const [problem, setProblem] = useState('');
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const generation = useRef(0);
  const runPending = useRef(false);
  const cancelPending = useRef(false);
  const reading = useRef(0);
  const refresh = useCallback(async () => {
    if (reading.current) return;
    const version = ++generation.current;
    reading.current = version;
    setRefreshing(true);
    try {
      const result = await prepare({ sessionId, workspaceId, action: 'status' });
      if (version === generation.current) { setSetup(result); setProblem(''); }
    } catch (error) {
      if (version === generation.current) { setSetup(undefined); setProblem(dependencyError(error)); }
    } finally {
      if (reading.current === version) reading.current = 0;
      if (version === generation.current) setRefreshing(false);
    }
  }, [prepare, sessionId, workspaceId]);
  useEffect(() => { void refresh(); return () => { generation.current++; reading.current = 0; }; }, [refresh]);

  // Run holds its response until the command finishes. Read while it is in flight
  // so Cancel is bound to a recipe that the daemon has actually started.
  const running = setup?.status === 'running';
  useEffect(() => {
    if (!starting && !running) return;
    const timer = setInterval(() => { if (!cancelPending.current) void refresh(); }, 750);
    return () => clearInterval(timer);
  }, [starting, running, refresh]);

  async function change(action: 'run' | 'cancel') {
    const isRun = action === 'run';
    if (!setup || cancelPending.current || (isRun ? runPending.current || running || reading.current : !running)) return;
    const { recipeId } = setup;
    const scope = { sessionId, workspaceId, recipeId };
    generation.current++;
    if (isRun) { runPending.current = true; setStarting(true); }
    else { cancelPending.current = true; setStopping(true); }
    setProblem('');
    try {
      const result = await (isRun ? prepare({ ...scope, action: 'run', confirm: true }) : prepare({ ...scope, action: 'cancel' }));
      generation.current++;
      setSetup(result);
    } catch (error) {
      generation.current++;
      setSetup(undefined);
      setProblem(dependencyError(error));
    } finally {
      setRefreshing(false);
      if (isRun) { runPending.current = false; setStarting(false); }
      else { cancelPending.current = false; setStopping(false); }
    }
  }

  return <div className="mt-5 grid gap-5">
    <section aria-label={tx('Saved setup')} className="grid gap-2">
      <h3 className="text-sm font-semibold">{tx('Saved setup')}</h3>
      <div role="status" className="flex items-baseline gap-2 text-xs text-ink-soft">
        {setup?.steps.length ? <StatusDot size={6} tone={setup.status === 'ready' || running ? 'success'
          : setup.status === 'failed' ? 'danger' : setup.status === 'canceled' ? 'warning' : 'neutral'} /> : null}
        <span key={`${setup?.status}:${starting}:${stopping}`} className="models-open-in">
          {stopping ? tx('Canceling setup…') : starting && !running ? tx('Starting setup…') : setup ? (
            setup.steps.length ? statusText(setup.status) : tx('No setup commands are saved for this checkout.')
          ) : !problem && tx('Checking setup…')}
        </span>
      </div>
      {setup && setup.steps.length > 0 && <ol className="grid gap-2">
        {setup.steps.map((step, i) => <li key={i} className="min-w-0 text-xs">
          <p className="break-all text-ink-soft" title={step.cwd}>{name(step.workspaceId)} <span className="text-ink-faint">· {step.cwd}</span></p>
          <pre className="mt-1 whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-2 font-mono text-ink">{step.command}</pre>
        </li>)}
      </ol>}
      {problem && <div className="grid justify-items-start gap-2">
        <p role="alert" className="break-words text-xs text-danger-text">{problem}</p>
        {!starting && <button type="button" className="btn" disabled={refreshing || stopping} onClick={() => void refresh()}>{tx('Check setup again')}</button>}
      </div>}
      {setup?.steps.length ? <div className="flex flex-wrap gap-2">
        {running ? <button type="button" className="btn btn-quiet-danger" data-testid="dependency-setup-cancel" disabled={stopping}
          onClick={() => void change('cancel')}>{tx('Cancel setup')}</button> : setup.status !== 'ready' && !starting &&
          <button type="button" className="btn btn-primary" data-testid="dependency-setup-run" disabled={refreshing || stopping}
            onClick={() => void change('run')}>{tx('Run saved setup')}</button>}
      </div> : null}
    </section>
    {setup && <>
      <DependencyCache sessionId={sessionId} workspaceId={workspaceId} prepare={prepare} />
      {projectReuse && <DependencyPilots sessionId={sessionId} workspaceId={workspaceId} prepare={prepare} />}
    </>}
  </div>;
}
