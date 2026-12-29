import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AutomationPhone, RemoteDevice } from '@nekko-agent/shared';
import { activityReason, PhoneAccessView } from './RemoteAccess.js';

vi.mock('../store.js', () => ({ useStore: Object.assign(() => undefined, { getState: () => ({ pushToast: vi.fn() }) }) }));

const NOW = 1_760_000_000_000;
const phone: RemoteDevice = { id: 'p1', name: 'My iPhone', platform: 'ios', createdAt: 1, lastSeenAt: 2 };
const said = (extra: Partial<AutomationPhone>): AutomationPhone => ({ id: 'p1', name: 'My iPhone', state: 'allowed', at: NOW - 120_000, ...extra });
const html = (devices: RemoteDevice[], automations?: AutomationPhone[], openId: string | null = null, activity = {}) =>
  renderToStaticMarkup(<PhoneAccessView devices={devices} automations={automations} activity={activity} openId={openId} now={NOW} onSet={vi.fn()} onOpen={vi.fn()} />);

describe('A phone changing automations, in What phones can do', () => {
  it('says nothing about a phone that never asked', () => {
    expect(html([phone])).not.toContain('phone-automations');
    expect(html([phone])).toContain('needs your yes here, once per phone');
  });

  it('says who allowed it and when, and lets it be taken back', () => {
    const out = html([phone], [said({ by: 'sam' })]);
    expect(out).toContain('Can change automations. Allowed by sam, 2 mins ago.');
    expect(out).toContain('aria-label="Stop My iPhone changing automations"');
    expect(out).not.toContain('Allow…');
  });

  it('offers Allow while it waits and after it was turned down', () => {
    expect(html([phone], [said({ state: 'asked' })])).toContain('Asks to change automations.');
    const out = html([phone], [said({ state: 'declined' })]);
    expect(out).toContain('Can’t change automations.');
    expect(out).toContain('Allow…');
    expect(out).not.toContain('Take back');
  });

  it('lists a phone of the account that was allowed, with its activity and no switches', () => {
    const out = html([], [said({ id: 'fleet:d', name: 'Pixel', account: true, by: 'sam' })], 'fleet:d', { 'fleet:d': [{ at: NOW, channel: 'workflow:delete', ok: true }] });
    expect(out).toContain('Pixel');
    expect(out).toContain('From your Nekko Cloud account');
    expect(out).toContain('Take back');
    expect(out).toContain('Deleted an automation');
    expect(out).not.toContain('role="switch"');
  });

  it('names every change and refusal in the activity list', () => {
    const list = ['workflow:create', 'workflow:update', 'workflow:cancel', 'task:delete'].map((channel) => ({ at: NOW, channel, ok: false, reason: 'automations-ask' }));
    const out = html([phone], [], 'p1', { p1: list });
    for (const words of ['Made an automation', 'Changed an automation', 'Stopped an automation’s run', 'Deleted an automation']) expect(out).toContain(words);
    expect(out).toContain('Refused: waiting for your yes on this computer');
    expect(activityReason('automations-refused')).toBe('Refused: not allowed to change automations');
  });
});
