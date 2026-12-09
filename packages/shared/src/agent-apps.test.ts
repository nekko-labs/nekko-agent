import { describe, expect, it } from 'vitest';
import {
  AGENT_APPS,
  acpAgentApps,
  agentAppInstallCommand,
  getAgentApp,
  modelServerCanBack,
  servingAgentApps,
} from './agent-apps.js';

describe('agent apps catalog', () => {
  it('has unique ids and binaries', () => {
    const ids = AGENT_APPS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    const bins = AGENT_APPS.map((a) => a.bin).filter(Boolean);
    expect(new Set(bins).size).toBe(bins.length);
  });

  it('gives every installable app an install command, or its homepage when the vendor documents none', () => {
    for (const app of AGENT_APPS) {
      if (!app.bin) continue;
      expect(app.homepage, app.id).toMatch(/^https:\/\//);
      for (const platform of app.platforms ?? ['win32', 'darwin', 'linux']) {
        const command = agentAppInstallCommand(app, platform);
        if (app.id === 'droid' && platform === 'win32') expect(command).toBeUndefined();
        else expect(command, `${app.id} on ${platform}`).toBeTruthy();
      }
    }
  });

  it('prefers the vendor script, then npm', () => {
    const claw = getAgentApp('openclaw')!;
    expect(agentAppInstallCommand(claw, 'darwin')).toBe('curl -fsSL https://openclaw.ai/install.sh | bash');
    expect(agentAppInstallCommand(claw, 'win32')).toBe('npm i -g openclaw@latest');
    expect(agentAppInstallCommand(getAgentApp('claude-code')!, 'win32')).toBe('irm https://claude.ai/install.ps1 | iex');
  });

  it('runs Claude Code on its own harness and the others over ACP', () => {
    expect(getAgentApp('claude-code')!.chat.kind).toBe('claude-code');
    const acp = acpAgentApps().map((a) => a.id);
    expect(acp).toEqual([
      'codex', 'openclaw', 'opencode', 'hermes', 'droid', 'pi', 'oh-my-pi', 'cline', 'copilot', 'dsh', 'qwen-code', 'antigravity',
    ]);
    for (const app of acpAgentApps()) {
      if (app.chat.kind !== 'acp') throw new Error('unreachable');
      expect(app.chat.command.length).toBeGreaterThan(0);
      // An adapter is run through npx, never the app's own binary.
      if (app.chat.adapter) expect(app.chat.command[0]).toBe('npx');
      else expect(app.chat.command[0]).toBe(app.bin);
    }
  });

  it('knows which apps the Model Server can back', () => {
    const served = AGENT_APPS.filter((a) => modelServerCanBack(a)).map((a) => a.id);
    expect(served).toEqual(expect.arrayContaining(['openclaw', 'codex', 'claude-code']));
    // Chat completions alone, as before Responses and Messages were served.
    const chatOnly = AGENT_APPS.filter((a) => modelServerCanBack(a, ['openai-chat'])).map((a) => a.id);
    expect(chatOnly).toContain('openclaw');
    expect(chatOnly).not.toContain('codex');
    expect(chatOnly).not.toContain('claude-code');
    expect(modelServerCanBack(getAgentApp('terminal')!)).toBe(false);
  });

  it('templates only the variables the vendors document for an env-based app', () => {
    const claude = getAgentApp('claude-code')!.models;
    const copilot = getAgentApp('copilot')!.models;
    if (claude.kind !== 'env' || copilot.kind !== 'env') throw new Error('unreachable');
    // Claude Code wants the address without /v1; Copilot wants it with.
    expect(claude.vars).toEqual({ ANTHROPIC_BASE_URL: '{baseUrlRoot}', ANTHROPIC_AUTH_TOKEN: '{apiKey}', ANTHROPIC_MODEL: '{model}' });
    expect(copilot.vars).toEqual({ COPILOT_PROVIDER_BASE_URL: '{baseUrl}', COPILOT_PROVIDER_API_KEY: '{apiKey}' });
  });

  it('lists the apps that can serve Nekko as a provider', () => {
    expect(servingAgentApps().map((a) => a.id)).toEqual(['openclaw', 'hermes']);
    expect(getAgentApp('openclaw')!.serves!.baseUrl).toBe('http://127.0.0.1:18789/v1');
  });
});
