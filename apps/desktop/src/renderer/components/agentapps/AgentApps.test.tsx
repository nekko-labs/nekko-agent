import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAgentApp, type AppConfigStatus, type ModelApi } from '@nekko-agent/shared';
import { AgentAppRow } from './AgentApps.js';
import { agentAppRowPlan } from './agentAppRows.js';

type Found = { installed: boolean; version?: string | null };
const row = (
  id: string,
  detection: Found | undefined,
  extra: Partial<Parameters<typeof AgentAppRow>[0]> = {},
  options: { served?: readonly ModelApi[]; hasWriter?: boolean; platform?: string } = {},
) => {
  const app = getAgentApp(id)!;
  const plan = agentAppRowPlan(app, detection && { id, ...detection }, {
    platform: options.platform ?? 'linux',
    served: options.served,
    hasWriter: options.hasWriter,
  });
  return renderToStaticMarkup(<AgentAppRow app={app} plan={plan} {...extra} />);
};
// React escapes the apostrophe in the markup.
const NEKKO_MODELS = 'Use Nekko&#x27;s models';

describe('Agent apps page rows', () => {
  it('shows an installed app with its version and what applies', () => {
    const html = row('opencode', { installed: true, version: '0.9.1' }, {}, { hasWriter: true });
    expect(html).toContain('data-state="installed"');
    expect(html).toContain('0.9.1');
    expect(html).toContain('Open in terminal');
    expect(html).toContain(NEKKO_MODELS);
    expect(html).not.toContain('>Install<');
    expect(html).toContain('data-agent-mark="opencode"');
  });

  it('shows a missing app as not installed, with Install and no open action', () => {
    const html = row('codex', { installed: false });
    expect(html).toContain('Not installed');
    expect(html).toContain('>Install<');
    expect(html).not.toContain('Open in terminal');
    // The command stays behind the Install tap until asked for.
    expect(html).not.toContain('data-install-command');
  });

  it('shows the whole install command with Copy and Install in terminal once opened', () => {
    const html = row('hermes', { installed: false }, { installOpen: true }, { platform: 'darwin' });
    expect(html).toContain('curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash');
    expect(html).toContain('>Copy<');
    expect(html).toContain('Install in terminal');
    expect(html).toContain('Nothing starts until you click');
  });

  it('links the homepage instead when there is no install command', () => {
    const html = row('droid', { installed: false }, {}, { platform: 'win32' });
    expect(html).toContain('href="https://factory.ai"');
    expect(html).not.toContain('>Install<');
  });

  it('offers the Local model switch only on an installed app that can run a chat', () => {
    const on = row('opencode', { installed: true, version: '0.9.1' }, { localModel: true });
    expect(on).toContain('data-agent-local-model');
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain('skip Nekko&#x27;s internet checks');
    expect(row('opencode', { installed: true, version: '0.9.1' }, { localModel: false })).toContain('aria-checked="false"');
    // Not an app that runs chats here, or not installed: nothing to switch.
    expect(row('opencode', { installed: true, version: '0.9.1' })).not.toContain('data-agent-local-model');
    expect(row('opencode', { installed: false }, { localModel: false })).not.toContain('data-agent-local-model');
  });

  it('sets a subscription app up as its plan, installed or not, with no Install and no Local model switch', () => {
    const missing = row('antigravity', { installed: false }, { inPicker: false });
    expect(missing).toContain('>Set up Google AI plan<');
    expect(missing).not.toContain('>Install<');
    const installed = row('antigravity', { installed: true, version: '1.6.0' }, { inPicker: false });
    expect(installed).toContain('>Set up Google AI plan<');
    expect(installed).not.toContain('data-agent-local-model');
    const added = row('antigravity', { installed: true, version: '1.6.0' }, { inPicker: true });
    expect(added).not.toContain('>Set up Google AI plan<');
    expect(added).toContain('Google AI plan connected');
    expect(row('opencode', { installed: true })).not.toContain('Set up');
  });

  it('tags a preview app', () => {
    expect(row('droid', { installed: true, version: '0.1.0' })).toContain('data-agent-preview');
    expect(row('opencode', { installed: true })).not.toContain('data-agent-preview');
  });

  it('offers a check before detection, reports pending and failure honestly, and keeps the generic mark', () => {
    const onCheck = () => {};
    const html = row('oh-my-pi', undefined, { onCheck });
    expect(html).toContain('Check installation');
    expect(html).not.toContain('Checking');
    expect(row('oh-my-pi', undefined, { onCheck, checking: true })).toContain('Checking');
    expect(row('oh-my-pi', undefined, { onCheck, failed: true })).toContain('Try again');
    expect(row('oh-my-pi', { installed: false }, { onCheck })).toContain('Refresh');
    expect(html).toContain('data-agent-mark="generic"');
    expect(html).not.toContain('Open in terminal');
  });

  it("offers an env-based app a terminal that points at Nekko's models", () => {
    const html = row('copilot', { installed: true, version: '1.0.0' });
    expect(html).toContain('Open on Nekko&#x27;s models');
  });

  it("says Nekko's models are not available yet for an app without a verified writer", () => {
    const html = row('dsh', { installed: true, version: '0.2.0' }, {}, { hasWriter: false });
    expect(html).toContain('not available yet');
    expect(html).not.toContain(NEKKO_MODELS);
  });

  it("links Claude Code's row into its setup", () => {
    const html = row('claude-code', { installed: true, version: '2.1.284' }, {}, { served: ['openai-chat', 'anthropic-messages'] });
    expect(html).toContain('Claude setup');
    expect(html).toContain('Open on Nekko&#x27;s models');
  });

  it('offers Update and Undo once Nekko has written the config', () => {
    const status = { applied: { 'use-nekko': { at: 'now', backup: null, file: 'f' } } } as unknown as AppConfigStatus;
    const html = row('openclaw', { installed: true, version: '2026.11.12' }, { status }, { hasWriter: true });
    expect(html).toContain('Update Nekko in config');
    expect(html).toContain('>Undo<');
    expect(html).toContain('On Nekko&#x27;s models');
  });

  it('shows the plain terminal as a shell that only opens', () => {
    const html = row('terminal', undefined);
    expect(html).toContain('Open terminal');
    expect(html).toContain('A plain shell');
  });
});
