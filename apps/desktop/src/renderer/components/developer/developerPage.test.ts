import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { ONBOARDING_VERSION } from '@nekko-agent/shared';
import { replayPatch, resetPatch } from '../onboarding/onboardingReplay.js';
import { EXPERIMENTAL_FLAGS } from '../../settingsIndex.js';
import { changedFlagCount, flagChanged, flagsResetPatch, REPLAY_STEPS } from './developerPage.js';

const settings = (experimental: AppSettings['experimental']) => ({ experimental }) as AppSettings;

describe('Developer flags', () => {
  it('counts the flags that are on', () => {
    expect(changedFlagCount(null)).toBe(0);
    expect(changedFlagCount(settings({ design: true, memory: false, training: true }))).toBe(2);
  });

  it('offers New automations, off until someone turns it on', () => {
    expect(EXPERIMENTAL_FLAGS.map((f) => f.key)).toContain('newAutomations');
    expect(flagChanged(null, 'newAutomations')).toBe(false);
    expect(flagChanged(settings({}), 'newAutomations')).toBe(false);
    expect(flagChanged(settings({ newAutomations: true }), 'newAutomations')).toBe(true);
  });

  it('resets every registry flag and keeps other keys', () => {
    const patch = flagsResetPatch(settings({ design: true, unknownFlag: true } as AppSettings['experimental']));
    expect(patch.experimental).toMatchObject({ design: false, training: false, memory: false, profiles: false, resourceQueue: false, workflowLoopbackListener: false, newAutomations: false, unknownFlag: true });
  });
});

describe('Developer setup', () => {
  const terms = { version: '2026-12-07', at: 1 };

  it('replays from a page, keeping outcomes and the accepted Terms', () => {
    const prev = { version: ONBOARDING_VERSION, completedAt: 5, steps: { welcome: 'done' as const }, terms };
    expect(replayPatch(prev, 'you')).toEqual({ onboarding: { version: ONBOARDING_VERSION, step: 'you', steps: { welcome: 'done' }, terms } });
  });

  it('replays a never-run setup from the first page with an outcome map, so the theme stays', () => {
    expect(replayPatch(undefined)).toEqual({ onboarding: { version: ONBOARDING_VERSION, step: 'welcome', steps: {} } });
  });

  it('resets setup so it opens from the start at the next launch', () => {
    expect(resetPatch()).toEqual({ onboarding: { version: ONBOARDING_VERSION, step: 'welcome' } });
  });

  it('offers every setup page', () => {
    expect(REPLAY_STEPS.map((s) => s.id)).toEqual(['welcome', 'you', 'models', 'cloud', 'setup', 'import', 'look']);
  });
});
