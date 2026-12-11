// @vitest-environment jsdom
/**
 * The OAuth round trip in session.js: which parameters are carried through the provider
 * redirect, and what happens to the fragment (tokens) when the buyer comes back.
 */
import {describe, test, expect, vi, beforeEach, afterEach} from 'vitest';
import {oauthRedirectUrl, signIn} from './session.js';

const fakeSession = {token: 'nek_test_123', account: {plan: 'free', email: 'me@example.com'}};
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  history.replaceState(null, '', '/account');
});
afterEach(() => vi.unstubAllGlobals());

describe('oauthRedirectUrl: the allow-list', () => {
  const to = (search) => oauthRedirectUrl(search, 'https://nekkoagent.com').toString();

  test('carries start=trial and interval=year', () => {
    expect(to('?start=trial&interval=year')).toBe('https://nekkoagent.com/account?start=trial&interval=year');
  });
  test('carries start=trial alone', () => {
    expect(to('?start=trial')).toBe('https://nekkoagent.com/account?start=trial');
  });
  test('drops an interval that is not year, and an interval without start=trial', () => {
    expect(to('?start=trial&interval=weekly')).toBe('https://nekkoagent.com/account?start=trial');
    expect(to('?interval=year')).toBe('https://nekkoagent.com/account');
  });
  test('carries nothing else, whatever the URL holds', () => {
    const out = to('?start=trial&code=abc&access_token=t&redirect=https://evil.example&utm_source=x');
    expect(out).toBe('https://nekkoagent.com/account?start=trial');
  });
  test('a plain /account link carries nothing', () => {
    expect(to('')).toBe('https://nekkoagent.com/account');
  });
});

describe('OAuth return with a token in the fragment', () => {
  test('exchanges it, removes it from the address bar, keeps ?start=trial, and logs nothing', async () => {
    history.replaceState(null, '', '/account?start=trial&interval=year#access_token=provider_tok&refresh_token=r&token_type=bearer');
    fetchMock.mockResolvedValue({ok: true, status: 201, json: () => Promise.resolve(fakeSession)});
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k).mockImplementation(() => {}));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const root = document.createElement('div');
    document.body.replaceChildren(root);
    const done = vi.fn();
    signIn(root, done, null, null);
    // The fragment is gone before any network answer arrives.
    expect(location.hash).toBe('');
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith(fakeSession.account));

    expect(location.search).toBe('?start=trial&interval=year');
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/v1/auth/session');
    expect(JSON.parse(opts.body).accessToken).toBe('provider_tok');
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain('provider_tok');
    expect(setItem).not.toHaveBeenCalled();
    expect(JSON.stringify(Object.entries(localStorage)) + JSON.stringify(Object.entries(sessionStorage))).not.toContain('provider_tok');
  });

  test('a failed exchange falls back to the email form without keeping the token', async () => {
    history.replaceState(null, '', '/account#access_token=bad');
    fetchMock.mockImplementation((u) => String(u).includes('/v1/auth/session')
      ? Promise.resolve({ok: false, status: 401, json: () => Promise.resolve({error: 'bad'})})
      : Promise.resolve({ok: true, status: 200, json: () => Promise.resolve({providers: []})}));
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    const done = vi.fn();
    signIn(root, done, null, null);
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toContain('Sign in'));
    expect(done).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
  });
});

describe('sign in with a passkey', () => {
  const config = passkeys => ({supabaseUrl: 'https://p.supabase.co', supabaseAnonKey: 'anon', providers: [], passkeys});
  const open = async (cfg, conditional = false, page) => {
    fetchMock.mockImplementation(async u => String(u).includes('/v1/auth/config')
      ? {ok: true, status: 200, json: async () => cfg}
      : {ok: true, status: 201, json: async () => ({challengeId: 'c', options: {challenge: 'AQ'}, ...fakeSession})});
    vi.stubGlobal('PublicKeyCredential', Object.assign(function () {}, {isConditionalMediationAvailable: async () => conditional}));
    const get = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('navigator', {...navigator, credentials: {get}});
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    signIn(root, vi.fn(), null, null, page);
    return {root, get};
  };

  test('shows the button where the browser supports passkeys, and wires autofill to the email field', async () => {
    const {root, get} = await open(config(true), true);
    await vi.waitFor(() => expect(root.querySelector('.passkey-btn')).not.toBeNull());
    expect(root.querySelector('.passkey-btn').textContent).toBe('Sign in with a passkey');
    expect(root.querySelector('.passkey-btn svg.gf-icon')).not.toBeNull();
    expect(root.querySelector('input[type=email]').autocomplete).toBe('username webauthn');
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    expect(get.mock.calls[0][0].mediation).toBe('conditional');
  });

  test('keeps restricted sharing email-only even when account sign-in offers providers and passkeys', async () => {
    const {root, get} = await open({...config(true), providers: [{name: 'Google'}]}, true, {emailOnly: true});
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(root.querySelector('input[type=email]').autocomplete).not.toContain('webauthn');
    expect(root.querySelector('.provider-btn')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  test('draws nothing where the server has passkeys off, and no message', async () => {
    const {root} = await open(config(false));
    await new Promise(r => setTimeout(r, 20));
    expect(root.querySelector('.passkey-btn')).toBeNull();
    expect(root.textContent).not.toMatch(/passkey/i);
  });

  test('draws nothing in a browser without passkey support', async () => {
    fetchMock.mockImplementation(async () => ({ok: true, status: 200, json: async () => config(true)}));
    vi.stubGlobal('PublicKeyCredential', undefined);
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    signIn(root, vi.fn(), null, null);
    await new Promise(r => setTimeout(r, 20));
    expect(root.querySelector('.passkey-btn')).toBeNull();
  });
});
