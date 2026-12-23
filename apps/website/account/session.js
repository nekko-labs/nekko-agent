import {el, form, action, feedback, stagger} from './ui.js';
import {passkeysSupported, conditionalSupported, signInWithPasskey, cancelled} from './passkeys.js';
import {icon} from './icons.js';
// Loopback uses a same-origin local development proxy; no query parameter can redirect credentials.
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
const base = local ? location.origin : 'https://nekko-agent-api.fly.dev';
let token = '';

/**
 * Where the provider sends the buyer back to. Only `start=trial` and `interval=year` are carried
 * from the current URL (an allow-list), so the trial step survives Google, GitHub and Apple
 * sign-in. Nothing else in the query goes into the redirect, and the fragment never does.
 */
export function oauthRedirectUrl(search, origin) {
  const from = new URLSearchParams(search);
  const to = new URL(origin + '/account');
  if (from.get('start') === 'trial') {
    to.searchParams.set('start', 'trial');
    if (from.get('interval') === 'year') to.searchParams.set('interval', 'year');
  }
  return to;
}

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
      'payment-method-declined': 'That payment method was declined. Try another way to pay.',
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
    err.access = data.access;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export function getToken() { return token; }
/** Signs this page in with a token another route handed out (a share invite's open, decision 0177). */
export function useToken(t) { token = t; }
export function getBase() { return base; }

/** How many digits the emailed code has (`codeLength`, from Nekko Cloud); 6 when it doesn't say. */
const codeLength = cfg => (Number.isInteger(cfg?.codeLength) && cfg.codeLength >= 6 && cfg.codeLength <= 8 ? cfg.codeLength : 6);

// One native input keeps paste, keyboard selection and SMS/email autofill intact.
function codeBlocks(input, length) {
  input.autocomplete = 'one-time-code';
  input.inputMode = 'numeric';
  input.pattern = '[0-9]{6,8}';
  const wrap = el('span', null, input.parentNode);
  wrap.className = 'email-code';
  wrap.append(input);
  let slots = [];
  // One box per digit, split in the middle.
  const boxes = n => {
    wrap.style.setProperty('--half', String(Math.ceil(n / 2)));
    wrap.replaceChildren(input);
    slots = Array.from({length: n}, (_, i) => {
      if (i === Math.ceil(n / 2)) el('span', '-', wrap).setAttribute('aria-hidden', 'true');
      const digit = el('span', null, wrap);
      digit.setAttribute('aria-hidden', 'true');
      digit.className = 'code-digit';
      return digit;
    });
  };
  boxes(length);
  const paint = () => {
    const start = input.selectionStart;
    const digits = input.value.replace(/[^0-9]/g, '').slice(0, 8);
    if (digits !== input.value) {
      const pos = input.value.slice(0, start).replace(/[^0-9]/g, '').length;
      input.value = digits;
      input.setSelectionRange(pos, pos);
    }
    // A longer code than we were told about still fits: it gets the boxes it needs.
    if (digits.length > slots.length) { boxes(8); input.focus(); }
    slots.forEach((slot, i) => {
      slot.textContent = digits[i] || '';
      slot.classList.toggle('current', i === Math.min(slots.length - 1, input.selectionStart) || (i >= input.selectionStart && i < input.selectionEnd));
    });
  };
  for (const event of ['input', 'select', 'keyup', 'focus']) input.addEventListener(event, paint);
  input.onclick = e => {
    const i = slots.findIndex(s => e.clientX < s.getBoundingClientRect().right);
    const pos = i < 0 ? input.value.length : i;
    input.setSelectionRange(pos, pos);
    paint();
  };
  input.focus();
}

/** Sign in with email code (and OAuth providers if configured). Calls done(account) on success.
 *  When onError is provided it is called with the thrown error; callers can redirect to Coming soon
 *  when the error code is "account-not-available". A page other than /account names itself with
 *  `title` and `detail`; `emailOnly` leaves out the providers, whose round trip ends on /account.
 *  `newAddress` sends a code to an address with no account yet, and `verified(accessToken)` then
 *  takes the verified session instead of the account sign-in (a share invite, decision 0177). */
export function signIn(root, done, offerCallout, onError, page = {}) {
  // OAuth implicit-flow callback: Supabase returns #access_token=... after a provider redirect.
  // Complete the sign-in here instead of showing the email form again.
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const oauthAccessToken = page.emailOnly ? null : hashParams.get('access_token');
  if (oauthAccessToken) {
    // Remove the fragment so it is not re-processed if the user navigates back.
    history.replaceState(null, '', location.pathname + location.search);
    root.replaceChildren();
    el('p', 'Completing sign-in...', root);
    void api('/v1/auth/session', 'POST', {accessToken: oauthAccessToken, label: 'Nekko account web'})
      .then(session => { token = session.token; return done(session.account); })
      .catch(err => {
        if (onError && err && err.code === 'account-not-available') { onError(err); return; }
        // Any other failure falls through to the regular email sign-in form.
        signIn(root, done, offerCallout, onError);
      });
    return;
  }

  root.replaceChildren();
  if (offerCallout) root.append(offerCallout);
  const h1 = el('h1', page.title ?? 'Sign in to your Nekko account', root);
  h1.className = 'sign-in-heading';
  if (Array.isArray(page.detail)) {
    const list = el('ul', null, root);
    list.className = 'guest-points';
    for (const point of page.detail) el('li', point, list);
  } else {
    el('p', page.detail ?? 'Manage billing, invoices and account settings.', root);
  }

  // Load auth config to know which providers are available
  let cfg = null;
  const loadConfig = api('/v1/auth/config').then(c => { cfg = c; }).catch(() => {});

  // Passkeys: the button, and autofill in the email field (conditional UI). Both end where a completed code does.
  let passkeyWait = null;
  const finishPasskey = async session => {
    passkeyWait?.abort();
    token = session.token;
    await done(session.account);
  };
  const fields = [['email', 'Email address', 'email']];
  if (page.guest) fields.unshift(['name', 'Name', 'text']);
  const signInForm = form(root, 'Send code', fields, async ({email, name}) => {
    const offerUpdates = page.guest && signInForm.elements.namedItem('updates').checked;
    passkeyWait?.abort();
    if (!cfg) cfg = await api('/v1/auth/config');
    const host = new URL(cfg.supabaseUrl);
    if (local && ['127.0.0.1', 'localhost'].includes(host.hostname)) host.host = location.host;
    else if (host.protocol !== 'https:' || (host.origin !== 'https://auth.nekkoagent.com' && !host.hostname.endsWith('.supabase.co')))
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

    await auth('otp', {email, create_user: page.newAddress === true});
    root.replaceChildren();
    el('h1', 'Check your email', root).className = 'sign-in-heading';
    el('p', 'Enter the code sent to ' + email + '.', root);
    let subscribe;
    const verify = form(root, offerUpdates ? 'Open only' : 'Verify code', [['code', 'One-time code', 'text']], async ({code}, submitter) => {
      // Keyboard/default submission must not turn the preselection into consent.
      const updates = Boolean(subscribe && submitter === subscribe);
      const profile = page.guest ? {name, updates, ...(updates ? {consent: 'guest-updates-v1'} : {})} : undefined;
      const verified = await (await auth('verify', {email, token: code, type: 'email'})).json();
      if (page.verified) return page.verified(verified.access_token, profile);
      let session;
      try {
        session = await api('/v1/auth/session', 'POST', {accessToken: verified.access_token, label: 'Nekko account web'});
      } catch (err) {
        // Let the caller redirect to Coming soon instead of showing an inline error.
        if (onError && err && err.code === 'account-not-available') { onError(err, email); return; }
        throw err;
      }
      token = session.token;
      await done(session.account);
    });
    if (offerUpdates) {
      const prompt = el('p', 'Want Nekko Agent product updates by email?', verify);
      verify.querySelector('button').before(prompt);
      subscribe = el('button', 'Open and keep me posted', verify);
      subscribe.type = 'submit';
    }
    codeBlocks(verify.elements.namedItem('code'), codeLength(cfg));
    action(root, 'Use another email', () => signIn(root, done, offerCallout, onError, page));
    staggerStep(root);
  });
  if (page.guest) {
    const name = signInForm.elements.namedItem('name');
    name.required = true;
    name.pattern = '.*\\S.*';
    name.maxLength = 60;
    name.autocomplete = 'name';
    const label = el('label', null, signInForm);
    label.className = 'updates-choice';
    const updates = el('input', null, label);
    updates.type = 'checkbox'; updates.name = 'updates'; updates.checked = true;
    // The drawn box; the real checkbox sits on top of it, invisible, so focus and clicks stay native.
    const box = el('span', null, label);
    box.className = 'check-mark';
    box.setAttribute('aria-hidden', 'true');
    box.innerHTML = '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>';
    label.append('Email me Nekko Agent product updates (optional).');
    signInForm.insertBefore(label, signInForm.querySelector('button'));
  }
  if (!page.emailOnly) signInForm.querySelector('input[name=email]').autocomplete = 'username webauthn';

  // Show OAuth provider buttons once config is loaded
  loadConfig.then(() => {
    if (!cfg || !root.isConnected) return;
    const providers = page.emailOnly ? [] : cfg.providers ?? [];
    const passkeys = !page.emailOnly && cfg.passkeys === true && passkeysSupported();
    if (passkeys) {
      // Autofill: the browser lists this device's passkeys under the email field; one tap signs in.
      void conditionalSupported().then(ok => {
        if (!ok || !root.isConnected) return;
        passkeyWait = new AbortController();
        return signInWithPasskey({conditional: true, signal: passkeyWait.signal}).then(finishPasskey).catch(() => {});
      });
    }
    if (!providers.length && !passkeys) return;
    const divider = el('div', null, root);
    divider.className = 'sign-in-divider';
    el('span', 'or', divider);
    if (passkeys) {
      const pk = el('button', null, root);
      pk.className = 'provider-btn passkey-btn';
      pk.type = 'button';
      pk.append(icon('key', 18), document.createTextNode('Sign in with a passkey'));
      pk.onclick = async () => {
        passkeyWait?.abort();
        pk.disabled = true;
        root.querySelector(':scope > .feedback')?.remove();
        try {
          await finishPasskey(await signInWithPasskey());
        } catch (err) {
          if (onError && err && err.code === 'account-not-available') { onError(err); return; }
          // A closed sheet is not an error: say so quietly, the email field is right there.
          feedback(root, cancelled(err) ? 'Passkey cancelled. Use your email, or try again.' : err.message);
        } finally {
          pk.disabled = false;
        }
      };
    }
    for (const p of providers) {
      const btn = el('button', 'Continue with ' + (p.name || p.id), root);
      btn.className = 'provider-btn';
      btn.type = 'button';
      btn.onclick = () => {
        // OAuth: redirect to Supabase's OAuth endpoint.
        const url = new URL(cfg.supabaseUrl + '/auth/v1/authorize');
        url.searchParams.set('provider', p.id);
        // Carry the trial deep link through the round-trip (allow-list, see oauthRedirectUrl).
        const redirectTo = oauthRedirectUrl(location.search, location.origin);
        url.searchParams.set('redirect_to', redirectTo.toString());
        location.assign(url.href);
      };
    }
  }).catch(() => {});

  const legal = el('p', null, root);
  legal.className = 'sign-in-legal';
  legal.innerHTML = page.guest ? 'By continuing, you agree to our <a href="/terms" target="_blank" rel="noreferrer">Terms</a> and acknowledge our <a href="/privacy" target="_blank" rel="noreferrer">Privacy policy</a>.' : 'By signing in you agree to our <a href="/terms">Terms</a> and <a href="/privacy">Privacy policy</a>.';
  staggerStep(root);
}

/** A step's heading, lines, fields and buttons, in reading order, for the page's entrance. */
function staggerStep(root) {
  stagger([...root.querySelectorAll(':scope > :is(h1, p, button), :scope > ul > li, :scope > form > :not(.feedback)')]);
}

export async function signOut() {
  await api('/v1/auth/session', 'DELETE').catch(e => {if (e.status !== 401) throw e;});
  token = '';
}
