/**
 * When a chat's prompt cache goes cold (spec/models/prompt-cache-expiry.md).
 *
 * Nekko marks a reusable prefix with Anthropic's `ephemeral` cache control and
 * no TTL, which the provider keeps for five minutes and refreshes on every
 * request that reads it. So a chat's cache lives until five minutes after its
 * last model call. Everything here is worked out from the transcript's saved
 * `turnStats` (when the reply was sent, how long it ran, whether the provider
 * reported a cache read or write), so it survives a reload and needs no
 * request of its own.
 *
 * Only providers whose lifetime we know get a timer. Claude Code, OpenAI's
 * automatic cache, OpenRouter Gemini and local servers keep their own rules.
 */

import type { ChatMessage, ProviderConfig } from '@nekko-agent/shared';
import { estimateCost } from '@nekko-agent/shared';

/** Anthropic's default for an `ephemeral` cache point with no `ttl`. */
export const DEFAULT_CACHE_TTL_MS = 5 * 60_000;

/** The last minute: the chip turns to its warning tone. */
export const CACHE_WARN_MS = 60_000;

/** Below this much conversation, starting over saves too little to suggest it. */
export const FRESH_CHAT_MIN_TOKENS = 20_000;

/** How long a provider keeps the cache Nekko asked for, or undefined when we can't say. */
export function cacheTtlMs(kind: ProviderConfig['kind'] | undefined, modelId: string | undefined): number | undefined {
  switch (kind) {
    case 'anthropic': case 'bedrock': case 'vertex': case 'foundry':
      return DEFAULT_CACHE_TTL_MS;
    case 'openrouter':
      // Only OpenRouter Claude gets an explicit cache directive (openai_compat.rs).
      return /^~?anthropic\/claude-./.test(modelId ?? '') ? DEFAULT_CACHE_TTL_MS : undefined;
    default:
      return undefined;
  }
}

/** A lookup from a saved reply's provider id and model to its cache lifetime. */
export type CacheTtlFor = (providerId: string, modelId: string) => number | undefined;

/** `cacheTtlMs` over the configured providers, honouring the Prompt caching switch. */
export function cacheTtlLookup(providers: readonly Pick<ProviderConfig, 'id' | 'kind'>[], enabled: boolean): CacheTtlFor {
  return (providerId, modelId) => enabled ? cacheTtlMs(providers.find((p) => p.id === providerId)?.kind, modelId) : undefined;
}

/** When the reply ending at `messages[i]` made its last model call: its send time plus its wall time. */
function replyEnd(messages: readonly ChatMessage[], i: number): number {
  const m = messages[i];
  const wall = m.turnStats?.wallMs ?? 0;
  for (let j = i - 1; j >= 0; j--) {
    if (messages[j].role === 'user') return Math.max(m.createdAt, messages[j].createdAt + wall);
  }
  return m.createdAt;
}

function cached(m: ChatMessage): boolean {
  const s = m.turnStats;
  return !!s && ((s.cacheReadTokens ?? 0) + (s.cacheWriteTokens ?? 0)) > 0;
}

export interface ChatCache {
  providerId: string;
  modelId: string;
  /** Epoch ms of the last model call that touched it. */
  touchedAt: number;
  expiresAt: number;
}

/**
 * The cache the chat's last reply left behind, or null when that reply
 * reported no cache use or ran on a provider whose lifetime we don't know.
 */
export function chatCache(messages: readonly ChatMessage[], ttlFor: CacheTtlFor): ChatCache | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.turnStats) continue;
    if (!cached(m)) return null;
    const ttl = ttlFor(m.turnStats.providerId, m.turnStats.modelId);
    if (!ttl) return null;
    const touchedAt = replyEnd(messages, i);
    return { providerId: m.turnStats.providerId, modelId: m.turnStats.modelId, touchedAt, expiresAt: touchedAt + ttl };
  }
  return null;
}

/**
 * The prompts sent after the cache had already gone cold, by message id, with
 * how long the chat sat idle first. The transcript marks each one so a pricier
 * turn has its reason beside it.
 */
export function coldPrompts(messages: readonly ChatMessage[], ttlFor: CacheTtlFor): Map<string, { idleMs: number; expiredAt: number }> {
  const out = new Map<string, { idleMs: number; expiredAt: number }>();
  let last: { touchedAt: number; ttl: number } | null = null;
  messages.forEach((m, i) => {
    if (m.role === 'assistant' && m.turnStats) {
      const ttl = cached(m) ? ttlFor(m.turnStats.providerId, m.turnStats.modelId) : undefined;
      last = ttl ? { touchedAt: replyEnd(messages, i), ttl } : null;
      return;
    }
    if (m.role !== 'user' || m.compaction || !last) return;
    const idleMs = m.createdAt - last.touchedAt;
    if (idleMs > last.ttl) out.set(m.id, { idleMs, expiredAt: last.touchedAt + last.ttl });
    // One mark per idle stretch: a follow-up in the same turn is not another expiry.
    last = null;
  });
  return out;
}

/** "4:05", for the chip. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "12 min", "2 h 5 min", "3 days", for an idle stretch. */
export function formatIdle(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/**
 * What re-sending `tokens` of context costs once the cache is cold (written
 * to the cache again) and what it would have cost warm (read from it), in USD.
 * Undefined for a model with no published price or a subscription (billed by
 * the plan, not the token), so we never show a wrong number.
 */
export function resendCost(modelId: string, tokens: number, auth?: 'apikey' | 'subscription'): { cold: number; warm: number } | undefined {
  if (auth === 'subscription' || tokens <= 0) return undefined;
  const cold = estimateCost(modelId, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: tokens });
  const warm = estimateCost(modelId, { inputTokens: 0, outputTokens: 0, cacheReadTokens: tokens });
  return cold === undefined || warm === undefined ? undefined : { cold, warm };
}

/** "$0.14", or "<$0.01". */
export function formatUsd(usd: number): string {
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}
