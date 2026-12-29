import { describe, expect, it } from 'vitest';
import type { ModelInfo } from './models.js';
import {
  fusionEnabled, modelCapability, fusionStrategy, FUSION_STRATEGIES, FUSION_APPROACHES, fusionApproach, fusionLead, fusionMode,
  fusionStrength, fusionExclusionPatch, fusionIncludes,
} from './fusion.js';
import { pickAcrossProviders, modelTier } from './model-select.js';
import type { ProviderPool } from './model-select.js';
const model = (id: string, providerId = 'cloud'): ModelInfo => ({ id, providerId, name: id });
const pool = (providerId: string, ids: string[], local = false): ProviderPool => ({ providerId, providerLabel: providerId, models: ids.map((id) => model(id, providerId)), local });

describe('Fusion permissions and capability scale', () => {
  it('requires both saved flags and never overrides privacy', () => {
    for (const autoModel of [false, true]) for (const autoProviderSwitch of [false, true]) {
      expect(fusionEnabled({ autoModel, autoProviderSwitch })).toBe(autoModel && autoProviderSwitch);
    }
    for (const privacy of ['offline', 'incognito']) expect(fusionEnabled({ autoModel: true, autoProviderSwitch: true, [privacy]: true })).toBe(false);
    expect(fusionEnabled()).toBe(false);
  });
  it('classifies small variants before top families, with provider-scoped overrides', () => {
    expect(modelCapability(model('gpt-5-mini')).tier).toBe('small');
    expect(modelCapability(model('claude-sonnet')).tier).toBe('medium');
    expect(modelCapability(model('claude-opus')).tier).toBe('large');
    expect(modelCapability(model('qwen-32b')).tier).toBe('medium');
    expect(modelCapability(model('qwen-8b')).tier).toBe('small');
    expect(modelCapability(model('llama-70b')).tier).toBe('large');
    expect(modelCapability(model('llama-405b')).tier).toBe('frontier');
    expect(modelCapability(model('mystery')).source).toBe('unknown');
    const overrides = { 'cloud::mystery': 'frontier' as const };
    expect(modelCapability(model('mystery'), overrides)).toEqual({ tier: 'frontier', source: 'user' });
    expect(modelCapability(model('mystery', 'another'), overrides).tier).toBeUndefined();
    expect(modelTier(model('gpt-5-mini'), { 'cloud::gpt-5-mini': 'small' })).toBeLessThan(modelTier(model('gpt-5')));
  });
  it.each([
    ['openai/gpt-6.3-astra', 'GPT-6.3 Astra', 'frontier'],
    ['gpt-6-astra', 'GPT-6-Astra', 'frontier'],
    ['gpt-6.2-sol', 'GPT-6.2 Sol', 'large'],
    ['alias', 'GPT-6.1 Terra', 'medium'],
    ['gpt-6-luna', 'GPT-6 Luna', 'small'],
    ['gpt-6.3-astra-mini', 'GPT-6.3 Astra Mini', 'small'],
    ['gpt-6.3-unknown', 'GPT-6.3 Unknown', undefined],
    ['gpt-60-astra', 'GPT-60 Astra', undefined],
    ['gpt-6-solar', 'GPT-6 Solar', undefined],
  ] as const)('classifies the GPT-6 rung for %s (%s)', (id, name, tier) => {
    expect(modelCapability({ ...model(id), name })).toEqual(tier ? { tier, source: 'suggested' } : { source: 'unknown' });
  });
  it('defaults safely when a persisted strategy is unknown', () => {
    expect(fusionStrategy({ strategy: 'invalid' as never })).toBe('balanced');
  });
});

describe('Fusion strategies', () => {
  const cloud = pool('cloud', ['claude-haiku', 'claude-sonnet', 'claude-opus']);
  const local = pool('local', ['qwen-8b', 'qwen-32b'], true);
  const pick = (strategy: typeof FUSION_STRATEGIES[number]['id'], prompt = 'hello', pools = [cloud, local]) => pickAcrossProviders(pools, prompt, { strategy, switchOnCapacity: true, homeProviderId: 'cloud' });
  it('does not grant switching just because a strategy was saved', () => {
    expect(pickAcrossProviders([cloud, local], 'hello', { strategy: 'local-first', homeProviderId: 'cloud' })?.providerId).toBe('cloud');
  });
  it('quality chooses the strongest; balanced and economical choose suitable lower tiers', () => {
    expect(pick('quality')?.modelId).toBe('claude-opus');
    // A Small local model never leads a chat, so the Small pick is the cloud one (#4527).
    expect(pick('balanced')?.modelId).toBe('claude-haiku');
    // Economical takes the free Medium local model over a paid Small cloud one.
    expect(pick('economical')?.modelId).toBe('qwen-32b');
    expect(pick('balanced', 'Architect a distributed system')?.tier).toBe(3);
  });
  it('local-first requires a suitable tier, rather than silently downgrading', () => {
    expect(pick('local-first', 'Architect a distributed system')?.modelId).toBe('qwen-32b');
    expect(pick('local-first', 'Architect a distributed system', [cloud, pool('local', ['qwen-8b'], true)])?.modelId).toBe('claude-sonnet');
  });
  it('capacity fallback stays home while healthy', () => {
    expect(pick('capacity')?.providerId).toBe('cloud');
  });
  it('unknown and non-chat models are excluded from tier routing', () => {
    expect(pick('quality', 'hello', [pool('cloud', ['mystery', 'text-embedding-3-small'])])).toBeNull();
  });
  it('routes even if the home catalog is empty', () => {
    expect(pick('balanced', 'hello', [pool('cloud', []), local])?.modelId).toBe('qwen-32b');
  });
  it('reports no eligible model rather than pretending the blocked home pick can run', () => {
    const blocked = { ...cloud, models: cloud.models.map((m) => ({ ...m, availability: { status: 'blocked' as const, reason: 'rate-limited' as const, detail: 'Blocked' } })) };
    expect(pick('quality', 'hello', [blocked])).toBeNull();
  });
  it('economical can prefer a cheaper larger model while balanced prefers the closest tier', () => {
    const pools = [pool('cloud', ['gpt-5-mini']), pool('local', ['llama-70b'], true)];
    expect(pick('balanced', 'hello', pools)?.modelId).toBe('gpt-5-mini');
    expect(pick('economical', 'hello', pools)?.modelId).toBe('llama-70b');
  });
  it('capacity fallback retains a ready model on a partly blocked provider', () => {
    const partiallyBlocked = { ...cloud, models: cloud.models.map((m) => m.id === 'claude-opus' ? { ...m, availability: { status: 'blocked' as const, reason: 'rate-limited' as const } } : m) };
    expect(pick('capacity', 'hello', [partiallyBlocked, local])?.providerId).toBe('cloud');
  });
  it('manual tiers affect Fusion selection without classifying a same-named model on another provider', () => {
    const pools = [cloud, pool('local', ['custom'], true), pool('other', ['custom'], true)];
    expect(pickAcrossProviders(pools, 'hello', { strategy: 'quality', switchOnCapacity: true, homeProviderId: 'cloud', tierOverrides: { 'local::custom': 'frontier' } })?.providerId).toBe('local');
  });
});

describe('Fusion and photos', () => {
  const said = (id: string, inputModalities: string): ModelInfo => ({ ...model(id, 'local'), details: { inputModalities } });
  const local = (...models: ModelInfo[]): ProviderPool => ({ providerId: 'local', providerLabel: 'local', models, local: true });
  const blind = said('qwen-70b', 'text');
  const cloud = pool('cloud', ['claude-sonnet']);
  const pick = (pools: ProviderPool[], photos: boolean, primary?: { providerId: string; modelId: string }) =>
    pickAcrossProviders(pools, 'What are these?', { strategy: 'quality', switchOnCapacity: true, homeProviderId: 'local', photos, primary });
  it('picks a model that can see when the message or chat has a photo', () => {
    expect(pick([local(blind), cloud], false)?.modelId).toBe('qwen-70b');
    expect(pick([local(blind), cloud], true)?.modelId).toBe('claude-sonnet');
    expect(pick([local(blind, said('qwen-32b', 'text,image'))], true)?.modelId).toBe('qwen-32b');
  });
  it('passes over a primary model that cannot see', () => {
    expect(pick([local(blind), cloud], true, { providerId: 'local', modelId: 'qwen-70b' })?.modelId).toBe('claude-sonnet');
  });
  it('keeps a model whose inputs are unknown, and still answers when nothing can see', () => {
    expect(pick([local(model('qwen-70b', 'local')), cloud], true)?.modelId).toBe('qwen-70b');
    expect(pick([local(blind)], true)?.modelId).toBe('qwen-70b');
  });
});

describe('Fusion lead, subagents and model list (#4527)', () => {
  const cloud = pool('cloud', ['claude-haiku', 'claude-sonnet', 'claude-opus']);
  const local = pool('local', ['qwen-8b', 'qwen-32b'], true);
  const pick = (opts: Parameters<typeof pickAcrossProviders>[2], prompt = 'Architect a distributed system', pools = [cloud, local]) =>
    pickAcrossProviders(pools, prompt, { strategy: 'balanced', switchOnCapacity: true, homeProviderId: 'cloud', ...opts });

  it('reads a chat on one model as off, Auto from before as Fusion on its provider, and Fusion as every provider', () => {
    expect(fusionMode(null)).toBe('off');
    expect(fusionMode({ autoModel: false, autoProviderSwitch: true })).toBe('off');
    expect(fusionMode({ autoModel: true })).toBe('provider');
    expect(fusionMode({ autoModel: true, autoProviderSwitch: true, offline: true })).toBe('provider');
    expect(fusionMode({ autoModel: true, autoProviderSwitch: true })).toBe('all');
  });
  it('folds local-first into a Balanced approach with a local lead', () => {
    expect(fusionApproach({ strategy: 'local-first' })).toBe('balanced');
    expect(fusionLead({ strategy: 'local-first' })).toBe('local');
    expect(fusionLead({ strategy: 'local-first', lead: 'cloud' })).toBe('cloud');
    expect(fusionLead()).toBe('cloud');
    expect(FUSION_APPROACHES.map((a) => a.id)).not.toContain('local-first');
  });
  it('lets a Medium model lead and a Small one run subagents; an unclassified one does neither', () => {
    expect(fusionStrength(model('qwen-32b'))).toEqual({ tier: 'medium', canLead: true, canSubagent: true });
    expect(fusionStrength(model('qwen-8b'))).toEqual({ tier: 'small', canLead: false, canSubagent: true });
    expect(fusionStrength(model('mystery'))).toEqual({ tier: undefined, canLead: false, canSubagent: false });
    expect(fusionStrength(model('mystery'), { 'cloud::mystery': 'large' }).canLead).toBe(true);
  });
  it('keeps exclusions as a list, so a new model is included by default', () => {
    const out = fusionExclusionPatch(undefined, 'lead', ['local::qwen-8b', 'cloud::claude-opus'], false);
    expect(out.excluded?.lead).toEqual(['cloud::claude-opus', 'local::qwen-8b']);
    expect(fusionIncludes(out, 'lead', 'cloud::claude-opus')).toBe(false);
    expect(fusionIncludes(out, 'subagents', 'cloud::claude-opus')).toBe(true);
    expect(fusionIncludes(out, 'lead', 'cloud::new-model')).toBe(true);
    expect(fusionExclusionPatch(out, 'lead', ['cloud::claude-opus'], true).excluded?.lead).toEqual(['local::qwen-8b']);
  });
  it('prefers the chosen side for the lead, within the tier the task needs', () => {
    expect(pick({ lead: 'local' })?.modelId).toBe('qwen-32b');
    expect(pick({ lead: 'cloud' })?.modelId).toBe('claude-sonnet');
  });
  it('never hands the lead to a local model below Medium, even when local is preferred', () => {
    expect(pick({ lead: 'local' }, 'hello', [cloud, pool('local', ['qwen-8b'], true)])?.providerId).toBe('cloud');
    expect(pick({ lead: 'local' }, 'hello', [pool('local', ['qwen-8b'], true)])).toBeNull();
  });
  it('skips models taken out of the lead list', () => {
    expect(pick({ lead: 'local', excluded: new Set(['local::qwen-32b']) })?.modelId).toBe('claude-sonnet');
    expect(pick({ excluded: new Set(['cloud::claude-sonnet']) })?.modelId).not.toBe('claude-sonnet');
  });
});

describe('Fusion subscription pressure', () => {
  const subscription = (id: string, ids = ['gpt-6-terra']): ProviderPool => ({ ...pool(id, ids), auth: 'subscription', tokenKey: id });
  const home = subscription('home');
  const other = subscription('other');
  const usage = (usedPercent: number, modelFamily?: string) => ({
    updatedAt: Date.now(), staleAfterMs: 60_000,
    windows: [{ id: 'window', label: 'Window', scope: modelFamily ? 'model' as const : 'weekly' as const,
      modelFamily, usedPercent, resetAt: Date.now() + 60_000, status: 'allowed' as const }],
  });
  const pick = (pools: ProviderPool[], strategy: 'balanced' | 'quality' | 'capacity' = 'balanced') =>
    pickAcrossProviders(pools, 'hello', { strategy, switchOnCapacity: true, homeProviderId: home.providerId });

  it('combines fresh quota and live chat pressure without overreacting to either small signal', () => {
    const warming = { ...home, limits: usage(75) };
    expect(pick([warming, other])?.providerId).toBe('home');
    expect(pick([{ ...home, activeSubscriptionChats: 1 }, other])?.providerId).toBe('home');
    expect(pick([{ ...warming, activeSubscriptionChats: 1 }, other])).toMatchObject({ providerId: 'other', reason: expect.stringContaining('lower subscription pressure') });
    expect(pick([{ ...home, activeSubscriptionChats: 4 }, other])?.providerId).toBe('other');
    expect(pick([{ ...home, limits: usage(90) }, other])?.providerId).toBe('other');
  });

  it('uses only fresh, applicable, unexpired windows for soft pressure', () => {
    for (const limits of [usage(90, 'astra'), { ...usage(90), updatedAt: 1 }, {
      ...usage(90), windows: usage(90).windows.map(w => ({ ...w, resetAt: 1 })),
    }]) expect(pick([{ ...home, limits }, other])?.providerId).toBe('home');
    expect(pick([{ ...home, limits: usage(90, 'terra') }, other])?.providerId).toBe('other');
  });

  it('honors an available explicit primary, then uses pressure among fallback models', () => {
    const primary = { providerId: home.providerId, modelId: 'gpt-6-terra' };
    const fallback = subscription('fallback');
    const choose = (used: number) => pickAcrossProviders([
      { ...home, limits: usage(used), activeSubscriptionChats: 4 },
      { ...other, limits: usage(90), activeSubscriptionChats: 4 },
      fallback,
    ], 'hello', { strategy: 'balanced', switchOnCapacity: true, homeProviderId: home.providerId, primary });
    expect(choose(94)?.providerId).toBe('home');
    expect(choose(95)?.providerId).toBe('fallback');
  });

  it('does not block the only eligible model or bypass an actual cap', () => {
    expect(pick([{ ...home, limits: usage(94), activeSubscriptionChats: 4 }])?.providerId).toBe('home');
    expect(pick([{ ...home, limits: usage(95) }])).toBeNull();
  });

  it('preserves Quality first and only moves Capacity fallback to a suitable lower-risk model', () => {
    const running = { ...subscription('home', ['gpt-6.3-astra']), activeSubscriptionChats: 4 };
    expect(pick([running, other], 'quality')?.providerId).toBe('home');
    expect(pick([running, other], 'capacity')?.providerId).toBe('home');
    expect(pick([{ ...home, activeSubscriptionChats: 4 }, other], 'capacity')?.providerId).toBe('other');
    expect(pick([{ ...home, activeSubscriptionChats: 4 }, { ...other, activeSubscriptionChats: 4 }], 'capacity')?.providerId).toBe('home');
  });
});
