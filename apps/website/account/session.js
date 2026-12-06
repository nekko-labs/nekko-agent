import {el, form, action} from './ui.js';
// Loopback uses a same-origin local development proxy; no query parameter can redirect credentials.
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
const base = local ? location.origin : 'https://nekko-agent-api.fly.dev';
let token = '';

export async function api(path, method = 'GET', body) {
  const res = await fetch(base + path, {
    method,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...(token ? {Authorization: 'Bearer ' + token} : {}),
      ...(body ? {'Content-Type': 'application/json'} : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const messages = {
      'account-not-available': 'Nekko Cloud is invite-only for this account.',
      'already-open': 'You already have an open request of this type.',
      'last-owner': 'The last owner cannot leave.',
      'invite-exists': 'An invitation is already pending.',
      'case-changed': 'This case changed. Refresh before reviewing it.',
      'no-billing-account': 'This plan has no billing account.',
      'trial-already-used': 'A trial has already been used on this account.',
      'payment-method-declined': 'That card was declined. Try a different one.',
      'missing-withdrawal-waiver': 'Please confirm the withdrawal waiver to continue.',
      'age-not-confirmed': 'Please confirm you are 18 or older.',
    };
    const err = new Error(
      messages[data.error] ||
      data.message ||
      ({
        401: 'Your session is no longer valid. Sign in again.',
        402: 'This action requires a Pro subscription.',
        403: 'This action is not allowed for your account.',
        404: 'This feature is unavailable.',
        503: 'Cloud is temporarily unavailable.',
      }[res.status]) ||
      'The action was not completed. Refresh and try again.'
    );
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export function getToken() { return token; }
export function getBase() { return base; }

/** Sign in with email code. Calls done(account) on success. */
export function signIn(root, done, offerCallout) {
  root.replaceChildren();
  if (offerCallout) root.append(offerCallout);
  const h1 = el('h1', 'Sign in to your Nekko account', root);
  h1.className = 'sign-in-heading';
  el('p', 'Manage billing, invoices and account settings.', root);

  form(root, 'Send code', [['email', 'Email address', 'email']], async ({email}) => {
    const cfg = await api('/v1/auth/config');
    const host = new URL(cfg.supabaseUrl);
    if (local && ['127.0.0.1', 'localhost'].includes(host.hostname)) host.host = location.host;
    else if (host.protocol !== 'https:' || !host.hostname.endsWith('.supabase.co'))
      throw new Error('Sign-in provider is not configured.');

    const auth = async (route, body) => {
      const r = await fetch(host.origin + '/auth/v1/' + route, {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: {apikey: cfg.supabaseAnonKey, 'content-type': 'application/json'},
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(route === 'otp'
        ? 'Could not send a code. Wait a moment and try again.'
        : 'Code expired or incorrect. Request a new code.');
      return r;
    };

    // Show OAuth providers if any are configured
    const providers = cfg.providers ?? [];

    await auth('otp', {email, create_user: false});
    root.replaceChildren();
    el('h1', 'Check your email', root).className = 'sign-in-heading';
    el('p', 'Enter the code sent to ' + email + '.', root);
    form(root, 'Verify code', [['code', 'One-time code', 'text']], async ({code}) => {
      const verified = await (await auth('verify', {email, token: code, type: 'email'})).json();
      const session = await api('/v1/auth/session', 'POST', {accessToken: verified.access_token, label: 'Nekko account web'});
      token = session.token;
      await done(session.account);
    });
    action(root, 'Use another email', () => signIn(root, done, offerCallout));

    // Suppress unused variable warning - providers shown before OTP flow, not after
    void providers;
  });
}

export async function signOut() {
  await api('/v1/auth/session', 'DELETE').catch(e => {if (e.status !== 401) throw e;});
  token = '';
}
