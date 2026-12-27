import { useEffect } from 'react';
import { AUTO_MODEL_ID, CLAUDE_CODE_PROVIDER_KIND, isLocalModelProvider, modelCapability } from '@nekko-agent/shared';
import type { NekkoApi, ProviderConfig, Session, ToolApproach } from '@nekko-agent/shared';
import { useStore } from '../store.js';

/**
 * What runs a chat's turns, as far as code mode cares: Claude Code or another
 * agent app (their own tools run, so it never applies), a local model,
 * anything else, or not known yet.
 */
export type ChatEngine = 'claude-agent' | 'agent-app' | 'local' | 'other' | 'unknown';

/** Whether an agent app, not Nekko, runs the chat's tools. */
export function isExternalEngine(engine: ChatEngine): boolean {
  return engine === 'claude-agent' || engine === 'agent-app';
}

/**
 * Whether the model that will run this chat is Claude Code. `providerId` is the
 * chat's resolved provider (its own pick, the saved default, or the first
 * connected one), not just `session.providerId`, which is empty for a chat that
 * never picked. An id the provider list cannot place yet is `unknown`.
 */
export function chatEngine(providers: Pick<ProviderConfig, 'id' | 'kind' | 'computerId'>[] | undefined, providersLoaded: boolean, providerId: string | null | undefined): ChatEngine {
  if (!providerId) return 'other';
  const found = providers?.find((p) => p.id === providerId);
  if (found) {
    if (found.kind === CLAUDE_CODE_PROVIDER_KIND) return 'claude-agent';
    if (found.kind === 'acp-agent') return 'agent-app';
    return isLocalModelProvider(found) ? 'local' : 'other';
  }
  return providersLoaded ? 'other' : 'unknown';
}

/** Mirror nekkod's small_local_model using only the selected model ID, not its display name or Fusion tier. */
function isSmallModel(modelId: string): boolean {
  // The shared tier patterns can match the active size of a much larger MoE.
  // nekkod checks hyphenated forms before underscored ones, and uses the total.
  const lower = modelId.toLowerCase();
  for (const pattern of [/([\d.]+)b-a([\d.]+)b/g, /([\d.]+)b_a([\d.]+)b/g]) {
    for (const [, totalText, activeText] of lower.matchAll(pattern)) {
      const total = Number(totalText), active = Number(activeText);
      if (active > 0 && active < total) return total < 14;
    }
  }
  const { tier } = modelCapability({ id: modelId, name: '', providerId: '' });
  if (tier) return tier === 'small';
  // Only Gemma 4's E2B/E4B variants count, not a bare family name.
  return /(?:^|[^a-z0-9])gemma(?:[^a-z0-9]+)?4[^a-z0-9]+e[24]b(?:$|[^a-z0-9])/.test(lower);
}

/** Explicit choices win. An unset approach follows the concrete model; the caller handles locks. */
export function effectiveToolApproach(session: Pick<Session, 'toolApproach'>, engine: ChatEngine, modelId?: string | null): ToolApproach {
  if (session.toolApproach) return session.toolApproach;
  return engine === 'local' && modelId && modelId !== AUTO_MODEL_ID && isSmallModel(modelId) ? 'list' : 'code';
}

/** The chat's engine, read from the store. */
export function useChatEngine(providerId: string | null | undefined): ChatEngine {
  return useStore((s) => chatEngine(s.providers, s.providersLoaded, providerId));
}

/**
 * Put a Claude Agent chat's code mode back to the tool list, on the chat only:
 * the app-wide default for new chats belongs to the user's other models and
 * stays. Resolves with the chat when it changed.
 */
export async function dropCodeModeOnClaudeAgent(
  api: Pick<NekkoApi, 'setSessionOptions'>,
  session: Pick<Session, 'id' | 'toolApproach'> | null | undefined,
): Promise<Session | null> {
  if (!session || session.toolApproach !== 'code') return null;
  return api.setSessionOptions(session.id, { toolApproach: 'list' }, { chatOnly: true });
}

/** Keeps `dropCodeModeOnClaudeAgent` applied while the chat runs on Claude Code or another agent app. */
export function useDropCodeModeOnClaudeAgent(engine: ChatEngine, session: Session | null | undefined, onChange: (s: Session) => void, enabled = true) {
  const code = session?.toolApproach === 'code';
  const id = session?.id;
  useEffect(() => {
    if (!enabled || !isExternalEngine(engine) || !code || !id) return;
    let live = true;
    dropCodeModeOnClaudeAgent(window.nekko, { id, toolApproach: 'code' })
      .then((next) => { if (live && next) onChange(next); })
      .catch((e) => useStore.getState().pushToast('error', String(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, engine, code, id]);
}
