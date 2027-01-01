import { useId, useLayoutEffect, useRef, useState } from 'react';

import type { SystemPermissionAsk, ToolCall, WebTaskAsk } from '@nekko-agent/shared';
import { ShieldQuestionIcon } from '../../gentleface-icons.js';
import { offersToolScope, type ApprovalScope } from './approval-decision.js';
import { confirmYolo } from '../YoloWarning.js';
import { StatusDot } from '../primitives/Badge.js';
import { WebTaskCard, type WebTaskChoice } from './WebTaskCard.js';
import { SystemPermissionCard } from './SystemPermissionCard.js';
import { handleApprovalKey } from './approvalKeys.js';

export { handleApprovalKey };

export interface PendingApproval {
  call: ToolCall;
  reason: string;
  severity: 'low' | 'medium' | 'high';
  /** A web task's prompt: drawn as a `WebTaskCard` instead of this bar. */
  webTask?: WebTaskAsk;
  /** Controlling another Mac app: drawn as a `SystemPermissionCard`. */
  systemPermission?: SystemPermissionAsk;
}

/** A tool-only MCP grant does not change the chat's approval mode. */
export function approvalNeedsYoloConfirmation(approved: boolean, scope: ApprovalScope): boolean {
  return approved && (scope === 'session' || scope === 'always');
}

/** True when a single-line element's content is cut off horizontally. */
export function isTruncated(el?: Pick<HTMLElement, 'scrollWidth' | 'clientWidth'> | null): boolean {
  return el ? el.scrollWidth > el.clientWidth : false;
}

/**
 * Whether the command needs a "Show full command" control: its collapsed line
 * is cut off, or it has line breaks the single line hides. Expanded text no
 * longer overflows, so the control stays while expanded to collapse it again.
 */
export function needsFullTextToggle(text: string, overflowing: boolean, expanded: boolean): boolean {
  return expanded || overflowing || /[\r\n]/.test(text);
}

type ApprovalBarProps = { approval: PendingApproval; computerName?: string; docked?: boolean; onDecide: (ok: boolean, scope?: ApprovalScope) => Promise<void> };

/**
 * The prompt for a call that waits on the person. A web task's prompt is
 * drawn as its card when the surface can answer one; everything else, and
 * every surface that cannot, gets the plain bar.
 */
export function ApprovalBar({ onChooseWebTask, ...props }: ApprovalBarProps & { /** Answers a web task's card; without it the plain bar shows. */ onChooseWebTask?: (choice: WebTaskChoice) => Promise<void> }) {
  const { approval } = props;
  if (approval.webTask && onChooseWebTask) return <WebTaskCard key={approval.call.id} ask={approval.webTask} reason={approval.reason} docked={props.docked} computerName={props.computerName} onChoose={onChooseWebTask} />;
  if (approval.systemPermission) return <SystemPermissionCard key={approval.call.id} ask={approval.systemPermission} call={approval.call} docked={props.docked} onDecide={(ok) => props.onDecide(ok)} />;
  return <PlainApprovalBar {...props} />;
}

/** Keyboard decisions stay scoped to this approval surface; Y approves once. */
function PlainApprovalBar({ approval, onDecide, computerName, docked = false }: { approval: PendingApproval; computerName?: string; /** In the composer column, as a card the floating plan rises above. */ docked?: boolean; onDecide: (ok: boolean, scope?: ApprovalScope) => Promise<void> }) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const deciding = useRef(false);
  const codeRef = useRef<HTMLElement>(null);
  const codeId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  // ChatPane keeps this bar mounted when one approval replaces another, so a
  // new request starts collapsed instead of inheriting the last one's state.
  const [shownCallId, setShownCallId] = useState(approval.call.id);
  if (shownCallId !== approval.call.id) {
    setShownCallId(approval.call.id);
    setExpanded(false);
  }

  const commandText = String((approval.call.input as Record<string, unknown>).command ?? JSON.stringify(approval.call.input));
  const showToggle = needsFullTextToggle(commandText, overflowing, expanded);

  // Measure the collapsed line after layout and whenever it resizes: a short
  // command can still be cut off in a narrow pane, such as a wall cell.
  useLayoutEffect(() => {
    const el = codeRef.current;
    if (expanded || !el) return;
    const measure = () => setOverflowing(isTruncated(el));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, commandText]);

  // Do not steal focus from another chat; shortcuts require focus inside this prompt.
  const decide = async (ok: boolean, scope: ApprovalScope = 'once') => {
    if (deciding.current) return;
    // Both "Allow all" choices switch the chat to YOLO.
    if (approvalNeedsYoloConfirmation(ok, scope) && !await confirmYolo()) return;
    deciding.current = true;
    setBusy(true);
    setError(null);
    try { await onDecide(ok, scope); }
    catch (e) { setError((e as Error).message); }
    finally { deciding.current = false; setBusy(false); }
  };

  const color =
    approval.severity === 'high' ? 'var(--danger)' : approval.severity === 'medium' ? 'var(--warning)' : 'var(--ink-faint)';
  const buttonClass = 'btn h-7 px-3! py-0! text-xs! disabled:opacity-50';
  return (
    <div
      className={docked ? 'slide-up mb-2 rounded-xl px-4 py-3' : 'slide-up border-t border-line px-5 py-3'}
      data-approval-docked={docked || undefined}
      style={{ background: 'var(--surface-2)' }}
      role="alertdialog"
      aria-label={`Approval required: ${approval.reason}`}
      aria-busy={busy}
      onKeyDown={(e) => handleApprovalKey(e, (ok) => void decide(ok))}
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3">
        <span data-icon-hover><ShieldQuestionIcon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">Approval required</span>
            <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-ink-soft" data-approval-severity={approval.severity}><StatusDot color={color} />{approval.severity}</span>
            <span className="text-xs text-ink-faint">{approval.reason}</span>
          </div>
          <code
            ref={codeRef}
            id={codeId}
            className={`mt-0.5 block font-mono text-xs text-ink-soft ${expanded ? 'max-h-40 overflow-y-auto whitespace-pre-wrap break-all' : 'truncate'}`}
            title={commandText}
          >
            {commandText}
          </code>
          {showToggle && (
            <button
              type="button"
              className="mt-1 rounded-sm text-2xs font-medium text-ink-faint underline decoration-dotted outline-hidden hover:text-ink-soft hover:decoration-solid focus-visible:ring-2 focus-visible:ring-(--ring)"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              aria-controls={codeId}
            >
              {expanded ? 'Show less' : 'Show full command'}
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button ref={denyRef} disabled={busy} className={`${buttonClass} btn-outline`} onClick={() => void decide(false)} title="Deny (N or Esc)">Deny</button>
          <button disabled={busy} className={`${buttonClass} btn-primary`} onClick={() => void decide(true)} title="Approve (Y)">{computerName ? `Approve on ${computerName}` : 'Approve'}</button>
          {offersToolScope(approval.call.name) && (
            <button disabled={busy} className={`${buttonClass} btn-outline`} data-approval-scope="tool" onClick={() => void decide(true, 'tool')} title={`Approve, and stop asking for ${approval.call.name} in this chat. Other tools still ask.`}>Always allow this tool</button>
          )}
          <button disabled={busy} className={`${buttonClass} btn-outline`} onClick={() => void decide(true, 'session')} title="Allow all for the rest of this chat, including folders outside it. Deny rules still block.">Allow all this session</button>
          <button disabled={busy} className={`${buttonClass} btn-outline`} onClick={() => void decide(true, 'always')} title="Allow all in this chat, including folders outside it, and make No restrictions the default for new chats. Deny rules still block.">Always allow all</button>
        </div>

      </div>
      {error && <p role="alert" className="mx-auto mt-2 max-w-5xl text-xs text-(--danger)">{error}</p>}
    </div>
  );
}
