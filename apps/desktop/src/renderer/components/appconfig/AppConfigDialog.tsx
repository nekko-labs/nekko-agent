import { useEffect, useId, useState } from 'react';
import type { AppConfigAction, AppConfigApplied, AppConfigHunk, AppConfigPlan, UseNekkoOptions } from '@nekko-agent/shared';
import { Modal, Toggle } from '../primitives/index.js';
import { useStore } from '../../store.js';

/** The last part of a path, for buttons and sentences. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** One hunk of a diff, in mono, a sign in the gutter: green added, red removed, faint for the lines around. */
export function DiffView({ hunks }: { hunks: AppConfigHunk[] }) {
  return (
    <pre className="provider-setup-code max-h-72 overflow-auto text-2xs leading-5" aria-label="Changes to the file" data-app-config-diff>
      {hunks.map((h, i) => (
        <div key={`${h.oldStart}-${i}`} className={i > 0 ? 'mt-2' : undefined}>
          {h.lines.map((l, j) => (
            <div
              key={j}
              className={l.t === 'add' ? 'text-success-text' : l.t === 'del' ? 'text-danger-text' : 'text-ink-faint'}
              data-diff-line={l.t}
            >
              <span aria-hidden="true" className="inline-block w-4 select-none">{l.t === 'add' ? '+' : l.t === 'del' ? '-' : ' '}</span>
              <span>{l.s || ' '}</span>
            </div>
          ))}
        </div>
      ))}
    </pre>
  );
}

/**
 * Shows the change Nekko would make to another app's config file, and writes
 * it only when the person says so. The daemon plans, backs the file up and
 * writes (`appconfig:*`); this is only the review. The same dialog serves every
 * app and action, including `undo:<action>`.
 */
export function AppConfigDialog({
  app,
  action,
  title,
  confirm,
  toggle,
  onClose,
  onDone,
}: {
  app: string;
  action: AppConfigAction;
  title: string;
  /** The primary button, once there is something to write. */
  confirm: string;
  /** An option that changes the plan, such as making Nekko's model the app's default. */
  toggle?: { key: keyof UseNekkoOptions; label: string; initial?: boolean };
  onClose: () => void;
  onDone: (result: AppConfigApplied) => void;
}) {
  const pushToast = useStore((s) => s.pushToast);
  const titleId = useId();
  const [options, setOptions] = useState<UseNekkoOptions>(toggle ? { [toggle.key]: toggle.initial ?? false } : {});
  const [plan, setPlan] = useState<AppConfigPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setPlan(null);
    setError(null);
    window.nekko.appConfigPlan(app, action, options).then(
      (p) => { if (live) setPlan(p); },
      (e) => { if (live) setError(cleanError(e)); },
    );
    return () => { live = false; };
  }, [app, action, options]);

  const write = async () => {
    if (!plan || busy) return;
    setBusy(true);
    try {
      const done = await window.nekko.appConfigApply(app, action, options, plan.fingerprint);
      pushToast('success', done.backup ? `${plan.label} is set. Backup: ${fileName(done.backup)}` : `${plan.label} is set.`);
      onDone(done);
      onClose();
    } catch (e) {
      setError(cleanError(e));
      setBusy(false);
    }
  };

  const nothing = plan && !plan.changed;
  return (
    <Modal title={title} labelledBy={titleId} onClose={() => { if (!busy) onClose(); }} closeOnEscape={!busy} zIndex={100} overlayClassName="p-4" className="card flex max-h-[90vh] w-full max-w-2xl flex-col gap-5 overflow-y-auto p-5 shadow-(--shadow-float)">
      <div className="min-w-0">
        <h2 id={titleId} className="text-base font-semibold">{title}</h2>
        {plan && <p className="mt-1 break-all font-mono text-2xs text-ink-faint" data-app-config-file>{plan.file}</p>}
      </div>

      {!plan && !error && <p className="text-xs text-ink-faint" role="status">Reading the file…</p>}
      {error && <p className="text-xs text-danger-text" role="alert" data-app-config-error>{error}</p>}

      {plan && (
        <>
          {nothing ? (
            <p className="text-sm text-ink-soft" role="status">{plan.label}'s config already says this. There is nothing to write.</p>
          ) : (
            <ul className="space-y-1 text-sm text-ink-soft">
              {plan.summary.map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
          {toggle && (
            <label className="flex items-center justify-between gap-4 text-sm">
              {toggle.label}
              <Toggle value={!!options[toggle.key]} onChange={(v) => setOptions((o) => ({ ...o, [toggle.key]: v }))} label={toggle.label} />
            </label>
          )}
          {plan.notes?.map((n) => <p key={n} className="text-xs text-warning-text" role="status">{n}</p>)}
          {!nothing && <DiffView hunks={plan.diff.hunks} />}
          {!nothing && (
            <p className="text-xs text-ink-faint">
              {plan.backup ? 'A copy of the file is saved beside it first. ' : 'The file is new. '}
              Comments and every other setting stay as they are.
            </p>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>{plan && !nothing ? 'Cancel' : 'Close'}</button>
        {plan && !nothing && (
          <button type="button" className="btn btn-primary" onClick={() => void write()} disabled={busy} data-app-config-write>
            {busy ? 'Writing…' : confirm}
          </button>
        )}
      </div>
    </Modal>
  );
}

/** An error from the daemon, without the channel name in front. */
function cleanError(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text.replace(/^(Error: )?appconfig:\w+: /, '');
}
