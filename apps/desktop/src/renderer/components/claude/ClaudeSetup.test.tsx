import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ClaudeCodeStatus, ProviderConfig } from '@nekko-agent/shared';
import { ClaudeHowItWorks, ClaudeSetup, claudeCodeScreen, claudeFlowStep, claudeInstallCommand, claudeSourceLine, claudeIdentityLine, claudeSignInCommand, claudeWizardProgress } from './ClaudeSetup.js';
import { ClaudeAccounts, addableLogins, findClaudeLogins, signInEmail } from './ClaudeAccounts.js';

const noop = () => {};
const setup = (props: Partial<React.ComponentProps<typeof ClaudeSetup>> = {}) =>
  renderToStaticMarkup(<ClaudeSetup connected={null} onChoice={noop} onConnectApi={noop} onConnected={noop} onDone={noop} {...props} />);

describe('Claude setup wizard', () => {
  it('starts with one question, neither answer chosen, and the comparison put away', () => {
    const html = setup();
    expect(html).toContain('How do you pay for Claude?');
    expect(html).toContain('Claude subscription');
    expect(html).toContain('API key or cloud account');
    expect(html).not.toContain('aria-checked="true"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Continue<\/button>/);
    // The comparison and the diagram wait behind the disclosure.
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('claude-wiz-compare');
    expect(html).not.toContain('How Nekko works with Claude');
    // Still looking for Claude Code: said on the subscription answer, never blocking it.
    expect(html).toContain('Checking…');
    // Nekko never asks for a Claude login.
    expect(html).not.toContain('type="password"');
    expect(html).toContain('aria-valuenow="1"');
  });

  it('goes straight to Claude Code when the subscription was already chosen', () => {
    const html = setup({ initialChoice: 'subscription' });
    expect(html).toContain('Looking for Claude Code');
    expect(html).toContain('>Back</button>');
    expect(html).toContain('aria-valuenow="2"');
  });

  it('asks where an API account lives, Anthropic first', () => {
    const html = setup({ initialChoice: 'api' });
    expect(html).toContain('Where do you have access?');
    for (const name of ['Anthropic API key', 'Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry']) expect(html).toContain(name);
    expect(html).toMatch(/aria-checked="true" data-claude-option="anthropic"/);
    expect(setup({ initialChoice: 'api', apiKind: 'bedrock' })).toMatch(/aria-checked="true" data-claude-option="bedrock"/);
  });

  it('ends on a clear connected step', () => {
    const html = setup({ initialChoice: 'subscription', connected: { title: 'Claude is connected', detail: 'me@example.com · Max plan' } });
    expect(html).toContain('role="status"');
    expect(html).toContain('Claude is connected');
    expect(html).toContain('me@example.com · Max plan');
    expect(html).toContain('Start a chat');
    expect(html).toContain('>Done</button>');
    expect(html).toContain('Add another account');
    expect(html).toContain('aria-valuenow="4"');
  });

  it('draws the subscription with the gated features off and Claude Code outside Nekko', () => {
    const sub = renderToStaticMarkup(<ClaudeHowItWorks choice="subscription" />);
    expect((sub.match(/class="claude-feat" data-on="true"/g) ?? []).length).toBe(2);
    expect(sub).toContain('Hands the turn to Claude Code');
    expect(sub).toContain('Your computer');
    expect(sub).toContain('Cloud');
    const api = renderToStaticMarkup(<ClaudeHowItWorks choice="api" />);
    expect((api.match(/class="claude-feat" data-on="true"/g) ?? []).length).toBe(6);
  });
});

describe('Claude subscription steps', () => {
  const missing = { installed: false, message: 'not found' } as const;
  const signedOut = { installed: true, version: '2.1.319', loggedIn: false, authMethod: 'none' } as const;
  const signedIn = { installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'me@example.com', subscriptionType: 'max' } as const;

  it('works out the step from what Claude Code reports', () => {
    expect(claudeFlowStep(null, false)).toBeNull();
    expect(claudeFlowStep(missing, false)).toBe('install');
    expect(claudeFlowStep(signedOut, false)).toBe('signin');
    expect(claudeFlowStep(signedIn, false)).toBe('connect');
    expect(claudeFlowStep(signedIn, true)).toBe('done');
  });

  it('shows one Claude Code screen at a time, the running terminal first', () => {
    expect(claudeCodeScreen(null, undefined)).toBe('checking');
    expect(claudeCodeScreen('install', undefined)).toBe('install');
    expect(claudeCodeScreen('install', 'install')).toBe('installing');
    expect(claudeCodeScreen('signin', undefined)).toBe('signin');
    expect(claudeCodeScreen('signin', 'signin')).toBe('waiting');
    // Signed in while the sign-in terminal is still closing: keep waiting, never flash back.
    expect(claudeCodeScreen('connect', 'signin')).toBe('waiting');
  });

  it('fills the progress line by step, with both paths the same length', () => {
    expect(claudeWizardProgress('choose', false)).toBe(0);
    expect(claudeWizardProgress('code', false)).toBe(claudeWizardProgress('api-source', false));
    expect(claudeWizardProgress('account', false)).toBe(claudeWizardProgress('api-key', false));
    expect(claudeWizardProgress('account', true)).toBe(3);
  });

  describe('adding another account', () => {
    const p = (account?: string): ProviderConfig => ({ id: account ?? 'usual', kind: 'claude-code', label: 'x', baseUrl: '', enabled: true, ...(account ? { claudeCode: { account } } : {}) });
    const work = { ...signedIn, email: 'me@work.example', orgId: 'org-work', orgName: 'Acme', subscriptionType: 'team' } as const;
    const read = (logins: Record<string, ClaudeCodeStatus>) => async (folder: string | null) => logins[folder ?? 'usual'] ?? signedOut;

    it('signs in to a folder nobody uses, and finds logins already on this computer', async () => {
      expect(await findClaudeLogins([p()], read({}))).toEqual({ found: [], free: 'account-2' });
      expect(await findClaudeLogins([p(), p('account-2')], read({}))).toEqual({ found: [], free: 'account-3' });
      // Signed in, but not connected: offered, and never signed over.
      expect(await findClaudeLogins([p()], read({ 'account-2': work }))).toEqual({ found: [{ folder: 'account-2', status: work }], free: 'account-3' });
      // The usual login was removed from Nekko: it comes first.
      expect(await findClaudeLogins([p('account-2')], read({ usual: signedIn }))).toEqual({ found: [{ folder: null, status: signedIn }], free: 'account-3' });
      expect(await findClaudeLogins([p('account-2')], read({}))).toEqual({ found: [], free: null });
    });

    it('checks the last folder and never uses an owned, signed-in, or unchecked fallback', async () => {
      const occupied = [p(), ...Array.from({ length: 12 }, (_, i) => p(`account-${i + 2}`))];
      expect(await findClaudeLogins(occupied, read({}))).toEqual({ found: [], free: 'account-14' });
      expect(await findClaudeLogins(occupied, read({ 'account-14': work }))).toEqual({
        found: [{ folder: 'account-14', status: work }], free: undefined,
      });
      const probe = vi.fn(read({}));
      expect(await findClaudeLogins([...occupied, { ...p('ACCOUNT-14'), enabled: false }], probe))
        .toEqual({ found: [], free: undefined });
      expect(probe).not.toHaveBeenCalled();
      expect(await findClaudeLogins(occupied, async () => { throw new Error('no answer'); })).toEqual({ found: [], free: undefined });
      expect(await findClaudeLogins(occupied, read({ 'account-14': { ...signedOut, message: 'auth status did not answer' } })))
        .toEqual({ found: [], free: undefined });
      expect(await findClaudeLogins(occupied, read({ 'account-14': missing }))).toEqual({ found: [], free: undefined });
    });

    it('never offers a login that is connected, or one login twice', () => {
      const found = [{ folder: 'account-2', status: signedIn }, { folder: 'account-3', status: work }, { folder: 'account-4', status: work }];
      expect(addableLogins(found, [{ email: 'ME@example.com', subscriptionType: 'max' }]).map((f) => f.folder)).toEqual(['account-3']);
    });

    it('aims the sign-in at an email, and never passes on what a shell could run', () => {
      expect(claudeSignInCommand('me+x@work.example')).toBe('claude auth login --claudeai --email me+x@work.example');
      expect(claudeSignInCommand()).toBe('claude auth login --claudeai');
      for (const bad of ['me@work.example; calc', '$(calc)@work.example', '-x@work.example', 'a b@work.example', '`x`@work.example', 'me@work', 'me@work.example\ncalc']) {
        expect(signInEmail(bad)).toBeUndefined();
        expect(claudeSignInCommand(bad)).toBe('claude auth login --claudeai');
      }
    });

    it('shows what is connected, what can be added without signing in, and who to sign in as', () => {
      const html = renderToStaticMarkup(<ClaudeAccounts connected={[p()]} statuses={{ usual: signedIn }} addable={[{ folder: 'account-2', status: work }]} email="" onEmail={noop} onUse={noop} onSignedInAgain={noop} />);
      expect(html).toContain('Connected now');
      expect(html).toContain('me@example.com');
      expect(html).toContain('Already signed in on this computer');
      expect(html).toContain('Acme · Team');
      expect(html).toContain('>Add</button>');
      const same = renderToStaticMarkup(<ClaudeAccounts connected={[p()]} statuses={{ usual: signedIn }} addable={[]} email="me@example.com" onEmail={noop} onUse={noop} onSignedInAgain={noop} />);
      expect(same).toContain('This email is connected.');
      expect(same).not.toContain('Already signed in on this computer');
      // Signed out is fixed in place, not by adding the account again.
      expect(renderToStaticMarkup(<ClaudeAccounts connected={[p()]} statuses={{ usual: signedOut }} addable={[]} email="" onEmail={noop} onUse={noop} onSignedInAgain={noop} />)).toContain('Sign in again');
    });
  });
});

describe('Claude setup helpers', () => {
  it('uses Anthropic\'s installer for the terminal\'s platform', () => {
    expect(claudeInstallCommand('darwin')).toBe('curl -fsSL https://claude.ai/install.sh | bash');
    expect(claudeInstallCommand('linux')).toBe('curl -fsSL https://claude.ai/install.sh | bash');
    expect(claudeInstallCommand('win32')).toBe('irm https://claude.ai/install.ps1 | iex');
  });

  it('says where each Claude account comes from', () => {
    const p = (kind: ProviderConfig['kind'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ id: kind, kind, label: kind, baseUrl: '', enabled: true, ...extra });
    expect(claudeSourceLine(p('claude-code'))).toBe('Subscription · through Claude Code · ~/.claude (your usual login)');
    expect(
      claudeSourceLine(p('claude-code', { claudeCode: { account: 'work' } }), {
        installed: true, version: '2.1.263', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'me@work.com', subscriptionType: 'team',
      }),
    ).toBe('Subscription · Claude Code 2.1.263 · ~/.claude-work · me@work.com · Team plan');
    expect(claudeSourceLine(p('bedrock', { baseUrl: 'https://bedrock-mantle.eu-west-1.api.aws/anthropic' }))).toBe('API · Amazon Bedrock · eu-west-1');
    expect(claudeSourceLine(p('anthropic'))).toBe('API · Anthropic API key');
  });
});

it('distinguishes an organization sharing the same email in the compact identity', () => {
  const status = { installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'same@example.test', subscriptionType: 'team', orgName: 'Work org' } as const;
  expect(claudeIdentityLine(status)).toBe('same@example.test · Work org · Team plan');
  expect(claudeIdentityLine({ ...status, orgName: 'Personal', subscriptionType: 'pro' })).toBe('same@example.test · Personal · Pro plan');
});
