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
