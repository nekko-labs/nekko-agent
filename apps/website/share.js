/*
 * nekkoagent.com/s/<id>#k=<key>: a Library file someone shared (#4485). Nekko
 * Cloud hands over sealed bytes and never sees the key, which rides in the
 * #fragment; they are opened here, in the browser, and the visitor then picks
 * Open in Nekko Agent or View on the web (#4719). The format is the app's
 * (apps/desktop/src/renderer/shareCrypto.ts) and scripts/fixtures/share-v1-vector.json
 * pins both. What is inside was written by someone else: a page runs only in
 * share-frame.html, text is only ever text, and a picture is only ever an <img>.
 */
import {api, getToken, signIn, staggerStep, useToken} from './account/session.js';
import {el, form} from './account/ui.js';
import {startReview} from './review.js';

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

/**
 * This browser's visitor token: 30 days of opening files shared with one address (apps/nekko-agent-api
 * shares.ts). Only that kind is ever kept; an account session stays in memory.
 */
const STORE = 'nekko-share-visitor';
const VISITOR = /^visitor_[A-Za-z0-9_-]{43}$/;
function remembered() {
  try { const t = localStorage.getItem(STORE); return VISITOR.test(t ?? '') ? t : ''; } catch { return ''; }
}
function remember(token) {
  useToken(token);
  try { if (VISITOR.test(token)) localStorage.setItem(STORE, token); else localStorage.removeItem(STORE); } catch { /* storage blocked: this visit only */ }
}
/** Use another address: the service drops the token too. */
function forget() {
  if (VISITOR.test(getToken())) void api('/v1/s/visitor', 'DELETE').catch(() => {});
  remember('');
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
  box.className = 'share-message link-enter';
  box.dataset.shareState = kind;
  el('h1', MESSAGES[kind][0], box);
  el('p', MESSAGES[kind][1], box);
  if (again) {
    const button = el('button', again.label, box);
    button.type = 'button';
    button.onclick = again.run;
  }
}

/**
 * How long the page lets each moment read (design: share-link-open-or-view-design.html). A link
 * that checks out in a few milliseconds still shows each step; tests set these to 0.
 */
export const pace = {step: 350, leave: 150, appWait: 4000, frameWait: 4000};
const wait = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const TICK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 10.5l2.6 2.6L14 7.5"/></svg>';

/** Fades the screen out before the next one replaces it. */
async function leave(root) {
  for (const child of root.children) child.classList.add('link-leaving');
  await wait(pace.leave);
}

const STEPS = [['link', 'Checking the link', 'Link checked'], ['security', 'Security check', 'Verified'], ['ready', 'Ready to open', 'Ready']];

/** The checklist the page shows while it checks the link and unlocks the file. */
function checklist(root) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message link-enter';
  box.dataset.shareState = 'checking';
  const title = el('h1', null, box);
  const detail = el('p', null, box);
  const list = el('ol', null, box);
  list.className = 'link-checks';
  const items = STEPS.map(() => {
    const li = el('li', null, list);
    el('span', null, li).className = 'link-mark';
    li.firstChild.innerHTML = TICK;
    el('span', null, li);
    return li;
  });
  const mark = (at) => items.forEach((li, j) => {
    li.className = j < at ? 'done' : j === at ? 'on' : '';
    li.lastChild.textContent = STEPS[j][j < at ? 2 : 1];
    if (j === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  return {
    at(step, heading, words) {
      mark(STEPS.findIndex((s) => s[0] === step));
      title.textContent = heading;
      detail.textContent = words;
    },
    done() {
      mark(STEPS.length);
      title.textContent = 'Verified';
      detail.textContent = 'Sealed end to end, and untouched since it was shared.';
    },
  };
}

/** The app's own link for a share: the key goes from this browser to the app on this computer, and to no server. */
export const appLink = (link, ticket = '') => `nekko-agent://library/shared?id=${link.id}&k=${link.key}` +
  (/^[A-Za-z0-9_-]{43}$/.test(ticket) ? '&ticket=' + ticket : '');

const KINDS = {'text/html': 'Page', 'text/markdown': 'Document', 'text/plain': 'Text', 'text/csv': 'Data', 'application/json': 'Data'};
const kindOf = (type) => KINDS[type] ?? (type.startsWith('image/') ? 'Picture' : 'File');
const sizeOf = (n) => (n < 1024 ? n + ' bytes' : n < 1024 * 1024 ? Math.round(n / 1024) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB');
const extOf = (name) => (/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? 'FILE').toUpperCase();

/** Saves the file as it was shared. */
function save(doc, file) {
  const a = doc.createElement('a');
  // Never the file's own type: a browser must save it, not open it on this site.
  a.href = URL.createObjectURL(new Blob([file.bytes], {type: 'application/octet-stream'}));
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** The bar's Download and Open in app, which belong to the web view only. */
function bar(doc, file, link, root) {
  const download = doc.querySelector('[data-share-download]');
  const app = doc.querySelector('[data-share-app]');
  const create = doc.querySelector('[data-share-create]');
  if (create) create.hidden = !file;
  if (download) {
    download.hidden = !file;
    download.onclick = file ? () => save(doc, file) : null;
  }
  if (app) {
    app.hidden = !file;
    app.onclick = file ? () => handOff(doc, root, link, file) : null;
  }
}

function button(text, parent, kind) {
  const b = el('button', text, parent);
  b.type = 'button';
  if (kind) b.className = kind;
  return b;
}

/** The file is unlocked: Open in Nekko Agent or View on the web, every time, the visitor's choice. */
export function ready(doc, root, link, file) {
  doc.title = file.name + ' · Nekko Agent';
  doc.querySelector('[data-share-name]').textContent = file.name;
  bar(doc, null, link, root);
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message share-ready link-enter';
  box.dataset.shareState = 'ready';
  const card = el('div', null, box);
  card.className = 'share-card';
  const row = el('div', null, card);
  row.className = 'share-file';
  el('span', extOf(file.name), row).className = 'share-glyph';
  const words = el('div', null, row);
  el('h1', file.name, words);
  el('span', kindOf(file.type) + ' · ' + sizeOf(file.bytes.length), words);
  const sealed = el('p', null, card);
  sealed.className = 'share-sealed';
  sealed.innerHTML = TICK;
  sealed.append('Verified and encrypted end to end');
  const actions = el('div', null, card);
  actions.className = 'share-actions';
  const app = button('Open in Nekko Agent', actions);
  const web = button('View on the web', actions, 'share-second');
  const download = button('Download', actions, 'share-quiet');
  el('p', 'Opening in Nekko Agent keeps a read-only copy in your Library.', box).className = 'share-note';
  if (file.visitor) {
    const who = el('p', 'Opened as ' + file.visitor + '. ', box);
    who.className = 'share-note';
    button('Use another email', who, 'share-inline').onclick = () => { forget(); file.again(); };
  }
  app.onclick = () => handOff(doc, root, link, file);
  web.onclick = async () => { await leave(root); show(doc, root, file, link); };
  download.onclick = () => save(doc, file);
}

const onPhone = (doc) => /iPhone|iPad|iPod|Android/.test(doc.defaultView.navigator.userAgent);

/** The file as the web shows it: opened, or (an invite not opened yet) by asking for the address first. */
const viewOnWeb = (doc, root, file, link) => file.ask ? file.ask() : show(doc, root, file, link);

/**
 * An invite opened on a phone, before anyone has said who they are (#5711): the app comes first, and joining
 * happens inside it, so nobody proves their address twice. The web is one tap below.
 */
function invited(doc, root, link, ask) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message link-enter';
  box.dataset.shareState = 'invited';
  el('h1', 'Someone shared a file with you', box);
  el('p', 'Read it here, or keep it in your Library.', box);
  const actions = el('div', null, box);
  actions.className = 'share-actions';
  button('Open in Nekko Agent', actions).onclick = () => handOff(doc, root, link, {ask});
  button('View on the web', actions, 'share-second').onclick = async () => { await leave(root); ask(); };
}

/**
 * Hands the link to Nekko Agent. A browser gives no answer to an app link, so the page watches
 * for the tab losing focus (the app came forward); after `pace.appWait` without that, it offers
 * the download and the web.
 */
export function handOff(doc, root, link, file, go = (url) => { doc.defaultView.location.href = url; }) {
  const win = doc.defaultView;
  bar(doc, null, link, root);
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message link-enter';
  box.dataset.shareState = 'opening';
  const launch = el('div', null, box);
  launch.className = 'link-launch';
  launch.setAttribute('aria-hidden', 'true');
  launch.innerHTML = '<span class="link-wave"></span><span class="link-wave"></span><span class="link-wave"></span><span class="link-tile"><img src="/logo.svg?v=plum-white-2" alt="" /></span>';
  const title = el('h1', 'Opening Nekko Agent…', box);
  const detail = el('p', 'If your browser asks, choose Open.', box);
  const actions = el('div', null, box);
  actions.className = 'share-actions';
  const web = button('View on the web instead', actions, 'share-quiet');
  let settled = false;
  const stop = () => {
    settled = true;
    clearTimeout(timer);
    win.removeEventListener('blur', handed);
    doc.removeEventListener('visibilitychange', hidden);
  };
  const handed = () => {
    if (settled) return;
    stop();
    box.dataset.shareState = 'opened';
    launch.classList.add('handed');
    launch.querySelector('.link-tile').innerHTML = TICK;
    title.textContent = 'Sent to Nekko Agent';
    detail.textContent = 'It opens in your Library there. You can close this tab.';
  };
  const hidden = () => { if (doc.visibilityState === 'hidden') handed(); };
  const timer = setTimeout(() => {
    if (settled) return;
    stop();
    didNotOpen(doc, root, link, file);
  }, pace.appWait);
  web.onclick = async () => { stop(); await leave(root); viewOnWeb(doc, root, file, link); };
  win.addEventListener('blur', handed);
  doc.addEventListener('visibilitychange', hidden);
  if (!getToken()) return go(appLink(link));
  // Only an opaque, single-use ticket may cross into the OS protocol handler.
  api(`/v1/s/${link.id}/handoff`, 'POST', {}).then(({ticket}) => {
    if (!settled) go(appLink(link, ticket));
  }).catch(() => { if (!settled) go(appLink(link)); });
}

/** No app answered: never a dead end. */
function didNotOpen(doc, root, link, file) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message link-enter';
  box.dataset.shareState = 'not-opened';
  el('h1', 'Didn’t open?', box);
  el('p', `Nekko Agent may not be installed on this ${onPhone(doc) ? 'phone' : 'computer'}.`, box);
  const actions = el('div', null, box);
  actions.className = 'share-actions';
  const web = button('View on the web', actions);
  const download = el('a', 'Download Nekko Agent', actions);
  download.href = '/download';
  download.className = 'share-second';
  const again = button('Try again', actions, 'share-quiet');
  web.onclick = async () => { await leave(root); viewOnWeb(doc, root, file, link); };
  again.onclick = () => handOff(doc, root, link, file);
}

/**
 * Shows the opened file, with a skeleton until it has drawn. The only thing that runs another
 * person's code is the sandboxed frame.
 */
export function show(doc, root, file, link) {
  doc.title = file.name + ' · Nekko Agent';
  doc.querySelector('[data-share-name]').textContent = file.name;
  root.replaceChildren();
  const view = el('div', null, root);
  view.className = 'share-view link-enter';
  view.dataset.shareState = 'viewing';
  view.setAttribute('aria-busy', 'true');
  const skeleton = el('div', null, view);
  skeleton.className = 'share-skeleton';
  skeleton.setAttribute('aria-hidden', 'true');
  skeleton.innerHTML = '<span class="share-progress"></span><i></i><i></i><i></i><i class="share-block"></i><i></i><i></i>';
  let fallback, text;
  const drawn = () => {
    if (view.dataset.loaded != null) return;
    clearTimeout(fallback);
    view.dataset.loaded = '';
    if (file.feedback) void startReview(view, link, file.revision);
    // Marks belong to one saved version, so a file open for feedback stays on it.
    else if (file.live && text) void import('./live.js').then(({startLive}) => startLive(view, text, link, file)).catch(() => {});
    // A landing page or a downloaded file is not an active viewer.
    if (doc.defaultView.crypto.randomUUID) {
      const visit = doc.defaultView.crypto.randomUUID();
      const beat = async () => {
        if (!view.isConnected) return;
        if (!doc.hidden) {
          try { await api('/v1/s/' + link.id + '/viewers', 'POST', {visit}); }
          catch (e) { if ([401, 403, 404, 410].includes(e.status)) return; }
        }
        doc.defaultView.setTimeout(beat, 5000);
      };
      void beat();
    }
    view.removeAttribute('aria-busy');
  };
  if (file.type === 'text/html') {
    const frame = doc.createElement('iframe');
    frame.title = file.name;
    frame.setAttribute('sandbox', 'allow-scripts');
    const heard = (e) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data === 'nekko-share-frame-ready') {
        // The frame's origin is opaque, so there is no origin to name; it is our own page, checked by its window.
        frame.contentWindow.postMessage(new TextDecoder().decode(file.bytes), '*');
      } else if (e.data === 'nekko-share-frame-shown') {
        removeEventListener('message', heard);
        drawn();
      }
    };
    addEventListener('message', heard);
    frame.src = '/share-frame';
    view.append(frame);
    // A page that never says it drew (it replaced our script's window, say) still shows.
    fallback = setTimeout(drawn, pace.frameWait);
  } else if (file.type.startsWith('image/')) {
    const box = el('div', null, view);
    box.className = 'share-picture';
    const img = el('img', null, box);
    img.alt = file.name;
    img.onload = img.onerror = drawn;
    img.src = URL.createObjectURL(new Blob([file.bytes], {type: file.type}));
  } else {
    // shortcut: Markdown shows as its text, render it when people share documents more than designs.
    text = el('pre', new TextDecoder().decode(file.bytes), view);
    text.className = 'share-text';
    drawn();
  }
  bar(doc, file, link, root);
}

/** The Terms and Privacy policy versions the invite's Create account button shows (terms.html, privacy.html). */
export const TERMS_SHOWN = '2026-12-07_2026-12-10';

/**
 * Someone without a Nekko Cloud account proved the invited address with a code (decision 0177).
 * Creating the account is the way we encourage; just opening the file once keeps nothing of them.
 */
function choose(root, {email, days}, pick) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message share-choice';
  box.dataset.shareState = 'choose';
  el('h1', 'You’re invited', box);
  el('p', 'Create a free Nekko Cloud account as ' + email + (days ? ', or just open the file.' : ' to open this file, and anything else shared with you, without a new code each time.'), box);
  const create = el('button', 'Create account and open', box);
  create.type = 'button';
  const legal = el('p', null, box);
  legal.className = 'sign-in-legal';
  legal.innerHTML = 'By creating an account you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy policy</a>, and confirm you are 16 or older.';
  const once = el('button', 'Just open the file', box);
  once.type = 'button';
  once.className = 'share-quiet';
  const note = el('p', days ? 'No account is made. This browser remembers you for ' + days + ' days.' : 'No account is made. Next time you’ll need a new code.', box);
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

/**
 * Someone we don't know yet, after their code: a name for the reviews they leave, and whether they
 * want product emails. Only the button that says so opts in; Enter presses the first one, which doesn't.
 */
function signUp(root, email, open) {
  root.replaceChildren();
  const box = el('div', null, root);
  box.className = 'share-message guest-access';
  box.dataset.shareState = 'sign-in';
  box.dataset.step = 'sign-up';
  el('h1', 'Sign up to open the file', box).className = 'sign-in-heading';
  el('p', 'Add your name to open it as ' + email + '. Reviewers see your name, not your email. We save both for next time.', box);
  let subscribe;
  const f = form(box, 'Sign up and open', [['name', 'Name', 'text']], ({name}, submitter) => {
    const updates = submitter === subscribe;
    return open({name, updates, ...(updates ? {consent: 'guest-updates-v1'} : {})});
  });
  const name = f.elements.namedItem('name');
  name.pattern = '.*\\S.*';
  name.maxLength = 60;
  name.autocomplete = 'name';
  subscribe = el('button', 'Sign up and email me product updates', f);
  subscribe.type = 'submit';
  staggerStep(box);
  name.focus();
}

export async function run(doc, loc) {
  const root = doc.querySelector('[data-share]');
  const steps = checklist(root);
  steps.at('link', 'Checking the link', 'One moment.');
  const link = linkParts(loc.pathname, loc.hash);
  await wait(pace.step);
  if (!link) return message(root, 'incomplete');
  const again = () => run(doc, loc);
  let since = Date.now();
  // AES-GCM refuses a changed byte or the wrong key, so a file that opens is the one that was shared.
  const openFile = async (sealed) => {
    let file;
    try { file = await openSealed(sealed.blob, link.key); } catch { return message(root, 'damaged'); }
    await wait(pace.step - (Date.now() - since));
    if (root.querySelector('.link-checks')) {
      steps.done();
      await wait(pace.step);
      await leave(root);
    }
    ready(doc, root, link, { ...file, feedback: sealed.feedback, live: sealed.live, revision: sealed.revision, visitor: sealed.visitor?.email, again });
  };
  let linkOnly = false; // anyone with the link, once they've proven an address
  const askToSignIn = () => {
    forget();
    root.replaceChildren();
    const box = el('div', null, root);
    box.className = 'share-message';
    box.dataset.shareState = 'sign-in';
    const open = (accessToken, as, profile) => api('/v1/s/' + link.id + '/open', 'POST', {
      accessToken, remember: true, ...profile, label: 'Nekko account web', ...(as ? {as} : {}), ...(as === 'account' ? {terms: TERMS_SHOWN} : {}),
    });
    // Someone we know goes straight to the file; someone new signs up, or chooses if they were invited (decision 0177).
    const opened = async (answer, accessToken) => {
      if (answer.token) { remember(answer.token); return again(); }
      if (answer.profile) return signUp(root, answer.email, async (profile) => opened(await open(accessToken, undefined, profile), accessToken));
      if (answer.choose) return choose(root, answer, async (as) => opened(await open(accessToken, as), accessToken));
      return openFile(answer);
    };
    signIn(box, again, null, () => message(root, 'denied', {label: 'Use another account', run: askToSignIn}), {
      // The same words whether we know the address or not: saying so before it's proven would tell anyone who has an account.
      title: 'Enter your email to proceed',
      detail: linkOnly ? 'We’ll send a code to check it’s you.' : 'Use the address it was shared with. We’ll send a code.',
      // A provider's round trip would come back without the link's key.
      emailOnly: true,
      newAddress: true,
      verified: async (accessToken) => {
        try {
          await opened(await open(accessToken), accessToken);
        } catch (e) {
          if (e.status === 403) return message(root, 'denied', {label: 'Use another address', run: askToSignIn});
          if (e.status === 410) return message(root, 'gone');
          if (e.status === 404) {
            // An older service has the file route but not the invite exchange.
            // Only the file route can tell us it's gone. Fleet membership is
            // checked on that route with the ordinary Cloud session, never here.
            try { await api('/v1/s/' + link.id); return again(); }
            catch (check) {
              if (check.status === 404 || check.status === 410) return message(root, 'gone');
              if (check.status === 401 && check.access === 'org') {
                try {
                  const session = await api('/v1/auth/session', 'POST', {accessToken, label: 'Nekko account web'});
                  useToken(session.token);
                  return again();
                } catch (err) {
                  if (err.status === 403) return message(root, 'denied', {label: 'Use another address', run: askToSignIn});
                }
              }
              return message(root, 'unavailable', {label: 'Try again', run: again});
            }
          }
          throw e;
        }
      },
    });
  };
  steps.at('security', 'Security check', 'Unlocking it in this browser. The key never leaves it.');
  since = Date.now();
  let sealed;
  if (!getToken()) useToken(remembered());
  try {
    sealed = await api('/v1/s/' + link.id);
  } catch (e) {
    if (e.status === 401) {
      linkOnly = e.access === 'link';
      if (!onPhone(doc)) return askToSignIn();
      forget();
      await leave(root);
      return invited(doc, root, link, askToSignIn);
    }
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
