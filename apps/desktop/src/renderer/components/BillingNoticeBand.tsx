import React from 'react';
import { dismissBillingNotice, useBillingNotices } from '../billingNotices.js';
import { useStore } from '../store.js';

/**
 * A quiet band at the top of the window for an urgent billing notice (a payment
 * that failed, retries that ran out, a trial ending tomorrow with no method),
 * the way low disk space is shown. Only the most urgent one shows. It links to
 * Settings, Account, where every notice lives. One that cannot be dismissed
 * (retries ran out) has no dismiss button.
 */
export function BillingNoticeBand({ openAccount }: { openAccount: () => void }) {
  const notice = useBillingNotices().find((n) => n.severity === 'urgent');
  // In Settings the same notice is already in the plan list: say it once.
  const inSettings = useStore((s) => s.view === 'settings');
  if (!notice || inSettings) return null;
  return (
    <div
      role="status"
      data-billing-notice={notice.kind}
      className="fade-in flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2 text-sm text-danger-text"
      style={{ background: 'var(--danger-soft)' }}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: 'var(--danger)' }} />
      <span className="min-w-64 flex-1">{notice.text}</span>
      <span className="ml-auto flex gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={openAccount}>Open account</button>
        {notice.dismissible && (
          <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => dismissBillingNotice(notice)}>Not now</button>
        )}
      </span>
    </div>
  );
}
