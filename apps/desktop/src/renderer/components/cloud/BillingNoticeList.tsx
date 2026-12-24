import React, { useState } from 'react';
import { dismissBillingNotice, noticeActionLabel, type BillingNotice } from '../../billingNotices.js';
import { tx, useTexts } from '../../texts.js';

/**
 * The billing notices where the plan shows: one quiet row each, the API's
 * words, the fitting action, a dismiss for the ones that may be hidden. The
 * list is a polite live region, so a notice that arrives is read without
 * taking focus.
 */
export function BillingNoticeList({ notices, onAction }: {
  notices: BillingNotice[];
  onAction: (action: BillingNotice['action'], notice: BillingNotice) => void;
}) {
  useTexts();
  // A dismissed row fades (160ms), then its gap closes, then it is forgotten.
  const [leaving, setLeaving] = useState<string[]>([]);
  const dismiss = (n: BillingNotice) => {
    setLeaving((l) => [...l, n.id]);
    window.setTimeout(() => dismissBillingNotice(n), 330);
  };
  if (!notices.length) return null;
  return (
    <div role="status" aria-live="polite" className="billing-notices mb-(--q-group)" data-testid="billing-notices">
      {notices.map((n) => {
        const label = noticeActionLabel(n.action);
        return (
          <div key={n.id} className={`billing-notice${leaving.includes(n.id) ? ' leaving' : ''}`} data-severity={n.severity} data-notice-id={n.id}>
            <div className="billing-notice-row">
              <span aria-hidden className="billing-notice-dot" />
              <span className="min-w-0 flex-1">{n.text}</span>
              {label && n.action !== 'view-plan' && (
                <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={() => onAction(n.action, n)}>{label}</button>
              )}
              {n.dismissible && (
                <button type="button" className="btn btn-ghost py-1 text-xs" aria-label={tx('Dismiss: {notice}', { notice: n.text })} onClick={() => dismiss(n)}>{tx('Dismiss')}</button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
