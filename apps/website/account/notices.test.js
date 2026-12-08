import {describe, test, expect, beforeEach} from 'vitest';
import {dismissNotice, noticeActionLabel, resetDismissed, visibleNotices} from './notices.js';

const info = {id: 'cancels-on:2027-04-01', dismissible: true, action: 'resume', severity: 'info', text: 'x'};
const must = {id: 'payment-retries-ended:2027-03-01', dismissible: false, action: 'view-plan', severity: 'urgent', text: 'y'};

beforeEach(resetDismissed);

describe('billing notices on the account page', () => {
  test('words the buttons', () => {
    expect(noticeActionLabel('add-payment-method')).toBe('Add a payment method');
    expect(noticeActionLabel('update-payment-method')).toBe('Update payment method');
    expect(noticeActionLabel('resume')).toBe('Resume');
    expect(noticeActionLabel('nope')).toBe('');
  });

  test('a dismissed notice stays hidden for the visit', () => {
    expect(visibleNotices([info, must])).toHaveLength(2);
    dismissNotice(info);
    expect(visibleNotices([info, must])).toEqual([must]);
  });

  test('a notice that cannot be dismissed is never hidden', () => {
    dismissNotice(must);
    expect(visibleNotices([must])).toEqual([must]);
  });

  test('a new notice for a new date is not hidden by an old dismissal', () => {
    dismissNotice(info);
    expect(visibleNotices([{...info, id: 'cancels-on:2027-05-01'}])).toHaveLength(1);
  });

  test('copes with nothing', () => {
    expect(visibleNotices(undefined)).toEqual([]);
  });

  test('writes nothing to the device', () => {
    const before = localStorage?.length ?? 0;
    dismissNotice(info);
    expect(localStorage?.length ?? 0).toBe(before);
  });
});
