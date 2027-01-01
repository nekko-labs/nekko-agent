// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  NOTICE_ACTION_LABELS, dismissBillingNotice, noticeActionLabel, refreshBillingNotices, resetDismissedBillingNotices,
  setBillingNotices, visibleBillingNotices, type BillingNotice,
} from './billingNotices.js';

const web = await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../website/account/notices.js')).href) as {
  NOTICE_ACTION_LABELS: Record<string, string>;
  noticeActionLabel: (a: string) => string;
};

const mk = (over: Partial<BillingNotice>): BillingNotice => ({
  id: 'cancels-on:2027-04-01', kind: 'cancels-on', severity: 'info', text: 'Your subscription ends on 1 April 2027. You keep Pro until then.',
  date: '2027-04-01T00:00:00.000Z', action: 'resume', dismissible: true, neutralText: 'n', ...over,
});

afterEach(() => { resetDismissedBillingNotices(); setBillingNotices([]); vi.restoreAllMocks(); });

describe('billing notices in the app', () => {
  it('words the buttons the way nekkoagent.com/account does', () => {
    expect(NOTICE_ACTION_LABELS).toEqual(web.NOTICE_ACTION_LABELS);
    for (const a of Object.keys(NOTICE_ACTION_LABELS)) expect(noticeActionLabel(a)).toBe(web.noticeActionLabel(a));
    expect(noticeActionLabel('nope')).toBe('');
  });

  it('a dismissed notice stays hidden, one that cannot be dismissed never does', () => {
    const soft = mk({});
    const hard = mk({ id: 'payment-retries-ended:2027-03-01', severity: 'urgent', dismissible: false });
    dismissBillingNotice(soft);
    dismissBillingNotice(hard);
    expect(visibleBillingNotices([soft, hard])).toEqual([hard]);
    expect(visibleBillingNotices([{ ...soft, id: 'cancels-on:2027-05-01' }])).toHaveLength(1);
  });

  it('reads the notices from the API and keeps the last ones when it cannot', async () => {
    const cloudApi = vi.fn()
      .mockResolvedValueOnce({ notices: [mk({})] })
      .mockRejectedValueOnce(new Error('offline'));
    (window as unknown as { nekko: unknown }).nekko = { cloudApi };
    await refreshBillingNotices(true);
    expect(cloudApi).toHaveBeenCalledWith('GET', '/v1/billing/account', undefined);
    await refreshBillingNotices(true);
    expect(visibleBillingNotices([mk({})])).toHaveLength(1);
  });

  it('does not read twice within 30 seconds unless forced', async () => {
    const cloudApi = vi.fn().mockResolvedValue({ notices: [] });
    (window as unknown as { nekko: unknown }).nekko = { cloudApi };
    await refreshBillingNotices(true, 1_000_000);
    await refreshBillingNotices(false, 1_010_000);
    expect(cloudApi).toHaveBeenCalledTimes(1);
    await refreshBillingNotices(false, 1_040_000);
    expect(cloudApi).toHaveBeenCalledTimes(2);
  });
});
