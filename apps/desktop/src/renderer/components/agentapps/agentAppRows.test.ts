import { describe, expect, it } from 'vitest';
import { getAgentApp } from '@nekko-agent/shared';
import { agentAppRowPlan } from './agentAppRows.js';

const app = (id: string) => getAgentApp(id)!;
const installed = (id: string, version: string | null = '1.2.3') => ({ id, installed: true, path: `/bin/${id}`, version });
const missing = (id: string) => ({ id, installed: false });
const all = ['openai-chat', 'openai-responses', 'anthropic-messages'] as const;

describe('Agent apps row plan', () => {
  it('shows only that it is checking before the daemon has answered', () => {
    const plan = agentAppRowPlan(app('codex'), undefined, { platform: 'linux', served: all });
    expect(plan).toMatchObject({ state: 'checking', open: false, installCommand: null, models: 'none' });
  });

  it('gives a missing app its install command and nothing else', () => {
    const plan = agentAppRowPlan(app('codex'), missing('codex'), { platform: 'linux', served: all });
    expect(plan).toMatchObject({ state: 'missing', installCommand: 'npm i -g @openai/codex', homepage: null, open: false, models: 'none' });
  });

  it('picks the vendor script for the platform', () => {
    expect(agentAppRowPlan(app('hermes'), missing('hermes'), { platform: 'win32' }).installCommand)
      .toBe('iex (irm https://hermes-agent.nousresearch.com/install.ps1)');
    expect(agentAppRowPlan(app('hermes'), missing('hermes'), { platform: 'darwin' }).installCommand)
      .toBe('curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash');
  });

  it('links the homepage when the vendor documents no install command for the platform', () => {
    const plan = agentAppRowPlan(app('droid'), missing('droid'), { platform: 'win32' });
    expect(plan).toMatchObject({ state: 'missing', installCommand: null, homepage: 'https://factory.ai' });
  });

  it('offers Open in terminal and the version for an installed app', () => {
    const plan = agentAppRowPlan(app('opencode'), installed('opencode', '0.9.1'), { platform: 'linux', hasWriter: true });
    expect(plan).toMatchObject({ state: 'installed', version: '0.9.1', open: true, installCommand: null, claudeSetup: false, models: 'writer' });
  });

  it('says Nekko cannot write an app config it has no verified writer for', () => {
    expect(agentAppRowPlan(app('dsh'), installed('dsh'), { platform: 'linux', hasWriter: false }).models).toBe('not-yet');
  });

  it("offers Nekko's models only when the Model Server can speak the app's API", () => {
    const codex = installed('codex');
    // The Model Server serves chat completions only until it also serves Responses.
    expect(agentAppRowPlan(app('codex'), codex, { platform: 'linux', served: ['openai-chat'], hasWriter: true }).models).toBe('none');
    expect(agentAppRowPlan(app('codex'), codex, { platform: 'linux', served: all, hasWriter: true }).models).toBe('writer');
  });

  it('uses a terminal environment for an env-based app, and nothing for one with no custom endpoint', () => {
    expect(agentAppRowPlan(app('copilot'), installed('copilot'), { platform: 'linux' }).models).toBe('env');
    expect(agentAppRowPlan(app('cline'), installed('cline'), { platform: 'linux' }).models).toBe('none');
  });

  it("points Claude Code's row at its existing setup", () => {
    const plan = agentAppRowPlan(app('claude-code'), installed('claude-code'), { platform: 'linux', served: all });
    expect(plan).toMatchObject({ claudeSetup: true, open: true, models: 'env' });
    expect(agentAppRowPlan(app('claude-code'), missing('claude-code'), { platform: 'win32' }).installCommand).toBe('irm https://claude.ai/install.ps1 | iex');
  });

  it('opens a plain terminal without detecting anything', () => {
    expect(agentAppRowPlan(app('terminal'), undefined, { platform: 'linux' })).toMatchObject({ state: 'installed', open: true, installCommand: null, models: 'none' });
  });
});
