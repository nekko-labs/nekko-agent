import { useRef, useState } from 'react';

import { DECLINE_REASONS, downloadSize, type DeclineReason, type WebTaskAsk, type WebTaskStop } from '@nekko-agent/shared';
import { GfDownloadIcon, GfGlobeIcon, ShieldQuestionIcon } from '../../gentleface-icons.js';

/** What the person chose on a web task's prompt. */
export type WebTaskChoice =
  | { ok: true; /** Also make it a standing download choice. */ always?: 'site' | 'safe' }
  | { ok: false; reason?: DeclineReason };

const STOP_TITLE: Record<WebTaskStop, string> = {
  pay: 'This would spend money',
  password: 'This would type a password',
  send: 'This would send or post something',
  delete: 'This would delete or cancel something',
  script: 'This would run a script in the page',
  site: 'Use another site?',
};

const STOP_YES: Record<WebTaskStop, string> = {
  pay: 'Allow this payment',
  password: 'Allow this once',
  send: 'Allow this once',
  delete: 'Allow this once',
  script: 'Allow this once',
  site: 'Use this site',
};

/** Paying and passwords are never one keypress away: Y does nothing there. */
export function webTaskKeyApproves(ask: WebTaskAsk): boolean {
  return !(ask.kind === 'stop' && (ask.stop === 'pay' || ask.stop === 'password'));
}

export function handleWebTaskKey(e: Pick<React.KeyboardEvent, 'key' | 'preventDefault'>, ask: WebTaskAsk, choose: (choice: WebTaskChoice) => void) {
  if ((e.key === 'y' || e.key === 'Y') && webTaskKeyApproves(ask)) { e.preventDefault(); choose({ ok: true }); }
  else if (e.key === 'n' || e.key === 'N' || e.key === 'Escape') { e.preventDefault(); choose({ ok: false }); }
}

/**
 * The reasons offered on each kind of prompt: only the ones that can be true
 * of it. The wrong amount or item is about paying, and "not now" is left out
 * where the no button already says it.
 */
export function declineReasonsFor(ask: WebTaskAsk): DeclineReason[] {
  if (ask.kind === 'sign_in') return [];
  if (ask.kind === 'task') return ['not_asked', 'do_it_myself', 'no_trust'];
  if (ask.kind === 'download') return ['not_asked', 'not_now', 'no_trust'];
  return ask.stop === 'pay' ? ['not_asked', 'wrong_item', 'do_it_myself', 'not_now', 'no_trust'] : ['not_asked', 'do_it_myself', 'not_now', 'no_trust'];
}

/** The title, the yes and the no of each kind of prompt. */
export function webTaskWords(ask: WebTaskAsk, computerName?: string): { title: string; yes: string; no: string } {
  const on = computerName ? ` on ${computerName}` : '';
  switch (ask.kind) {
    case 'task': return { title: 'Web task', yes: `Start${on}`, no: 'Not now' };
    case 'stop': return { title: STOP_TITLE[ask.stop], yes: `${STOP_YES[ask.stop]}${on}`, no: 'Skip this step' };
    case 'download': return { title: 'Save this file?', yes: `Save${on}`, no: 'Don’t save' };
    case 'sign_in': return { title: `Sign in to ${ask.host}`, yes: 'Open the sign-in window', no: 'Not now' };
  }
}

const Site = ({ host }: { host: string }) => (
  <span className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 font-mono text-2xs text-ink-soft" data-web-task-site>
    <GfGlobeIcon className="h-3 w-3" />{host}
  </span>
);

/**
 * A web task's prompt as a card: the task and its sites, the step the app
 * stopped before, a file to keep, or the sign-in hand-over. It replaces the
 * plain approval bar when the engine says what the prompt is about. There is
 * no "allow all" here: a task is the wide approval, and what stops inside one
 * is asked each time.
 */
export function WebTaskCard({ ask, reason, computerName, docked = false, onChoose }: { ask: WebTaskAsk; /** The prompt as a sentence, for screen readers. */ reason: string; computerName?: string; docked?: boolean; onChoose: (choice: WebTaskChoice) => Promise<void> }) {
  const choosing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = async (choice: WebTaskChoice) => {
    if (choosing.current) return;
    choosing.current = true;
    setBusy(true);
    setError(null);
    try { await onChoose(choice); }
    catch (e) { setError((e as Error).message); }
    finally { choosing.current = false; setBusy(false); }
  };
  const words = webTaskWords(ask, computerName);
  const careful = ask.kind === 'stop' && (ask.stop === 'pay' || ask.stop === 'password' || ask.signedIn === true);
  const buttonClass = 'btn h-7 px-3! py-0! text-xs! disabled:opacity-50';
  const Icon = ask.kind === 'download' ? GfDownloadIcon : ask.kind === 'stop' ? ShieldQuestionIcon : GfGlobeIcon;
  const reasons = declineReasonsFor(ask);
  const size = ask.kind === 'download' ? downloadSize(ask.bytes) : '';
  return (
    <div
      className={docked ? 'slide-up mb-2 rounded-xl px-4 py-3' : 'slide-up border-t border-line px-5 py-3'}
      data-approval-docked={docked || undefined}
      data-web-task-card={ask.kind === 'stop' ? `stop-${ask.stop}` : ask.kind}
      style={{ background: 'var(--surface-2)', borderInlineStart: careful ? '3px solid var(--danger)' : undefined }}
      role="alertdialog"
      aria-label={`${words.title}: ${reason}`}
      aria-busy={busy}
      onKeyDown={(e) => handleWebTaskKey(e, ask, (choice) => void choose(choice))}
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-start gap-3">
        <span data-icon-hover className="mt-0.5"><Icon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1 basis-72">
          <div className="text-sm font-semibold">{words.title}</div>
          {ask.kind === 'task' && (
            <>
              <p className="mt-0.5 text-xs text-ink">{ask.goal}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">{ask.sites.map((site) => <Site key={site} host={site} />)}</div>
              <p className="mt-1.5 text-2xs text-ink-faint">Nekko works on these sites without asking at each step. It still asks before paying, typing a password, sending, deleting, saving a file or using another site.</p>
            </>
          )}
          {ask.kind === 'stop' && (
            <>
              {ask.stop !== 'site' && <code className="mt-0.5 block whitespace-pre-wrap break-words font-mono text-xs text-ink-soft" data-web-task-step>{ask.step}</code>}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {ask.host && <Site host={ask.host} />}
                {ask.stop === 'site' && <span className="text-2xs text-ink-faint">{ask.signedIn ? 'Not one of the sites you approved, and Nekko’s browser is signed in there.' : 'Not one of the sites you approved for this task.'}</span>}
              </div>
            </>
          )}
          {ask.kind === 'download' && (
            <>
              <p className="mt-0.5 text-xs text-ink"><span className="font-mono" data-web-task-file>{ask.name}</span>{size && <span className="text-ink-faint"> · {size}</span>}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {ask.host && <Site host={ask.host} />}
                <span className="min-w-0 truncate text-2xs text-ink-faint" title={ask.folder}>to {ask.folder}</span>
              </div>
              {!ask.safe && <p className="mt-1.5 text-2xs text-ink-faint">This kind of file can run or unpack other files, so Nekko always asks before saving it.</p>}
            </>
          )}
          {ask.kind === 'sign_in' && (
            <p className="mt-0.5 text-xs text-ink-faint">A window opens on its page. Sign in, then close the window. Nekko cannot see the page while the window is open, and the sign-in is kept on this computer only.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button disabled={busy} className={`${buttonClass} btn-outline`} onClick={() => void choose({ ok: false })} title={`${words.no} (N or Esc)`}>{words.no}</button>
          <button disabled={busy} className={`${buttonClass} btn-primary`} onClick={() => void choose({ ok: true })} title={webTaskKeyApproves(ask) ? `${words.yes} (Y)` : words.yes}>{words.yes}</button>
          {ask.kind === 'download' && ask.rule && (
            <>
              <button disabled={busy} className={`${buttonClass} btn-outline`} data-download-always="site" onClick={() => void choose({ ok: true, always: 'site' })} title={`Save, and stop asking for documents, images and spreadsheets from ${ask.host}. Programs and archives still ask.`}>Always from {ask.host}</button>
              <button disabled={busy} className={`${buttonClass} btn-outline`} data-download-always="safe" onClick={() => void choose({ ok: true, always: 'safe' })} title="Save, and stop asking for documents, images and spreadsheets from any site of a task. Programs and archives still ask.">Always save safe files</button>
            </>
          )}
        </div>
      </div>
      {reasons.length > 0 && (
        <div className="mx-auto mt-2 flex max-w-5xl flex-wrap items-center gap-1.5 ps-8" data-web-task-reasons>
          <span className="text-2xs text-ink-faint">Or say why not:</span>
          {DECLINE_REASONS.filter((r) => reasons.includes(r.key)).map((r) => (
            <button key={r.key} type="button" disabled={busy} data-decline-reason={r.key} className="rounded-full border border-line px-2 py-0.5 text-2xs text-ink-soft outline-hidden hover:bg-(--surface-3) focus-visible:ring-2 focus-visible:ring-(--ring) disabled:opacity-50" onClick={() => void choose({ ok: false, reason: r.key })}>{r.label}</button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="mx-auto mt-2 max-w-5xl text-xs text-(--danger)">{error}</p>}
    </div>
  );
}
