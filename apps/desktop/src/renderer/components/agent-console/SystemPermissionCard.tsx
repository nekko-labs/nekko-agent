import { useRef, useState } from 'react';

import type { SystemPermissionAsk, ToolCall } from '@nekko-agent/shared';
import { ShieldQuestionIcon } from '../../gentleface-icons.js';
import { handleApprovalKey } from './approvalKeys.js';

/** The title, the line under it, the small print and the yes of each step. */
export function systemPermissionWords(ask: SystemPermissionAsk): { title: string; body: string; fine?: string; yes?: string } {
  const { app } = ask;
  switch (ask.phase) {
    case 'ask': return {
      title: `Let Nekko Agent control ${app}?`,
      body: ask.reason ?? `The agent’s command uses ${app}. It is on hold until you answer.`,
      fine: 'macOS may ask you next. This covers every chat, and you can turn it off in System Settings.',
      yes: 'Allow',
    };
    case 'off': return {
      title: `Nekko Agent can’t control ${app}`,
      body: ask.reason ?? `The agent’s command uses ${app}, but access is off.`,
      fine: `In System Settings, open Automation and turn on ${app} under Nekko Agent. The agent carries on once it is on.`,
      yes: 'Open System Settings',
    };
    case 'macos': return { title: 'Answer the macOS window', body: `Choose Allow there to let Nekko Agent control ${app}.` };
    case 'settings': return {
      title: `Turn on ${app} for Nekko Agent`,
      body: 'It is in System Settings › Privacy & Security › Automation. The agent carries on once it is on.',
      yes: 'Open System Settings',
    };
  }
}

/**
 * Nekko asks here before macOS does. A yes lets macOS ask; the engine then
 * shows the next step as a new prompt and takes it down when macOS is
 * answered. There is no "allow all": macOS keeps one answer for each app.
 */
export function SystemPermissionCard({ ask, call, docked = false, onDecide }: { ask: SystemPermissionAsk; call: ToolCall; docked?: boolean; onDecide: (ok: boolean) => Promise<void> }) {
  const deciding = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const words = systemPermissionWords(ask);
  const waiting = ask.phase === 'macos' || ask.phase === 'settings';
  const command = (call.input as Record<string, unknown>).command;
  const decide = async (ok: boolean) => {
    if (deciding.current || (ok && !words.yes)) return;
    deciding.current = true;
    setBusy(true);
    setError(null);
    try { await onDecide(ok); }
    catch (e) { setError((e as Error).message); }
    finally { deciding.current = false; setBusy(false); }
  };
  const buttonClass = 'btn h-7 px-3! py-0! text-xs! disabled:opacity-50';
  return (
    <div
      className={docked ? 'slide-up mb-2 rounded-xl px-4 py-3' : 'slide-up border-t border-line px-5 py-3'}
      data-approval-docked={docked || undefined}
      data-system-permission={ask.phase}
      style={{ background: 'var(--surface-2)' }}
      role="alertdialog"
      aria-label={`${words.title} ${words.body}`}
      aria-busy={busy || waiting}
      onKeyDown={(e) => handleApprovalKey(e, (ok) => void decide(ok))}
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-start gap-3">
        <span data-icon-hover className="mt-0.5"><ShieldQuestionIcon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1 basis-72">
          <div className="text-sm font-semibold">{words.title}</div>
          <p className="mt-0.5 text-xs text-ink">{words.body}</p>
          {typeof command === 'string' && !waiting && (
            <>
              {shown && <code className="mt-1.5 block max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-ink-soft">{command}</code>}
              <button type="button" className="mt-1.5 rounded-sm text-2xs font-medium text-ink-faint underline decoration-dotted outline-hidden hover:text-ink-soft hover:decoration-solid focus-visible:ring-2 focus-visible:ring-(--ring)" aria-expanded={shown} onClick={() => setShown((v) => !v)}>{shown ? 'Hide command' : 'Show command'}</button>
            </>
          )}
          {words.fine && <p className="mt-1.5 text-2xs text-ink-faint">{words.fine}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} className={`${buttonClass} btn-outline`} onClick={() => void decide(false)} title="Not now (N or Esc)">Not now</button>
          {words.yes && <button type="button" disabled={busy} className={`${buttonClass} ${waiting ? 'btn-outline' : 'btn-primary'}`} onClick={() => void decide(true)} title={`${words.yes} (Y)`}>{words.yes}</button>}
        </div>
      </div>
      {error && <p role="alert" className="mx-auto mt-2 max-w-5xl text-xs text-(--danger-text)">{error}</p>}
    </div>
  );
}
