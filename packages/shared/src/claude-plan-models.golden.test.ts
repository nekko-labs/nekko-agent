import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_PLAN_RULES, PLAN_RULE_STALE_DAYS, claudePlanNote, claudePlanUsageNotice, modelRowState } from './claude-plan-models.js';
import type { LimitWindow, SubscriptionLimits } from './limits.js';
import { needsCredits } from './model-availability.js';
import { phoneLimitsView } from './phone-views.js';

interface PhoneLimits {
  windows: LimitWindow[];
  creditsAvailable: boolean;
  needsCredits?: Array<{ modelFamily: string; at?: number }>;
}

interface Case {
  name: string;
  modelId: string;
  plan: string | null;
  now: string;
  limits?: PhoneLimits;
  access: string | null;
  label: string | null;
  notice: string | null;
  noticeText: string | null;
  needsCredits: boolean;
  row: string;
}

// The fixture Swift (NekkoProtocol) and Kotlin (protocol) run too.
const fixture = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'claude-plan-models.json'), 'utf8')) as {
  staleDays: number;
  rules: unknown[];
  cases: Case[];
};

/** The desktop's limits behind a phone view: credits to spend reads as unlimited, none as a zero balance. */
const desktopLimits = (l: PhoneLimits | undefined): SubscriptionLimits | null => l
  ? {
    windows: l.windows,
    needsCredits: l.needsCredits?.map((n) => ({ modelFamily: n.modelFamily, at: n.at ?? 0 })),
    ...(l.creditsAvailable ? { creditsState: 'unlimited' as const } : { creditsState: 'balance' as const, creditsBalance: 0 }),
    updatedAt: 0,
    staleAfterMs: 300_000,
  }
  : null;

describe('claude-plan-models fixture', () => {
  it('holds the shipped catalog', () => {
    expect(fixture.rules).toEqual(CLAUDE_PLAN_RULES);
    expect(fixture.staleDays).toBe(PLAN_RULE_STALE_DAYS);
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const now = Date.parse(c.now);
    const limits = desktopLimits(c.limits);
    const note = c.plan === null ? null : claudePlanNote(c.modelId, c.plan, now);
    expect(note?.access ?? null).toBe(c.access);
    if (c.label !== null) expect(note?.label).toBe(c.label);
    const notice = claudePlanUsageNotice({ modelId: c.modelId, subscriptionType: c.plan, limits, now });
    expect(notice?.kind ?? null).toBe(c.notice);
    expect(notice?.text ?? null).toBe(c.noticeText);
    expect(needsCredits(c.modelId, limits)).toBe(c.needsCredits);
    expect(modelRowState({ modelId: c.modelId, subscriptionType: c.plan, limits, now })).toBe(c.row);
  });

  it('matches what the phone limits view sends', () => {
    for (const c of fixture.cases.filter((x) => x.limits)) {
      const view = phoneLimitsView(desktopLimits(c.limits)) as unknown as PhoneLimits;
      expect(view.creditsAvailable).toBe(c.limits!.creditsAvailable);
      expect(view.needsCredits).toEqual((c.limits!.needsCredits ?? []).map((n) => ({ modelFamily: n.modelFamily })));
    }
  });
});
