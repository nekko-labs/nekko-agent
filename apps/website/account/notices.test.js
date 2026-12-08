import {describe, test, expect} from 'vitest';
import {dismissNotice, noticeActionLabel, visibleNotices} from './notices.js';

const memory = () => {
  const m = new Map();
  return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v)};
};
const info = {id: 'cancels-on:2027-04-01', dismissible: true, action: 'resume', severity: 'info', text: 'x'};
const must = {id: 'payment-retries-ended:2027-03-01', dismissible: false, action: 'view-plan', severity: 'urgent', text: 'y'};

describe('billing notices on the account page', () => {
  test('words the buttons', () => {
    expect(noticeActionLabel('add-payment-method')).toBe('Add a payment method');
    expect(noticeActionLabel('update-payment-method')).toBe('Update payment method');
    expect(noticeActionLabel('resume')).toBe('Resume');
    expect(noticeActionLabel('nope')).toBe('');
  });

  test('a dismissed notice stays hidden', () => {
    const s = memory();
    expect(visibleNotices([info, must], s)).toHaveLength(2);
    dismissNotice(info, s);
    expect(visibleNotices([info, must], s)).toEqual([must]);
  });

  test('a notice that cannot be dismissed is never remembered or hidden', () => {
    const s = memory();
    dismissNotice(must, s);
    expect(visibleNotices([must], s)).toEqual([must]);
  });

  test('a new notice for a new date is not hidden by an old dismissal', () => {
    const s = memory();
    dismissNotice(info, s);
    expect(visibleNotices([{...info, id: 'cancels-on:2027-05-01'}], s)).toHaveLength(1);
  });

  test('copes with nothing and with broken storage', () => {
    expect(visibleNotices(undefined, memory())).toEqual([]);
    const broken = {getItem: () => '{not json', setItem: () => { throw new Error('full'); }};
    expect(visibleNotices([info], broken)).toEqual([info]);
    expect(() => dismissNotice(info, broken)).not.toThrow();
  });
});
