import type { ProviderConfig } from '@nekko-agent/shared';

// Normalized by the host after a credential refusal, not inferred from upstream prose.
export const CHATGPT_SIGN_IN_REQUIRED = 'ChatGPT sign-in expired or was rejected. Sign in again.';

export function isChatGptSignInRequired(provider: Pick<ProviderConfig, 'enabled' | 'kind'> | undefined, error?: string): boolean {
  return !!provider?.enabled && provider.kind === 'chatgpt' && error === CHATGPT_SIGN_IN_REQUIRED;
}
