import React from 'react';
import { ProviderMark } from './ProviderMark.js';
import { isLocalProvider } from '@nekko-agent/shared';
import { providerSetupDefaults, type ProviderSetupKind } from './providerPresets.js';
import { tx, msg } from '../../texts.js';

// Claude is one choice: its setup offers the user's subscription (through their
// own Claude Code) or an API account (Anthropic, Bedrock, Vertex, Foundry).
const choices: { kind: ProviderSetupKind; description: string; agent?: boolean }[] = [
  { kind: 'chatgpt', description: msg('Sign in with your ChatGPT plan') },
  { kind: 'anthropic', description: msg('Your subscription or an API account') },
  { kind: 'openrouter', description: msg('Many models · pay for what you use') },
  { kind: 'openai', description: msg('Use an API key · billed separately') },
  { kind: 'gemini', description: msg('Your Google AI plan or an AI Studio API key') },
  { kind: 'vertex', description: msg('Claude on your Google Cloud project') },
  { kind: 'ollama-cloud', description: msg('Hosted models · Ollama Cloud API key') },
  { kind: 'openclaw', description: msg('Your OpenClaw agent · gateway token'), agent: true },
  { kind: 'ollama', description: msg('Connect Ollama on your computer') },
  { kind: 'lmstudio', description: msg('Connect your LM Studio server') },
  { kind: 'vllm', description: msg('Connect an existing vLLM server') },
  { kind: 'openai-compat', description: msg('Other services · custom connection') },
];

/** `withAgents` adds the agent apps that serve models (OpenClaw's gateway). First-run setup leaves them out: they are for someone who already runs one. */
export function ProviderChoices({ value, onPick, scope = 'all', withAgents = false }: { value?: ProviderSetupKind; onPick: (kind: ProviderSetupKind) => void; scope?: 'all' | 'cloud' | 'local'; withAgents?: boolean }) {
  return <div className="provider-choices" role="group" aria-label={tx('Choose a model provider')}>
    {choices.filter(({ agent }) => withAgents || !agent).filter(({ kind }) => scope === 'all' || isLocalProvider(providerSetupDefaults(kind).kind) === (scope === 'local')).map(({ kind, description }) => <button key={kind} type="button" className="provider-choice" aria-pressed={value === kind} onClick={() => onPick(kind)}>
      <ProviderMark kind={kind} tile />
      <span><strong>{kind === 'anthropic' ? 'Claude' : tx(providerSetupDefaults(kind).label)}</strong><small>{tx(description)}</small></span>
    </button>)}
  </div>;
}

export function SetupIllustration() {
  return <svg className="setup-illustration" width="200" height="112" viewBox="0 0 200 112" fill="none" aria-hidden="true">
    <ellipse cx="100" cy="59" rx="88" ry="43" stroke="currentColor" strokeDasharray="4 7" opacity=".25" />
    <path d="M39 62h122M100 18v78" stroke="currentColor" opacity=".2" />
    <rect x="65" y="22" width="70" height="70" rx="23" fill="var(--accent-soft)" stroke="currentColor" />
    <path d="M82 66V43l12 7h12l12-7v23l-9 10H91z" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
    <path d="M91 60h2m14 0h2m-13 8h8" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    <circle cx="27" cy="62" r="9" fill="var(--surface-2)" stroke="currentColor" />
    <path d="m165 43 4 8 9 2-9 3-4 8-3-8-8-3 8-2z" fill="currentColor" />
  </svg>;
}
