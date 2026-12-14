/**
 * Passkeys on nekkoagent.com/account (#4646): the browser side of WebAuthn.
 * The server (apps/nekko-agent-api/src/passkeys.ts) makes the challenge and checks the answer;
 * this file only asks the device and carries the answer back. No library: the browser's own
 * navigator.credentials, with the base64url the server speaks converted by hand.
 */
import {api} from './session.js';

const toBytes = s => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, c => c.charCodeAt(0));
};
const toB64 = buf => {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Whether this browser can do passkeys at all. */
export function passkeysSupported() {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials && window.isSecureContext !== false;
}

/** Whether the email field may offer passkeys as autofill (conditional UI). */
export async function conditionalSupported() {
  try {
    return passkeysSupported() && typeof PublicKeyCredential.isConditionalMediationAvailable === 'function' &&
      await PublicKeyCredential.isConditionalMediationAvailable();
  } catch { return false; }
}

/** What this device calls "unlock with your body", from what the browser says it runs on (the design's PLAT table). */
export function platform(ua = navigator.userAgent) {
  if (/iPhone/.test(ua)) return {say: 'Face ID', device: 'iPhone'};
  if (/iPad/.test(ua)) return {say: 'Face ID', device: 'iPad'};
  if (/Android/.test(ua)) return {say: 'fingerprint or face', device: 'Android phone'};
  if (/Windows/.test(ua)) return {say: 'Windows Hello', device: 'Windows PC'};
  if (/Mac OS X|Macintosh/.test(ua)) return {say: 'Touch ID', device: 'Mac'};
  return {say: 'screen lock', device: 'this device'};
}

/** Philip's wording, with only the platform's name swapped in. */
export function offerCopy(ua) {
  return "We strongly recommend using a passkey to protect your data against quickly evolving hackers. " +
    `It's as easy as one button to add, and you can use your ${platform(ua).say}.`;
}

/** A name a person recognises, which they can change later. */
export function defaultName(ua) {
  return platform(ua).device === 'this device' ? 'Passkey' : `Passkey on ${platform(ua).device}`;
}

/** A device refusing or the person closing its sheet is not an error worth shouting about. */
export const cancelled = e => !!e && (e.name === 'NotAllowedError' || e.name === 'AbortError');

const decodeCreate = o => ({
  ...o,
  challenge: toBytes(o.challenge),
  user: {...o.user, id: toBytes(o.user.id)},
  excludeCredentials: (o.excludeCredentials || []).map(c => ({...c, id: toBytes(c.id)})),
});
const decodeGet = o => ({
  ...o,
  challenge: toBytes(o.challenge),
  allowCredentials: (o.allowCredentials || []).map(c => ({...c, id: toBytes(c.id)})),
});

/** Ask the device to make a passkey for the signed-in account, then store its public key. */
export async function addPasskey(name = defaultName()) {
  const {challengeId, options} = await api('/v1/account/passkeys/options', 'POST', {});
  const cred = await navigator.credentials.create({publicKey: decodeCreate(options)});
  if (!cred) throw Object.assign(new Error('No passkey was created.'), {name: 'NotAllowedError'});
  const r = cred.response;
  const response = {
    id: cred.id,
    rawId: toB64(cred.rawId),
    type: cred.type,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: toB64(r.clientDataJSON),
      attestationObject: toB64(r.attestationObject),
      transports: r.getTransports ? r.getTransports() : [],
    },
  };
  return (await api('/v1/account/passkeys', 'POST', {challengeId, response, name})).passkey;
}

/**
 * Sign in with a passkey: the person's own device picks the account. With `conditional`, the browser
 * waits quietly and offers passkeys in the email field's autofill; `signal` cancels that wait.
 * Resolves to {token, account}.
 */
export async function signInWithPasskey({conditional = false, signal, label = 'Nekko account web'} = {}) {
  const {challengeId, options} = await api('/v1/auth/passkey/options', 'POST', {});
  const cred = await navigator.credentials.get({
    publicKey: decodeGet(options),
    ...(conditional ? {mediation: 'conditional'} : {}),
    ...(signal ? {signal} : {}),
  });
  if (!cred) throw Object.assign(new Error('No passkey was chosen.'), {name: 'NotAllowedError'});
  const r = cred.response;
  const response = {
    id: cred.id,
    rawId: toB64(cred.rawId),
    type: cred.type,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: toB64(r.clientDataJSON),
      authenticatorData: toB64(r.authenticatorData),
      signature: toB64(r.signature),
      userHandle: r.userHandle ? toB64(r.userHandle) : undefined,
    },
  };
  return api('/v1/auth/passkey/verify', 'POST', {challengeId, response, label});
}

export const listPasskeys = () => api('/v1/account/passkeys');
export const removePasskey = id => api('/v1/account/passkeys/' + id, 'DELETE');
export const renamePasskey = (id, name) => api('/v1/account/passkeys/' + id, 'PATCH', {name});
/** "offered": the step was shown. "later": the reminder was put off (30 days; a second time for good). */
export const markPrompt = action => api('/v1/account/passkeys/prompt', 'POST', {action});
