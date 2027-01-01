import { describe, expect, it } from 'vitest';
import type { CloudStatus } from '@nekko-agent/shared';
import { shareGate } from './artifactShare.js';

const status = (account: CloudStatus['account'], signedIn = true) => ({ signedIn, account }) as CloudStatus;

describe('shareGate', () => {
  it('asks a signed-out computer to sign in', () => {
    expect(shareGate(null)).toBe('sign-in');
    expect(shareGate(status(null, false))).toBe('sign-in');
  });

  it('sends a free account to the plans', () => {
    expect(shareGate(status({ email: 'a@b.c', plan: 'free', canSync: false }))).toBe('upgrade');
  });

  it.each(['pro', 'team'])('never asks a %s account to upgrade when sharing is unavailable', (plan) => {
    const account = { email: 'a@b.c', plan, canSync: true };
    expect(shareGate(status(account))).toBe('unavailable');
    expect(shareGate(status({ ...account, staff: true, features: { libraryCloud: false } }))).toBe('unavailable');
  });

  it('uses the same paid plan check for staff as for other accounts', () => {
    const staff = { email: 'a@b.c', staff: true, features: { libraryCloud: true } };
    expect(shareGate(status({ ...staff, plan: 'free', canSync: false }))).toBe('upgrade');
    expect(shareGate(status({ ...staff, plan: 'pro', canSync: true }))).toBe('ready');
  });

  it('is ready for a paid account with the switch on', () => {
    expect(shareGate(status({ email: 'a@b.c', plan: 'pro', canSync: true, features: { libraryCloud: true } }))).toBe('ready');
    expect(shareGate(status({ email: 'a@b.c', plan: 'team', canSync: true, features: { libraryCloud: true } }))).toBe('ready');
  });
});
