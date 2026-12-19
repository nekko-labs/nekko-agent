import { describe, expect, it } from 'vitest';
import { simpleShown } from '@nekko-agent/shared';
import { MINIMAL_HIDES, PROFILES, currentLevel, levelChoices, levelForProfile, monitorsDefault, validEmail } from './aboutYou.js';
import { ONBOARDING_STEPS, SKIPPABLE_STEP_IDS, WIDE_STEP_IDS } from './onboardingMachine.js';

describe('setup about-you answers', () => {
  it('seeds Detailed and monitors only for developers, Minimal for explorers', () => {
    expect(levelForProfile('developer')).toBe('detailed');
    expect(levelForProfile('exploring')).toBe('minimal');
    expect(levelForProfile('designer')).toBe('regular');
    expect(levelForProfile(undefined)).toBe('regular');
    expect(PROFILES.filter((p) => monitorsDefault(p.level)).map((p) => p.id)).toEqual(['developer']);
  });

  it('turns each level into What shows choices that read back as that level', () => {
    const minimal = levelChoices('minimal');
    for (const id of MINIMAL_HIDES) expect(simpleShown(id, minimal, { changes: true })).toBe(false);
    expect(levelChoices('regular')).toEqual({});
    expect(simpleShown('stats', levelChoices('detailed'))).toBe(true);
    for (const level of ['minimal', 'regular', 'detailed'] as const) expect(currentLevel(levelChoices(level))).toBe(level);
  });

  it('accepts what Nekko Cloud accepts', () => {
    for (const ok of ['a@b.co', ' ada@example.com ']) expect(validEmail(ok)).toBe(true);
    for (const bad of ['', 'a@b', '@b.co', 'a b@c.co', `${'a'.repeat(320)}@b.co`]) expect(validEmail(bad)).toBe(false);
  });

  it('asks about you before the models and the look, and only Your old chats and Cloud models can be skipped', () => {
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual(['welcome', 'updates', 'you', 'models', 'cloud', 'setup', 'import', 'look']);
    expect([...SKIPPABLE_STEP_IDS].sort()).toEqual(['cloud', 'import']);
    for (const id of WIDE_STEP_IDS) expect(ONBOARDING_STEPS.some((s) => s.id === id)).toBe(true);
  });
});
