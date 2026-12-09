import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore, type Toast } from '../store.js';

const COLOR = { info: 'var(--info)', error: 'var(--danger)', success: 'var(--success)' };
const TOAST_TIME = { hour: 'numeric', minute: '2-digit' } as const;

function ToastMetadata({ context }: { context: NonNullable<Toast['context']> }) {
  const at = new Date(context.at);
  return (
    <span className="mt-(--q-tight) block text-xs leading-snug text-ink-faint">
      <time dateTime={at.toISOString()} title={at.toLocaleString()}>{at.toLocaleTimeString(undefined, TOAST_TIME)}</time>
      {context.label && ` · ${context.label}`}
    </span>
  );
}

/**
 * Bottom-left notifications (errors, confirmations). At most a few show at
 * once (the store pushes older ones out); infos time out, errors stay until
 * clicked or closed. A message that repeats shows once with a ×N count. A
 * dismissed toast fades down briefly before it goes.
 */
export function Toasts() {
  const { toasts, dismissToast, runToastAction } = useStore(useShallow((s) => ({ toasts: s.toasts, dismissToast: s.dismissToast, runToastAction: s.runToastAction })));
  return <ToastList toasts={toasts} dismissToast={dismissToast} runToastAction={runToastAction} />;
}

/** The stack itself, from the toasts it is given (the store's, in the app). */
export function ToastList({ toasts, dismissToast, runToastAction }: { toasts: Toast[]; dismissToast: (id: string) => void; runToastAction: (id: string) => void }) {
  if (toasts.length === 0) return null;
  return (
    // On a phone the stack spans the screen above the tab bar; from sm up it is
    // a 20rem column in the corner.
    <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-[calc(4rem+env(safe-area-inset-bottom,0px)+8px)] left-4 right-4 z-50 flex flex-col gap-2 sm:right-auto sm:w-80 md:bottom-5 md:left-5">
      {toasts.map((t) => (
        <div
          key={t.id}
          data-toast={t.kind}
          data-leaving={t.leaving || undefined}
          className="toast-item card pointer-events-auto flex cursor-pointer items-start gap-3 p-3 shadow-(--shadow-float)"
          onClick={() => dismissToast(t.id)}
        >
          <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[t.kind] }} />
          <span className="min-w-0 flex-1 text-sm leading-snug [overflow-wrap:anywhere]">
            {t.message}
            {t.context && <ToastMetadata context={t.context} />}
          </span>
          {(t.count ?? 1) > 1 && (
            // Keyed by the count so each repeat replays the quiet fade.
            <span key={t.count} aria-label={`${t.count} times`} className="fade-in shrink-0 text-sm leading-snug tabular-nums text-ink-faint">
              ×{t.count}
            </span>
          )}
          {t.action && (
            // Undo and the like (#2406): its own button, so clicking the toast still just closes it.
            <button
              type="button"
              data-toast-action
              className="-my-0.5 shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-sm font-medium leading-snug text-accent hover:bg-surface-2"
              onClick={(e) => { e.stopPropagation(); runToastAction(t.id); }}
            >
              {t.action}
            </button>
          )}
          {t.kind === 'error' && (
            <button
              type="button"
              aria-label="Dismiss"
              className="-m-1 shrink-0 cursor-pointer rounded p-1 text-ink-faint hover:text-ink"
              onClick={(e) => { e.stopPropagation(); dismissToast(t.id); }}
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
