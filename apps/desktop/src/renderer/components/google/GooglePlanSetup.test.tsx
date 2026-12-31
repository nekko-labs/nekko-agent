import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { googlePlanAction, googlePlanInstallCommand, googlePlanScreen, googlePlanSignInCommand } from './GooglePlanSetup.js';
import { ANTIGRAVITY_APP, CLAUDE_CODE_APP, SubscriptionAppNotice, subscriptionProtections } from '../providers/SubscriptionAppNotice.js';

describe('Google AI plan setup', () => {
  it('moves through checking, ready, installing, signing in and connected', () => {
    expect(googlePlanScreen(null, null, false)).toBe('checking');
    expect(googlePlanScreen({ installed: false, signedIn: false }, null, false)).toBe('ready');
    expect(googlePlanScreen({ installed: false, signedIn: false }, 'install', false)).toBe('installing');
    expect(googlePlanScreen({ installed: true, signedIn: false }, 'signin', false)).toBe('signing-in');
    expect(googlePlanScreen({ installed: true, signedIn: true }, null, true)).toBe('connected');
  });

  it('offers only what is left to do', () => {
    expect(googlePlanAction({ installed: false, signedIn: false })).toBe('Install and sign in');
    expect(googlePlanAction({ installed: true, signedIn: false })).toBe('Sign in with Google');
    expect(googlePlanAction({ installed: true, signedIn: null, message: 'x' })).toBe('Sign in with Google');
    expect(googlePlanAction({ installed: true, signedIn: true })).toBe('Connect');
  });

  it("runs Google's own installer, and finds agy right after it on PATH", () => {
    expect(googlePlanInstallCommand('MacIntel')).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
    expect(googlePlanInstallCommand('Win32')).toBe('irm https://antigravity.google/cli/install.ps1 | iex');
    expect(googlePlanSignInCommand('Linux x86_64')).toBe('PATH="$HOME/.local/bin:$PATH" agy');
    expect(googlePlanSignInCommand('Win32')).toContain('LOCALAPPDATA\\agy\\bin');
  });
});

describe('subscription app notice', () => {
  it('names the vendor, says the risk comes with the subscription, and keeps the protections behind a tap', () => {
    const html = renderToStaticMarkup(<SubscriptionAppNotice app={ANTIGRAVITY_APP} />);
    expect(html).toContain('goes to Google');
    expect(html).toContain('not with Nekko');
    expect(html).toContain('What Nekko does to protect you');
    expect(html).toContain('What Nekko can’t do for you');
    expect(html.match(/data-subscription-list=/g)).toHaveLength(2);
    expect(html).toMatch(/<b [^>]*>Can’t control what Google keeps or trains on \(a risk of using this provider\)\.<\/b>/);
    expect(html).not.toContain('data-subscription-protections');
  });

  it('lists usage sharing off for Google only', () => {
    expect(subscriptionProtections(ANTIGRAVITY_APP).join(' ')).toContain('usage sharing turned off');
    expect(subscriptionProtections(CLAUDE_CODE_APP).join(' ')).not.toContain('usage sharing');
    expect(subscriptionProtections(CLAUDE_CODE_APP)[0]).toContain('Anthropic sign-in');
  });
});
