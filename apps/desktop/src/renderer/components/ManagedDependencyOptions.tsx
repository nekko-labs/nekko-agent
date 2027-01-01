import { useEffect, useRef, useState } from 'react';
import type { DependencyCacheStorage, DependencyPilotOption, DependencyPilotStatus, NekkoApi } from '@nekko-agent/shared';
import { tx } from '../texts.js';

type Props = { sessionId: string; workspaceId: string; prepare: NonNullable<NekkoApi['prepareDependencies']> };

export function dependencyError(error: unknown) {
  return error instanceof Error ? tx(error.message.replace(/^chat:prepareDependencies: /, '')) : tx('The dependency action could not be completed.');
}

const MIB = 1024 ** 2;
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
function byteLabel(bytes: number) {
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`;
}

export function DependencyCache(props: Props) {
  return <Disclosure data-testid="dependency-cache" title={tx('Manage cache')}><CacheControls {...props} /></Disclosure>;
}

function CacheControls({ sessionId, workspaceId, prepare }: Props) {
  const [storage, setStorage] = useState<DependencyCacheStorage>();
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<'budget' | 'clear'>();
  const [budget, setBudget] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    let current = true;
    void prepare({ sessionId, workspaceId, action: 'storage' }).then(
      (result) => { if (current) setStorage(result); },
      (error: unknown) => { if (current) setProblem(dependencyError(error)); },
    );
    return () => { current = false; };
  }, [attempt, prepare, sessionId, workspaceId]);

  const maxBytes = Math.round(Number(budget) * MIB);
  const valid = budget.trim() !== '' && Number(budget) >= 0 && Number.isSafeInteger(maxBytes);
  async function save() {
    if (submitting.current || !editing || (editing === 'budget' && !valid)) return;
    submitting.current = true;
    setBusy(true); setProblem(''); setNotice('');
    try {
      const scope = { sessionId, workspaceId, confirm: true } as const;
      setStorage(await (editing === 'clear' ? prepare({ ...scope, action: 'clearIdle' }) : prepare({ ...scope, action: 'setBudget', maxBytes })));
      setNotice(editing === 'clear' ? tx('Idle cache cleanup finished.') : tx('Cache budget saved.'));
      setEditing(undefined);
    } catch (error) { setProblem(dependencyError(error)); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <div className="grid gap-2">
    <div role="status" className="text-xs text-ink-soft">
      {storage ? tx('{used} used (logical) · {budget} budget', { used: byteLabel(storage.logicalBytes), budget: byteLabel(storage.maxBytes) })
        : !problem && tx('Checking cache storage…')}
    </div>
    {storage && !editing && <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" data-testid="dependency-cache-change-budget" onClick={() => { setProblem(''); setBudget(String(storage.maxBytes / MIB)); setNotice(''); setEditing('budget'); }}>{tx('Change budget')}</button>
      <button type="button" className="btn btn-quiet-danger" data-testid="dependency-cache-clear-idle" onClick={() => { setProblem(''); setNotice(''); setEditing('clear'); }}>{tx('Clear idle caches')}</button>
    </div>}
    {editing && <form className="models-open-in grid gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {editing === 'clear' ? <p className="text-xs text-ink-soft">{tx('Delete idle dependency caches? Active caches and worktree files are kept.')}</p>
        : <>
          <label className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
            {tx('Budget (MiB)')}
            <input type="number" className="quiet-field w-36 max-w-full" min="0" step="any" required disabled={busy} value={budget} onChange={(e) => setBudget(e.target.value)} />
          </label>
          <p className="text-xs text-ink-soft">{tx('Saving a lower budget can delete idle cache entries. Active caches and worktree files are kept.')}</p>
        </>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setEditing(undefined); setProblem(''); }}>{tx('Back')}</button>
        <button type="submit" data-testid="dependency-cache-confirm" className={`btn ${editing === 'clear' ? 'btn-confirm-danger' : ''}`} disabled={busy || (editing === 'budget' && !valid)}>
          {busy ? tx('Saving…') : editing === 'clear' ? tx('Delete idle caches') : tx('Save budget')}
        </button>
      </div>
    </form>}
    {notice && <p role="status" className="models-open-in text-xs text-ink-soft">{notice}</p>}
    {problem && <p role="alert" className="break-words text-xs text-danger-text">{problem}</p>}
    {!storage && problem && <button type="button" className="btn justify-self-start" onClick={() => { setProblem(''); setAttempt((n) => n + 1); }}>{tx('Check cache again')}</button>}
  </div>;
}

const pilots = {
  restore: { label: () => tx('Restore verified snapshot'), detail: () => tx('Restore dependencies from an eligible verified snapshot.') },
  seed: { label: () => tx('Seed verified snapshot'), detail: () => tx('Create a verified dependency snapshot for eligible checkouts.') },
  warmRust: { label: () => tx('Warm Rust dependencies'), detail: () => tx('Compile Rust dependencies locally without running tests.') },
} satisfies Record<DependencyPilotOption, { label: () => string; detail: () => string }>;

export function DependencyPilots(props: Props) {
  return <Disclosure data-testid="dependency-pilots" title={tx('Experimental project reuse')}><PilotControls {...props} /></Disclosure>;
}

function PilotControls({ sessionId, workspaceId, prepare }: Props) {
  const [pilot, setPilot] = useState<DependencyPilotStatus>();
  const [choice, setChoice] = useState<DependencyPilotOption>();
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    let current = true;
    void prepare({ sessionId, workspaceId, action: 'pilotStatus' }).then(
      (result) => { if (current) setPilot(result); },
      (error: unknown) => { if (current) setProblem(dependencyError(error)); },
    );
    return () => { current = false; };
  }, [attempt, prepare, sessionId, workspaceId]);

  function checkAgain() {
    setProblem(''); setNotice(''); setChoice(undefined); setPilot(undefined); setAttempt((n) => n + 1);
  }

  const options = (Object.keys(pilots) as DependencyPilotOption[]).filter((option) => pilot?.options.includes(option));
  async function run() {
    if (!pilot || !choice || !options.includes(choice) || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await prepare({ sessionId, workspaceId, action: 'pilot', option: choice, recipeId: pilot.recipeId, confirm: true });
      setNotice(tx('Pilot request finished.'));
    } catch (error) { setProblem(dependencyError(error)); }
    finally { submitting.current = false; setBusy(false); setChoice(undefined); setPilot(undefined); }
  }

  return <div className="grid gap-2">
    <p className="text-xs text-info">{tx('Verified pilots can be slower than private setup. They never run automatically.')}</p>
    {pilot && options.length === 0 && <p role="status" className="text-xs text-ink-faint">{tx('No pilot is available for this checkout.')}</p>}
    {pilot && !choice && <div className="flex flex-wrap gap-2">
      {options.map((option) => <button key={option} type="button" className="btn" onClick={() => setChoice(option)}>{pilots[option].label()}</button>)}
    </div>}
    {choice && <div className="models-open-in grid gap-2">
      <p className="text-xs text-ink-soft">{pilots[choice].detail()}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setChoice(undefined)}>{tx('Back')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>
          {busy ? tx('Running pilot…') : tx('Confirm: {action}', { action: pilots[choice].label() })}
        </button>
      </div>
    </div>}
    {notice && <p role="status" className="text-xs text-ink-soft">{notice}</p>}
    {problem && <p role="alert" className="break-words text-xs text-danger-text">{problem}</p>}
    {!pilot && (notice || problem) && <button type="button" className="btn justify-self-start" onClick={checkAgain}>{tx('Check pilot options again')}</button>}
    {!pilot && !notice && !problem && <p role="status" className="text-xs text-ink-faint">{tx('Checking pilot availability…')}</p>}
  </div>;
}

function Disclosure({ 'data-testid': testId, title, children }: { 'data-testid': string; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary data-testid={testId} className="cursor-pointer text-sm font-medium">{title}</summary>
    {open && <div className="models-open-in mt-2">{children}</div>}
  </details>;
}
