import type { ProviderConfig } from '@nekko-agent/shared';
import type { ProviderSetupKind } from './providerPresets.js';

/** One identity across setup shortcuts, choices, and connected cards. */
const MARKS: Partial<Record<ProviderSetupKind, { icon: string; color: string }>> = {
  chatgpt: { icon: 'openai', color: '#167d65' },
  openai: { icon: 'openai', color: '#354759' },
  anthropic: { icon: 'anthropic', color: '#bc694d' },
  'claude-code': { icon: 'anthropic', color: '#bc694d' },
  gemini: { icon: 'google', color: '#315db0' },
  vertex: { icon: 'google', color: '#315db0' },
  openrouter: { icon: 'openrouter', color: '#5555a6' },
  'ollama-cloud': { icon: 'ollama', color: '#42424c' },
  ollama: { icon: 'ollama', color: '#42424c' },
  lmstudio: { icon: 'lmstudio', color: '#6850b8' },
  vllm: { icon: 'vllm', color: '#246676' },
  openclaw: { icon: 'openclaw', color: '#b8433c' },
};

export function providerMarkKind(provider: Pick<ProviderConfig, 'kind' | 'baseUrl' | 'acpAgent'> & { customModelId?: string }): ProviderSetupKind {
  // Antigravity CLI runs a Google AI plan: it wears Google's mark, like a Gemini key.
  if (provider.kind === 'acp-agent' && provider.acpAgent?.appId === 'antigravity') return 'gemini';
  if (provider.kind === 'openai-compat') {
    // The OpenClaw gateway preset pins the agent `openclaw/default`.
    if (provider.customModelId?.startsWith('openclaw')) return 'openclaw';
    try {
      const host = new URL(provider.baseUrl ?? '').hostname;
      if (host === 'generativelanguage.googleapis.com') return 'gemini';
      if (host === 'ollama.com') return 'ollama-cloud';
    } catch { /* A custom endpoint keeps its generic icon. */ }
  }
  return provider.kind;
}

export function providerColor(kind: ProviderSetupKind): string {
  return MARKS[kind]?.color ?? '#485064';
}

export function ProviderMark({ kind, tile = false, inline = false, label }: { kind: ProviderSetupKind; tile?: boolean; inline?: boolean; label?: string }) {
  const mark = MARKS[kind];
  // An agent app has no logo of ours to show (Nekko bundles none of theirs): its initial on a quiet tile names it.
  if (kind === 'acp-agent') {
    const initial = (label ?? '').trim().slice(0, 1).toUpperCase() || '·';
    if (inline) return <span className="provider-mark-inline" data-provider-mark="agent-app" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, fontWeight: 600 }}>{initial}</span>;
    return <span className={`provider-mark${tile ? ' provider-mark-tile' : ''}`} style={tile ? { background: providerColor(kind) } : undefined} data-provider-mark="agent-app" aria-hidden="true"><span>{initial}</span></span>;
  }
  // Inline, the logo takes the text's colour; a custom endpoint has no logo and shows nothing.
  if (inline) return mark ? <span className="provider-mark-inline" style={{ ['--mark' as string]: `url(./providers/${mark.icon}.svg)` }} data-provider-mark={mark.icon} aria-hidden="true" /> : null;
  return <span className={`provider-mark${tile ? ' provider-mark-tile' : ''}`} style={tile ? { background: providerColor(kind) } : undefined} aria-hidden="true">
    {mark ? <img src={`./providers/${mark.icon}.svg`} alt="" width="22" height="22" /> : <span>↗</span>}
  </span>;
}
