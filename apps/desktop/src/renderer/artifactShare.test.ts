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

  it('sends a paid account without the Library cloud switch to the plans too', () => {
    expect(shareGate(status({ email: 'a@b.c', plan: 'pro', canSync: true }))).toBe('upgrade');
  });

  it('is ready for a paid account with the switch on', () => {
    expect(shareGate(status({ email: 'a@b.c', plan: 'pro', canSync: true, features: { libraryCloud: true } }))).toBe('ready');
    expect(shareGate(status({ email: 'a@b.c', plan: 'team', canSync: true, features: { libraryCloud: true } }))).toBe('ready');
  });
});
