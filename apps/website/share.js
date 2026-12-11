/*
 * nekkoagent.com/s/<id>#k=<key>: a Library file someone shared (#4485). Nekko
 * Cloud hands over sealed bytes and never sees the key, which rides in the
 * #fragment; they are opened here, in the browser. The format is the app's
 * (apps/desktop/src/renderer/shareCrypto.ts) and scripts/fixtures/share-v1-vector.json
 * pins both. What is inside was written by someone else: a page runs only in
 * share-frame.html, text is only ever text, and a picture is only ever an <img>.
 */
import {api, signIn, useToken} from './account/session.js';
import {el} from './account/ui.js';

const VERSION = 1, NONCE = 12, TAG = 16;

/** The share's id and key, or null when the link is cut short. */
export function linkParts(pathname, hash) {
  const id = /^\/s\/([A-Za-z0-9_-]{22})\/?$/.exec(pathname)?.[1];
  const key = new URLSearchParams(hash.replace(/^#/, '')).get('k');
  return id && key && /^[A-Za-z0-9_-]{43}$/.test(key) ? {id, key} : null;
}

const fromB64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Opens sealed bytes; throws on a wrong key, a changed byte or a version this page doesn't know. */
export async function openSealed(blob, key) {
  const bytes = fromB64url(blob);
  if (bytes[0] !== VERSION || bytes.length < 1 + NONCE + TAG) throw new Error('unknown share version');
  const aes = await crypto.subtle.importKey('raw', fromB64url(key), 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.subarray(1, 1 + NONCE)}, aes, bytes.subarray(1 + NONCE)));
  const length = new DataView(plain.buffer).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + length)));
  return {name: String(header.n), type: String(header.t), bytes: plain.slice(4 + length)};
}

const MESSAGES = {
  incomplete: ['This link is incomplete', 'Part of it is missing. Copy the whole link and open it again.'],
  gone: ['This file is no longer shared', 'Ask the person who sent it to share it again.'],
  damaged: ['This file can’t be opened', 'The link doesn’t match the file. Ask the person who sent it for a new link.'],
  denied: ['This address can’t open the file', 'Use the address it was shared with, or ask the person who sent it to add you.'],
  unavailable: ['Couldn’t reach Nekko Cloud', 'Check your connection and try again.'],
};

function message(root, kind, again) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message';
  box.dataset.shareState = kind;
  el('h1', MESSAGES[kind][0], box);
  el('p', MESSAGES[kind][1], box);
  if (again) {
    const button = el('button', again.label, box);
    button.type = 'button';
    button.onclick = again.run;
  }
}

/** Shows the opened file. The only thing that runs another person's code is the sandboxed frame. */
export function show(doc, root, file) {
  doc.title = file.name + ' · Nekko Agent';
  doc.querySelector('[data-share-name]').textContent = file.name;
  root.replaceChildren();
  if (file.type === 'text/html') {
    const frame = doc.createElement('iframe');
    frame.title = file.name;
    frame.setAttribute('sandbox', 'allow-scripts');
    const ready = (e) => {
      if (e.source !== frame.contentWindow || e.data !== 'nekko-share-frame-ready') return;
      removeEventListener('message', ready);
      // The frame's origin is opaque, so there is no origin to name; it is our own page, checked by its window.
      frame.contentWindow.postMessage(new TextDecoder().decode(file.bytes), '*');
    };
    addEventListener('message', ready);
    frame.src = '/share-frame';
    root.append(frame);
  } else if (file.type.startsWith('image/')) {
    const box = el('div', null, root);
    box.className = 'share-picture';
    const img = el('img', null, box);
    img.alt = file.name;
    img.src = URL.createObjectURL(new Blob([file.bytes], {type: file.type}));
  } else {
    // shortcut: Markdown shows as its text, render it when people share documents more than designs.
    el('pre', new TextDecoder().decode(file.bytes), root).className = 'share-text';
  }
  const download = doc.querySelector('[data-share-download]');
  download.hidden = false;
  download.onclick = () => {
    const a = doc.createElement('a');
    // Never the file's own type: a browser must save it, not open it on this site.
    a.href = URL.createObjectURL(new Blob([file.bytes], {type: 'application/octet-stream'}));
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
}

/** The Terms and Privacy policy versions the invite's Create account button shows (terms.html, privacy.html). */
export const TERMS_SHOWN = '2026-12-07_2026-12-10';

/**
 * Someone without a Nekko Cloud account proved the invited address with a code (decision 0177).
 * Creating the account is the way we encourage; just opening the file once keeps nothing of them.
 */
function choose(root, email, pick) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message share-choice';
  box.dataset.shareState = 'choose';
  el('h1', 'You’re invited', box);
  el('p', 'Create a free Nekko Cloud account as ' + email + ' to open this file, and anything else shared with you, without a new code each time.', box);
  const create = el('button', 'Create account and open', box);
  create.type = 'button';
  const legal = el('p', null, box);
  legal.className = 'sign-in-legal';
  legal.innerHTML = 'By creating an account you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy policy</a>, and confirm you are 16 or older.';
  const once = el('button', 'Just open the file', box);
  once.type = 'button';
  once.className = 'share-quiet';
  const note = el('p', 'No account is made. Next time you’ll need a new code.', box);
  note.className = 'share-note';
  const go = (as) => async () => {
    create.disabled = once.disabled = true;
    box.querySelector('.feedback')?.remove();
    try { await pick(as); } catch (e) {
      create.disabled = once.disabled = false;
      el('p', e.message, box).className = 'feedback';
    }
  };
  create.onclick = go('account');
  once.onclick = go('guest');
}

export async function run(doc, loc) {
  const root = doc.querySelector('[data-share]');
  const link = linkParts(loc.pathname, loc.hash);
  if (!link) return message(root, 'incomplete');
  const again = () => run(doc, loc);
  const openFile = async (sealed) => {
    let file;
    try { file = await openSealed(sealed.blob, link.key); } catch { return message(root, 'damaged'); }
    show(doc, root, file);
  };
  const askToSignIn = () => {
    root.replaceChildren();
    const box = el('div', null, root);
    box.className = 'share-message';
    box.dataset.shareState = 'sign-in';
    const open = (accessToken, as) => api('/v1/s/' + link.id + '/open', 'POST', {
      accessToken, label: 'Nekko account web', ...(as ? {as} : {}), ...(as === 'account' ? {terms: TERMS_SHOWN} : {}),
    });
    // An account signs in; someone invited without one chooses (decision 0177); the file opens either way.
    const opened = async (answer, accessToken) => {
      if (answer.token) { useToken(answer.token); return again(); }
      if (answer.choose) return choose(root, answer.email, async (as) => opened(await open(accessToken, as), accessToken));
      return openFile(answer);
    };
    signIn(box, again, null, () => message(root, 'denied', {label: 'Use another account', run: askToSignIn}), {
      title: 'Sign in to open this file',
      detail: 'Enter the email address it was shared with. We’ll send you a code. No account yet? You can make one next.',
      // A provider's round trip would come back without the link's key.
      emailOnly: true,
      newAddress: true,
      verified: async (accessToken) => {
        try {
          await opened(await open(accessToken), accessToken);
        } catch (e) {
          if (e.status === 403) return message(root, 'denied', {label: 'Use another address', run: askToSignIn});
          if (e.status === 404 || e.status === 410) return message(root, 'gone');
          throw e;
        }
      },
    });
  };
  let sealed;
  try {
    sealed = await api('/v1/s/' + link.id);
  } catch (e) {
    if (e.status === 401) return askToSignIn();
    if (e.status === 403) return message(root, 'denied', {label: 'Use another account', run: askToSignIn});
    if (e.status === 404 || e.status === 410) return message(root, 'gone');
    return message(root, 'unavailable', {label: 'Try again', run: again});
  }
  return openFile(sealed);
}

if (typeof document !== 'undefined' && document.querySelector('[data-share]')) {
  let theme = null;
  try { theme = localStorage.getItem('nekko-theme'); } catch { /* storage blocked: follow the system */ }
  if (theme !== 'white' && theme !== 'dark') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'white';
  document.documentElement.dataset.theme = theme;
  // Pasting another share's link over this one only changes the fragment or path; start over with it.
  addEventListener('hashchange', () => location.reload());
  void run(document, location);
}
