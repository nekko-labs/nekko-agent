/**
 * Billing notices on the account page. The words come from the Cloud API
 * (`notices` on GET /v1/billing/account); this file only places them and
 * words the buttons. The desktop app has the same button words in
 * apps/desktop/src/renderer/billingNotices.ts and a test compares the two.
 */
import {el} from './ui.js';

/** Notices hidden in this tab. A reload brings a dismissible notice back: nothing is written to the device. */
const dismissed = new Set();

/** The words on each notice's button. */
export const NOTICE_ACTION_LABELS = {
  'add-payment-method': 'Add a payment method',
  'update-payment-method': 'Update payment method',
  resume: 'Resume',
  'view-plan': 'View plan',
};

export function noticeActionLabel(action) {
  return NOTICE_ACTION_LABELS[action] ?? '';
}

/** Hide a dismissible notice for this visit. One that cannot be dismissed is never hidden. */
export function dismissNotice(notice) {
  if (notice?.dismissible) dismissed.add(notice.id);
}

/** Forget every dismissal (tests). */
export function resetDismissed() {
  dismissed.clear();
}

/** The notices to show: a dismissed one stays hidden, unless it cannot be dismissed. */
export function visibleNotices(notices) {
  return (Array.isArray(notices) ? notices : []).filter(n => !n.dismissible || !dismissed.has(n.id));
}

/**
 * Draw the notices into `parent` (above the plan). `onAction(action, notice)`
 * runs the fitting action; pass null for an action that is already on screen.
 * The region is polite: it opens without taking focus.
 */
export function renderNotices(parent, notices, onAction) {
  const list = visibleNotices(notices);
  if (!list.length) return null;
  const region = el('div', null, parent);
  region.className = 'notices';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  for (const n of list) {
    const wrap = el('div', null, region);
    wrap.className = 'notice-wrap';
    wrap.dataset.noticeId = n.id;
    const inner = el('div', null, wrap);
    const item = el('div', null, inner);
    item.className = 'notice ' + n.severity;
    el('span', null, item).className = 'notice-dot';
    el('span', n.text, item).className = 'notice-text';
    const label = noticeActionLabel(n.action);
    if (label && onAction) {
      const b = el('button', label, item);
      b.type = 'button';
      b.className = 'notice-action';
      b.onclick = () => onAction(n.action, n);
    }
    if (n.dismissible) {
      const x = el('button', 'Dismiss', item);
      x.type = 'button';
      x.className = 'notice-dismiss';
      x.setAttribute('aria-label', 'Dismiss: ' + n.text);
      x.onclick = () => {
        dismissNotice(n);
        wrap.classList.add('leaving');
        // Fade first, then the gap closes (see account.css).
        setTimeout(() => wrap.remove(), 330);
      };
    }
  }
  return region;
}
