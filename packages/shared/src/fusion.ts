import type { ModelInfo } from './models.js';
import rules from './model-tiers.json' with { type: 'json' };

/** Workload-relative capability, not parameter count or a benchmark guarantee. */
export type ModelCapability = 'small' | 'medium' | 'large' | 'frontier';
export const MODEL_CAPABILITIES: ModelCapability[] = ['small', 'medium', 'large', 'frontier'];
export const CAPABILITY_RANK: Record<ModelCapability, number> = { small: 2, medium: 3, large: 4, frontier: 5 };
export type ModelTierOverrides = Record<string, ModelCapability>;
export type FusionStrategy = 'balanced' | 'economical' | 'quality' | 'local-first' | 'capacity';
/** Where Fusion looks first: cloud models or the ones on this computer. */
export type FusionSide = 'cloud' | 'local';
/** The two jobs a model can do in a Fusion chat: drive it, or run its subagents. */
export type FusionRole = 'lead' | 'subagents';
export interface FusionSettings {
  strategy?: FusionStrategy;
  /** Keys are providerId::modelId, matching favorites. Never shared between accounts. */
  modelTiers?: ModelTierOverrides;
  /** Where the lead (the model driving a Fusion chat) comes from first. Unset is cloud. */
  lead?: FusionSide;
  /**
   * Models left out of a role, as providerId::modelId. A model not listed takes
   * part, so a model added later is in without a visit to the list.
   */
  excluded?: Partial<Record<FusionRole, string[]>>;
}
export const FUSION_STRATEGIES: { id: FusionStrategy; label: string; description: string }[] = [
  { id: 'balanced', label: 'Balanced', description: 'Match capability to the task, then prefer value.' },
  { id: 'economical', label: 'Economical', description: 'Lowest known per-turn cost among suitable tiers.' },
  { id: 'quality', label: 'Quality first', description: 'Strongest available tier.' },
  { id: 'local-first', label: 'Local first', description: 'Prefer a suitable local model; cloud when needed.' },
  { id: 'capacity', label: 'Capacity fallback', description: 'Stay on this provider unless capacity is exhausted.' },
];
export function fusionStrategy(settings?: FusionSettings): FusionStrategy {
  return FUSION_STRATEGIES.find((s) => s.id === settings?.strategy)?.id ?? 'balanced';
}
/**
 * The Approach choices the model picker offers (#4527). Local first is not one:
 * the Lead preference says it. A saved Local first reads as Balanced with Lead on Local.
 */
export const FUSION_APPROACHES: { id: FusionStrategy; label: string; description: string }[] = [
  { id: 'balanced', label: 'Balanced', description: 'Fit the model to the task, then value' },
  { id: 'economical', label: 'Economical', description: 'Lowest cost that can do it' },
  { id: 'quality', label: 'Quality first', description: 'Strongest model available' },
  { id: 'capacity', label: 'Capacity fallback', description: 'Stay put until limits run out' },
];
export function fusionApproach(settings?: FusionSettings): FusionStrategy {
  const s = fusionStrategy(settings);
  return s === 'local-first' ? 'balanced' : s;
}
export function fusionLead(settings?: FusionSettings): FusionSide {
  if (settings?.lead === 'local' || settings?.lead === 'cloud') return settings.lead;
  return fusionStrategy(settings) === 'local-first' ? 'local' : 'cloud';
}
/** Whether a model takes part in a Fusion role. */
export function fusionIncludes(settings: FusionSettings | undefined, role: FusionRole, key: string): boolean {
  return !settings?.excluded?.[role]?.includes(key);
}
/** The settings patch that puts `keys` in (or out of) a role, leaving every other key as it was. */
export function fusionExclusionPatch(settings: FusionSettings | undefined, role: FusionRole, keys: string[], include: boolean): FusionSettings {
  const current = new Set(settings?.excluded?.[role] ?? []);
  for (const key of keys) include ? current.delete(key) : current.add(key);
  return { ...settings, excluded: { ...settings?.excluded, [role]: [...current].sort() } };
}
/** The smallest capability that can drive a chat, and the smallest that can run a subagent. */
export const LEAD_MIN_CAPABILITY: ModelCapability = 'medium';
export const SUBAGENT_MIN_CAPABILITY: ModelCapability = 'small';
/**
 * Whether a model is strong enough for each Fusion role. Capability tier only:
 * an unclassified model does neither until it has a tier.
 */
export function fusionStrength(model: ModelInfo, overrides?: ModelTierOverrides): { tier?: ModelCapability; canLead: boolean; canSubagent: boolean } {
  const { tier } = modelCapability(model, overrides);
  const rank = tier ? CAPABILITY_RANK[tier] : 0;
  return { tier, canLead: rank >= CAPABILITY_RANK[LEAD_MIN_CAPABILITY], canSubagent: rank >= CAPABILITY_RANK[SUBAGENT_MIN_CAPABILITY] };
}
const compiled = rules.map((r) => ({ pattern: new RegExp(r.pattern, 'i'), tier: r.tier as ModelCapability }));
export function modelCapability(model: ModelInfo, overrides?: ModelTierOverrides): { tier?: ModelCapability; source: 'user' | 'suggested' | 'unknown' } {
  const override = overrides?.[`${model.providerId}::${model.id}`];
  if (override && MODEL_CAPABILITIES.includes(override)) return { tier: override, source: 'user' };
  const suggested = compiled.find((r) => r.pattern.test(`${model.id} ${model.name}`));
  return suggested ? { tier: suggested.tier, source: 'suggested' } : { source: 'unknown' };
}
/**
 * How a chat routes (#4527): `off` on one picked model; `provider` on Fusion
 * that stays on its own provider (a chat from before Auto · this provider was
 * folded into Fusion, or an offline or incognito one); `all` on Fusion across
 * every provider. Only `all` grants provider switching.
 */
export function fusionMode(session?: { autoModel?: boolean; autoProviderSwitch?: boolean; offline?: boolean; incognito?: boolean } | null): 'off' | 'provider' | 'all' {
  if (session?.autoModel !== true) return 'off';
  return fusionEnabled(session) ? 'all' : 'provider';
}
/** Auto changes models. Only Fusion grants provider switching. */
export function fusionEnabled(session?: { autoModel?: boolean; autoProviderSwitch?: boolean; offline?: boolean; incognito?: boolean } | null): boolean {
  return session?.autoModel === true && session.autoProviderSwitch === true && !session.offline && !session.incognito;
}
