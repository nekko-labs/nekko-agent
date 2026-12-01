import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { cloudProviderAllowed, offlineProviderAllowed } from '@nekko-agent/shared';
import { providerSetupDefaults, setupPreset, vertexEndpoint } from './providerPresets.js';
import { providerMarkKind } from './ProviderMark.js';
import { OpenClawGatewayNotice, chatEndpointOff } from './OpenClawGatewayNotice.js';
import { ProviderChoices } from './ProviderChoices.js';
import { AddProvider } from './AddProvider.js';

describe('cloud provider setup presets', () => {
  it.each([
    ['gemini', 'Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
    ['ollama-cloud', 'Ollama Cloud', 'https://ollama.com/v1'],
  ] as const)('routes %s through the hosted compatible API', (choice, label, baseUrl) => {
    const defaults = providerSetupDefaults(choice);
    expect(defaults).toMatchObject({ kind: 'openai-compat', label, baseUrl, needsKey: true });
    expect(cloudProviderAllowed(defaults)).toBe(true);
    expect(offlineProviderAllowed(defaults)).toBe(false);
    const html = renderToStaticMarkup(<AddProvider fixedKind={choice} onDone={() => {}} />);
    expect(html).toContain(label);
    expect(html).toContain('type="password"');
    expect(html).not.toContain('Claude subscription');
    expect(html).not.toContain('localhost');
  });

  it('opens Vertex directly on Google credentials, never Claude sign-in', () => {
    const html = renderToStaticMarkup(<AddProvider fixedKind="vertex" onDone={() => {}} />);
    expect(html).toContain('Google Cloud project ID');
    expect(html).toContain('Google Cloud location');
    expect(html).toContain('gcloud auth application-default login');
    expect(html).not.toContain('PICK ONE');
    expect(html).not.toContain('Check again');
    expect(html).not.toContain('type="password"');
  });

  it('separates cloud choices from local servers', () => {
    const cloud = renderToStaticMarkup(<ProviderChoices scope="cloud" onPick={() => {}} />);
    expect(cloud).toContain('Google Gemini');
    expect(cloud).toContain('Claude on Vertex AI');
    expect(cloud).toContain('Ollama Cloud');
    expect(cloud).not.toContain('Connect Ollama on your computer');
    expect(cloud).not.toContain('LM Studio');
    const local = renderToStaticMarkup(<ProviderChoices scope="local" onPick={() => {}} />);
    expect(local).toContain('Connect Ollama on your computer');
    expect(local).not.toContain('Ollama Cloud');
    expect(providerSetupDefaults('ollama').baseUrl).toBe('http://localhost:11434');
  });

  it('uses the global or regional Vertex host without allowing path injection', () => {
    expect(vertexEndpoint('my-project', 'global')).toBe('https://aiplatform.googleapis.com/v1/projects/my-project/locations/global');
    expect(vertexEndpoint(' my-project ', 'us-east5')).toBe('https://us-east5-aiplatform.googleapis.com/v1/projects/my-project/locations/us-east5');
    expect(vertexEndpoint('a/b', '')).toContain('projects/a%2Fb/locations/global');
  });
});

describe('OpenClaw gateway preset', () => {
  it('points at the gateway on this computer and pins the default agent', () => {
    const defaults = providerSetupDefaults('openclaw');
    expect(defaults).toMatchObject({ kind: 'openai-compat', label: 'OpenClaw gateway', baseUrl: 'http://127.0.0.1:18789/v1', customModelId: 'openclaw/default' });
    expect(setupPreset('openclaw')).toBe(defaults);
    // It runs here, so offline chats may use it, and a cloud-only chat may not.
    expect(offlineProviderAllowed(defaults)).toBe(true);
    expect(cloudProviderAllowed(defaults)).toBe(false);
  });

  it('asks for the gateway token, which may be left empty', () => {
    const html = renderToStaticMarkup(<AddProvider fixedKind="openclaw" onDone={() => {}} />);
    expect(html).toContain('OpenClaw gateway');
    expect(html).toContain('Gateway token');
    expect(html).toContain('(optional)');
    expect(html).toContain('type="password"');
    expect(html).toContain('127.0.0.1:18789/v1');
    expect(html).not.toContain('Claude subscription');
  });

  it('is one of the choices, with its own mark', () => {
    const cloud = renderToStaticMarkup(<ProviderChoices scope="cloud" onPick={() => {}} withAgents />);
    expect(cloud).toContain('OpenClaw gateway');
    // First-run setup leaves the agent apps out.
    expect(renderToStaticMarkup(<ProviderChoices onPick={() => {}} />)).not.toContain('OpenClaw');
    expect(cloud).toContain('./providers/openclaw.svg');
    expect(providerMarkKind({ kind: 'openai-compat', baseUrl: 'http://127.0.0.1:18789/v1', customModelId: 'openclaw/default' })).toBe('openclaw');
    expect(providerMarkKind({ kind: 'openai-compat', baseUrl: 'http://127.0.0.1:8080/v1' })).toBe('openai-compat');
  });

  const status = (over: Record<string, unknown> = {}) => ({
    app: 'openclaw', label: 'OpenClaw', file: '/h/.openclaw/openclaw.json', exists: true, actions: [], applied: {},
    modelServer: { running: true, models: 1 },
    facts: { providerPresent: false, providerBaseUrl: null, defaultModel: null, gatewayPort: 18789, chatCompletionsEnabled: false, gatewayAuthMode: null },
    ...over,
  }) as never;

  it('says the chat endpoint is off, and offers to turn it on only when it can read the config', () => {
    expect(chatEndpointOff(status(), false)).toBe(true);
    expect(chatEndpointOff(status({ facts: { chatCompletionsEnabled: true } }), false)).toBe(false);
    // No config found: nothing is known, until the gateway itself answers 404.
    expect(chatEndpointOff(status({ exists: false }), false)).toBe(false);
    expect(chatEndpointOff(status({ exists: false }), true)).toBe(true);
    expect(chatEndpointOff(null, false)).toBe(false);

    const off = renderToStaticMarkup(<OpenClawGatewayNotice status={status()} off onEnable={() => {}} onUndo={() => {}} />);
    expect(off).toContain('chat endpoint is off');
    expect(off).toContain('Turn it on in OpenClaw');
    const unknown = renderToStaticMarkup(<OpenClawGatewayNotice status={status({ exists: false })} off onEnable={() => {}} onUndo={() => {}} />);
    expect(unknown).toContain('gateway.http.endpoints.chatCompletions.enabled');
    expect(unknown).not.toContain('Turn it on in OpenClaw');
    const fine = renderToStaticMarkup(<OpenClawGatewayNotice status={status()} off={false} onEnable={() => {}} onUndo={() => {}} />);
    expect(fine).toBe('');
  });

  it('offers Undo after Nekko turned the endpoint on', () => {
    const on = status({ applied: { 'enable-gateway': { at: 'now', backup: null, file: 'x' } }, facts: { chatCompletionsEnabled: true } });
    const html = renderToStaticMarkup(<OpenClawGatewayNotice status={on} off={false} onEnable={() => {}} onUndo={() => {}} />);
    expect(html).toContain('Restart the gateway');
    expect(html).toContain('Undo');
  });

  it('reports a config it could not read, instead of guessing', () => {
    const html = renderToStaticMarkup(<OpenClawGatewayNotice status={status({ error: "OpenClaw's config file x does not parse (line 3)." })} off={false} onEnable={() => {}} onUndo={() => {}} />);
    expect(html).toContain('does not parse');
  });
});
