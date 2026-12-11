import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppSettings } from '@nekko-agent/shared';
import { DEFAULT_ORCHESTRATION, subagentModelChoice } from '@nekko-agent/shared';
import { SubagentModelControl, subagentModelLabel, subagentModelPatch, subagentRowBlocked } from './SubagentModelControl.js';

const settings = (orchestration?: AppSettings['orchestration']) => ({
  providers: [
    { id: 'a', kind: 'anthropic', label: 'Anthropic', enabled: true, baseUrl: 'https://api.anthropic.com' },
    { id: 'l', kind: 'llamacpp', label: 'Model Server', enabled: true, baseUrl: 'http://127.0.0.1:8080' },
  ],
  orchestration,
}) as unknown as AppSettings;

describe('subagent model preference', () => {
  it('defaults to a lighter model, and the parallel cap to two', () => {
    expect(subagentModelChoice(undefined)).toBe('auto');
    expect(subagentModelChoice({ ...DEFAULT_ORCHESTRATION, subagentModel: 'bogus' as never })).toBe('auto');
    expect(DEFAULT_ORCHESTRATION.maxParallel).toBe(2);
    expect(subagentModelLabel(undefined, {})).toBe('Lighter model');
  });

  it('a model pick saves a route; an auto pick clears it', () => {
    const route = subagentModelPatch(undefined, { providerId: 'l', modelId: 'qwen' });
    expect(route.delegationRoute).toEqual({ providerId: 'l', modelId: 'qwen' });
    expect(subagentModelLabel(route, { l: [{ id: 'qwen', providerId: 'l', name: 'Qwen 3' }] })).toBe('Qwen 3');
    const local = subagentModelPatch(route, 'auto-local');
    expect(local.delegationRoute).toBeUndefined();
    expect(local.subagentModel).toBe('auto-local');
    expect(subagentModelLabel(local, {})).toBe('Prefer local');
  });

  it('lists the auto choices with a lighter model as the default, and hides on Solo', () => {
    const open = renderToStaticMarkup(<SubagentModelControl settingsOverride={settings()} update={async () => {}} defaultOpen />);
    for (const id of ['auto', 'auto-same-provider', 'auto-local']) expect(open).toContain(`data-subagent-choice="${id}"`);
    // Same model as the chat is no longer offered (#4527), but a saved one still shows.
    expect(open).not.toContain('data-subagent-choice="inherit"');
    expect(renderToStaticMarkup(<SubagentModelControl settingsOverride={settings({ ...DEFAULT_ORCHESTRATION, subagentModel: 'inherit' })} update={async () => {}} defaultOpen />))
      .toContain('data-subagent-choice="inherit"');
    expect(open).toMatch(/data-subagent-choice="auto"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-subagent-choice="auto"/);
    expect(open).toContain('Search subagent models');
    const solo = renderToStaticMarkup(<SubagentModelControl settingsOverride={settings({ ...DEFAULT_ORCHESTRATION, strategy: 'solo' })} update={async () => {}} defaultOpen />);
    expect(solo).toBe('');
  });

  const withClaudeCode = (orchestration?: AppSettings['orchestration']) => {
    const base = settings(orchestration) as unknown as { providers: unknown[] };
    return { ...base, providers: [...base.providers, { id: 'c', kind: 'claude-code', label: 'Claude Code', enabled: true }] } as unknown as AppSettings;
  };
  const render = (s: AppSettings, kind?: string, fusionAllowed?: boolean) =>
    renderToStaticMarkup(<SubagentModelControl settingsOverride={s} update={async () => {}} defaultOpen chatProviderKind={kind} fusionAllowed={fusionAllowed} />);

  it('in a Claude Code chat, only Claude Code model rows stay enabled', () => {
    // Model rows load in an effect that static markup does not run, so the rule is tested directly.
    expect(subagentRowBlocked('claude-code', 'llamacpp')).toBe(true);
    expect(subagentRowBlocked('claude-code', 'anthropic')).toBe(true);
    expect(subagentRowBlocked('claude-code', 'claude-code')).toBe(false);
    expect(subagentRowBlocked('anthropic', 'llamacpp')).toBe(false);
    expect(subagentRowBlocked(undefined, 'llamacpp')).toBe(false);
    const html = render(settings(), 'claude-code', true);
    expect(html).toContain('This chat runs on Claude Code, so sub-agents can only use Claude models.');
    // Every auto choice still takes effect in Claude Code chats, so none is disabled.
    expect(html).not.toMatch(/data-subagent-choice="[^"]*"[^>]*disabled|disabled[^>]*data-subagent-choice/);
  });

  it('warns when the saved route is on a provider Claude Code cannot use', () => {
    const route = { ...DEFAULT_ORCHESTRATION, delegationRoute: { providerId: 'l', modelId: 'gemma' } };
    const html = render(settings(route), 'claude-code', true);
    expect(html).toContain('role="status"');
    expect(html).toContain("gemma isn&#x27;t used in this chat: Claude Code runs its sub-agents on its own default model.");
    const onClaude = render(withClaudeCode({ ...DEFAULT_ORCHESTRATION, delegationRoute: { providerId: 'c', modelId: 'haiku' } }), 'claude-code', true);
    expect(onClaude).not.toContain('isn&#x27;t used in this chat');
  });

  it('leaves chats on other providers unchanged, and notes Claude Code on the settings page', () => {
    const route = { ...DEFAULT_ORCHESTRATION, delegationRoute: { providerId: 'l', modelId: 'gemma' } };
    const other = render(withClaudeCode(route), 'anthropic', true);
    expect(other).not.toContain('Claude Code');
    expect(other).not.toContain('role="status"');
    const page = render(withClaudeCode(), undefined);
    expect(page).toContain('Claude Code chats only use Claude models for sub-agents.');
    expect(render(settings(), undefined)).not.toContain('Claude Code');
    expect(render(withClaudeCode(), 'anthropic', true)).not.toContain('Claude Code chats only');
  });
});
