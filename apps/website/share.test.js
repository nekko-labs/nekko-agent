// @vitest-environment jsdom
/** nekkoagent.com/s/<id>#k=<key>: what the page opens, and what it says when it can't. */
import {readFileSync} from 'node:fs';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {TERMS_SHOWN, appLink, handOff, linkParts, openSealed, pace, run} from './share.js';
import {useToken} from './account/session.js';
import {startReview} from './review.js';
import {drawn, startLive} from './live.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const vector = JSON.parse(read('../../scripts/fixtures/share-v1-vector.json'));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const at = {pathname: '/s/' + ID, hash: '#k=' + vector.key};
const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), {status}));
const state = () => document.querySelector('[data-share-state]')?.dataset.shareState;

beforeEach(() => {
  useToken('');
  localStorage.clear();
  Object.assign(pace, {step: 0, leave: 0, appWait: 0, frameWait: 0});
  document.body.innerHTML = '<span data-share-name></span><button data-share-download hidden></button><button data-share-app hidden></button><main data-share></main>';
});
const VISITOR = 'visitor_' + 'v'.repeat(43);
const button = (name) => [...document.querySelectorAll('main button')].find((b) => b.textContent === name);
// Opening a file decrypts off the main thread, so no fixed number of turns is enough on a busy
// machine: the page has settled once no crypto call is out and six quiet turns have passed.
let sealed = 0;
for (const name of ['importKey', 'deriveKey', 'decrypt', 'encrypt', 'digest']) {
  const real = crypto.subtle[name].bind(crypto.subtle);
  crypto.subtle[name] = (...args) => { sealed++; return real(...args).finally(() => { sealed--; }); };
}
const settle = async () => {
  for (let quiet = 0; quiet < 6; quiet++) {
    await new Promise((r) => setTimeout(r));
    if (sealed) quiet = -1;
  }
};
afterEach(() => vi.unstubAllGlobals());

describe('the link', () => {
  test('is an id in the path and a key in the fragment', () => {
    expect(linkParts(at.pathname, at.hash)).toEqual({id: ID, key: vector.key});
  });
  test('cut short or odd is turned away', () => {
    for (const [path, hash] of [['/s/' + ID, ''], ['/s/' + ID, '#k=short'], ['/s/short', at.hash], ['/s/' + ID + '/x', at.hash], ['/share', at.hash]]) expect(linkParts(path, hash)).toBeNull();
  });
});

describe('opening', () => {
  test('reads what the app seals (the shared test vector)', async () => {
    const file = await openSealed(vector.blob, vector.key);
    expect(file).toMatchObject({name: vector.name, type: vector.type});
    expect(new TextDecoder().decode(file.bytes)).toBe(vector.text);
  });
  test('refuses another key and a changed byte', async () => {
    await expect(openSealed(vector.blob, 'A'.repeat(43))).rejects.toThrow();
    await expect(openSealed(vector.blob.slice(0, 40) + (vector.blob[40] === 'A' ? 'B' : 'A') + vector.blob.slice(41), vector.key)).rejects.toThrow();
  });
  test('checks the link, then offers Open in Nekko Agent and View on the web', async () => {
    vi.stubGlobal('fetch', answer(200, {blob: vector.blob}));
    const seen = [];
    const watch = new MutationObserver(() => { const s = state(); if (s && seen.at(-1) !== s) seen.push(s); });
    watch.observe(document.querySelector('main'), {childList: true, subtree: true, attributes: true});
    await run(document, at);
    await settle();
    watch.disconnect();
    expect(seen).toEqual(['checking', 'ready']);
    expect(document.querySelector('.share-card h1').textContent).toBe('checkout-design.html');
    expect([...document.querySelectorAll('main button')].map((b) => b.textContent)).toEqual(['Open in Nekko Agent', 'View on the web', 'Download']);
    expect(document.querySelector('[data-share-download]').hidden).toBe(true);
  });
  test('shows a page only in the sandboxed frame, and never sends the key', async () => {
    const fetched = answer(200, {blob: vector.blob});
    vi.stubGlobal('fetch', fetched);
    await run(document, at);
    button('View on the web').click();
    await settle();
    expect(state()).toBe('viewing');
    const frame = document.querySelector('iframe');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBe('/share-frame');
    expect(document.querySelector('main h1')).toBeNull();
    expect(document.querySelector('[data-share-name]').textContent).toBe('checkout-design.html');
    expect(document.querySelector('[data-share-download]').hidden).toBe(false);
    expect(document.querySelector('[data-share-app]').hidden).toBe(false);
    expect(JSON.stringify(fetched.mock.calls)).not.toContain(vector.key);
  });
  test('the web view keeps its skeleton until the frame says it drew', async () => {
    Object.assign(pace, {frameWait: 60_000});
    vi.stubGlobal('fetch', answer(200, {blob: vector.blob}));
    await run(document, at);
    button('View on the web').click();
    await settle();
    const view = document.querySelector('.share-view');
    expect(view.getAttribute('aria-busy')).toBe('true');
    const frame = document.querySelector('iframe');
    window.dispatchEvent(new MessageEvent('message', {data: 'nekko-share-frame-shown', source: window}));
    expect(view.dataset.loaded).toBeUndefined();
    window.dispatchEvent(new MessageEvent('message', {data: 'nekko-share-frame-shown', source: frame.contentWindow}));
    expect(view.dataset.loaded).toBe('');
    expect(view.getAttribute('aria-busy')).toBeNull();
  });
  test('asks a visitor to sign in, by email code only, when the file is for some people', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('/auth/config')
      ? new Response(JSON.stringify({supabaseUrl: 'https://x.supabase.co', providers: [{id: 'google', name: 'Google'}]}))
      : new Response(JSON.stringify({error: 'sign-in'}), {status: 401})));
    await run(document, at);
    await settle();
    expect(state()).toBe('sign-in');
    expect(document.querySelector('h1').textContent).toBe('Enter your email to proceed');
    expect(document.querySelector('.provider-btn')).toBeNull();
  });
  test('on a phone, an invite offers the app before it asks for an address, and the web one tap below', async () => {
    const phone = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)');
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('/auth/config')
      ? new Response(JSON.stringify({supabaseUrl: 'https://x.supabase.co', providers: []}))
      : new Response(JSON.stringify({error: 'sign-in', access: 'people'}), {status: 401})));
    await run(document, at);
    expect(state()).toBe('invited');
    expect([...document.querySelectorAll('main button')].map((b) => b.textContent)).toEqual(['Open in Nekko Agent', 'View on the web']);
    button('View on the web').click();
    await settle();
    expect(state()).toBe('sign-in');
    // No app answered: the web still asks for the address, since the file isn't open yet.
    const ask = vi.fn();
    const went = [];
    handOff(document, document.querySelector('main'), {id: ID, key: vector.key}, {ask}, (url) => went.push(url));
    expect(went).toEqual([appLink({id: ID, key: vector.key})]);
    await settle();
    expect(state()).toBe('not-opened');
    expect(document.querySelector('main p').textContent).toContain('this phone');
    button('View on the web').click();
    await settle();
    expect(ask).toHaveBeenCalledOnce();
    phone.mockRestore();
  });
  test.each([[403, 'denied'], [404, 'gone'], [410, 'gone'], [503, 'unavailable']])('says what a %i means', async (status, kind) => {
    vi.stubGlobal('fetch', answer(status, {error: 'x'}));
    await run(document, at);
    expect(state()).toBe(kind);
  });
  test('says when the key does not fit', async () => {
    vi.stubGlobal('fetch', answer(200, {blob: vector.blob}));
    await run(document, {...at, hash: '#k=' + 'A'.repeat(43)});
    expect(state()).toBe('damaged');
  });
});

describe('reviewing a page', () => {
  test('starts in View, so the page takes clicks until a tool is picked', async () => {
    vi.stubGlobal('fetch', answer(200, {marks: [], cursors: []}));
    const view = document.querySelector('main');
    await startReview(view, {id: ID, key: vector.key}, 1);
    const layer = view.querySelector('.review-layer');
    const pressed = () => [...view.querySelectorAll('.review-tools [aria-pressed=true]')].map((b) => b.textContent);
    expect(layer.classList.contains('marking')).toBe(false);
    expect(pressed()).toEqual(['View']);
    button('Highlight').click();
    expect(layer.classList.contains('marking')).toBe(true);
    button('View').click();
    expect(layer.classList.contains('marking')).toBe(false);
    view.replaceChildren();
  });
});

describe('handing the link to Nekko Agent', () => {
  const file = {name: 'a.html', type: 'text/html', bytes: new Uint8Array(3)};
  const link = {id: ID, key: vector.key};
  test('is the app link with the id and key, and nothing else', () => {
    expect(appLink(link)).toBe('nekko-agent://library/shared?id=' + ID + '&k=' + vector.key);
  });
  test('hands off a one-use ticket rather than a browser session', async () => {
    const ticket = 't'.repeat(43);
    useToken('guest_private');
    vi.stubGlobal('fetch', answer(200, {ticket}));
    const go = vi.fn();
    pace.appWait = 60000;
    handOff(document, document.querySelector('main'), link, file, go);
    await settle();
    expect(go).toHaveBeenCalledWith(appLink(link) + '&ticket=' + ticket);
    window.dispatchEvent(new Event('blur'));
  });
  test('says it was sent when the tab loses focus to the app', () => {
    Object.assign(pace, {appWait: 60_000});
    const go = vi.fn();
    handOff(document, document.querySelector('main'), link, file, go);
    expect(go).toHaveBeenCalledWith(appLink(link));
    expect(state()).toBe('opening');
    window.dispatchEvent(new Event('blur'));
    expect(state()).toBe('opened');
    expect(document.querySelector('h1').textContent).toBe('Sent to Nekko Agent');
  });
  test('offers the web and the download when no app answers', async () => {
    handOff(document, document.querySelector('main'), link, file, () => {});
    await settle();
    expect(state()).toBe('not-opened');
    expect(document.querySelector('main a').getAttribute('href')).toBe('/download');
    window.dispatchEvent(new Event('blur'));
    expect(state()).toBe('not-opened');
    button('View on the web').click();
    await settle();
    expect(state()).toBe('viewing');
  });
});

describe('an invite opened without an account (decision 0177)', () => {
  /** Supabase, the share and its open route, as the page sees them. `open` answers per `as`. */
  function service(open, access = 'people', refused = false, codeLength = undefined) {
    const calls = [];
    const fetched = vi.fn(async (url, init = {}) => {
      const u = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({u, body, method: init.method});
      if (u.includes('/auth/config')) return new Response(JSON.stringify({supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon', codeLength}));
      if (u.endsWith('/auth/v1/otp')) return new Response('{}');
      if (u.endsWith('/auth/v1/verify')) return new Response(JSON.stringify({access_token: 'jwt'}));
      if (u.endsWith('/auth/session')) return new Response(JSON.stringify({token: 'nk_fleet'}));
      if (refused && init.headers?.Authorization) return new Response('{}', {status: 403});
      if (u.endsWith('/open')) { const [status, answer] = open(body); return new Response(JSON.stringify(answer), {status}); }
      return init.headers?.Authorization ? new Response(JSON.stringify({blob: vector.blob, visitor: {email: 'alex@example.com'}})) : new Response(JSON.stringify({error: 'sign-in', access}), {status: 401});
    });
    vi.stubGlobal('fetch', fetched);
    return calls;
  }
  async function prove() {
    await run(document, at);
    await settle();
    const submit = async (name, value) => {
      const input = document.querySelector(`input[name=${name}]`);
      input.value = value;
      input.form.requestSubmit();
      await settle();
    };
    await submit('email', 'dan@client.com');
    await submit('code', '123456');
  }

  /** The email, then the code, on a public link. */
  async function proveGuest(email = 'alex@example.com') {
    await run(document, at);
    const type = async (name, value) => {
      const input = document.querySelector(`[name=${name}]`);
      input.value = value;
      input.form.requestSubmit();
      await settle();
    };
    await type('email', email);
    await type('code', '123456');
  }
  const newGuest = (b) => (b.name ? [200, {token: VISITOR}] : [200, {profile: true, email: 'alex@example.com'}]);

  test.each(['Sign up and open', 'Sign up and email me product updates', 'Enter'])('someone new signs up after the code: %s', async (choice) => {
    const calls = service(newGuest, 'link');
    await run(document, at);
    expect(document.querySelector('h1').textContent).toBe('Enter your email to proceed');
    expect([...document.querySelectorAll('main input')].map((i) => i.name)).toEqual(['email']);
    await proveGuest();
    expect(document.querySelector('h1').textContent).toBe('Sign up to open the file');
    const name = document.querySelector('[name=name]');
    name.value = 'Alex';
    if (choice === 'Enter') name.form.requestSubmit(); else button(choice).click();
    await settle();
    const {body} = calls.findLast((c) => c.u.endsWith('/open'));
    expect(body).toMatchObject({name: 'Alex', remember: true, updates: choice.includes('email me')});
    expect(body.consent).toBe(body.updates ? 'guest-updates-v1' : undefined);
    expect(state()).toBe('ready');
  });

  test('someone we know goes from the code straight to the file, and this browser is remembered', async () => {
    const calls = service(() => [201, {token: VISITOR}], 'link');
    await proveGuest();
    expect(state()).toBe('ready');
    expect(localStorage.getItem('nekko-share-visitor')).toBe(VISITOR);
    // The next visit: a fresh page with nothing in memory.
    useToken('');
    calls.length = 0;
    await run(document, at);
    expect(state()).toBe('ready');
    expect(calls.map((c) => c.u).filter((u) => /otp|verify|open$/.test(u))).toEqual([]);
    expect(document.querySelector('main').textContent).toContain('Opened as alex@example.com');
    button('Use another email').click();
    await settle();
    expect(localStorage.getItem('nekko-share-visitor')).toBeNull();
    expect(calls.some((c) => c.u.endsWith('/v1/s/visitor') && c.method === 'DELETE')).toBe(true);
    expect(state()).toBe('sign-in');
  });

  test('an account session is never kept in the browser', async () => {
    service(() => [201, {token: 'nk_' + 'a'.repeat(43)}]);
    await prove();
    expect(state()).toBe('ready');
    expect(localStorage.getItem('nekko-share-visitor')).toBeNull();
  });

  test('a remembered browser whose 30 days are up is asked again', async () => {
    localStorage.setItem('nekko-share-visitor', VISITOR);
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('/auth/config') ? new Response('{}') : new Response(JSON.stringify({error: 'sign-in', access: 'link'}), {status: 401})));
    await run(document, at);
    expect(state()).toBe('sign-in');
    expect(localStorage.getItem('nekko-share-visitor')).toBeNull();
  });

  test('sign-up: lines stagger in, the pressed button is busy, a refusal shakes and clears on the next edit', async () => {
    let release;
    service(newGuest, 'link');
    const fetched = globalThis.fetch;
    await proveGuest();
    vi.stubGlobal('fetch', vi.fn((url, init) => String(url).endsWith('/open')
      ? new Promise((r) => { release = () => r(new Response('{"message":"Try again soon."}', {status: 429})); })
      : fetched(url, init)));
    const order = [...document.querySelectorAll('.stagger')].map((n) => n.style.getPropertyValue('--i'));
    expect(order).toEqual(order.map((_, i) => String(i)));
    expect(order.length).toBeGreaterThanOrEqual(5);
    const name = document.querySelector('[name=name]');
    const {form} = name;
    // The browser refusing an empty name shakes that field's label.
    name.dispatchEvent(new Event('invalid'));
    expect(name.closest('label').dataset.shake).toBe('');
    name.value = 'Alex';
    button('Sign up and open').click();
    await settle();
    expect(form.dataset.busy).toBe('');
    expect(button('Sign up and open').dataset.busy).toBe('');
    release();
    await settle();
    expect(form.dataset.busy).toBeUndefined();
    expect(button('Sign up and open').dataset.busy).toBeUndefined();
    expect(form.querySelector('.feedback').textContent).toBe('Try again soon.');
    expect(form.dataset.error).toBe('');
    name.dispatchEvent(new Event('input', {bubbles: true}));
    expect(form.dataset.error).toBeUndefined();
  });

  test('draws one box per digit of the code we send: six unless Nekko Cloud says eight', async () => {
    for (const [codeLength, boxes] of [[undefined, 6], [8, 8], [99, 6]]) {
      document.querySelector('main').replaceWith(Object.assign(document.createElement('main'), {}));
      document.querySelector('main').setAttribute('data-share', '');
      service(() => [403, {}], 'people', false, codeLength);
      await run(document, at);
      const email = document.querySelector('input[name=email]');
      email.value = 'ana@example.com';
      email.form.requestSubmit();
      await settle();
      expect(document.querySelectorAll('.code-digit')).toHaveLength(boxes);
      expect(document.querySelector('.email-code').style.getPropertyValue('--half')).toBe(String(boxes / 2));
    }
  });

  test('a longer code than expected gets the boxes it needs, with its separator, in one autofill input', async () => {
    const calls = service(() => [403, {}]);
    await run(document, at);
    const email = document.querySelector('input[name=email]');
    email.value = 'ana@example.com';
    email.form.requestSubmit();
    await settle();
    const code = document.querySelector('input[autocomplete=one-time-code]');
    code.value = '1234-5678';
    code.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.code-digit')).toHaveLength(8);
    expect(code.parentNode.textContent).toBe('1234-5678');
    code.form.requestSubmit();
    await settle();
    expect(calls.find(c => c.u.endsWith('/verify')).body.token).toBe('12345678');
  });

  test.each([true, false])('missing invite endpoint: server gates Fleet access (refused: %s)', async refused => {
    const calls = service(() => [404, {error: 'not-found'}], 'org', refused);
    await prove();
    expect(calls.some(c => c.u.endsWith('/auth/session'))).toBe(true);
    expect(state()).toBe(refused ? 'denied' : 'ready');
  });

  test('missing invite endpoint never registers a people-only guest', async () => {
    const calls = service(() => [404, {error: 'not-found'}]);
    await prove();
    expect(calls.some(c => c.u.endsWith('/auth/session'))).toBe(false);
    expect(state()).toBe('unavailable');
  });

  test('sends a code to a new address, then offers Create account first with the Terms, and Just open', async () => {
    const calls = service(() => [200, {choose: true, email: 'dan@client.com'}]);
    await prove();
    expect(calls.find((c) => c.u.endsWith('/otp')).body.create_user).toBe(true);
    expect(state()).toBe('choose');
    const buttons = [...document.querySelectorAll('main button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Create account and open', 'Just open the file']);
    const legal = document.querySelector('.share-choice .sign-in-legal');
    expect(legal.textContent).toMatch(/agree to the Terms and Privacy policy/);
    expect([...legal.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/terms', '/privacy']);
  });

  test('Create account and open sends the Terms shown, signs in, and opens the file', async () => {
    const calls = service((b) => b.as === 'account' ? [201, {token: 'nk_x', account: {email: 'dan@client.com'}}] : [200, {choose: true, email: 'dan@client.com'}]);
    await prove();
    document.querySelector('main button').click();
    await settle();
    expect(calls.find((c) => c.body?.as === 'account').body.terms).toBe(TERMS_SHOWN);
    expect(state()).toBe('ready');
    button('View on the web').click();
    await settle();
    expect(document.querySelector('iframe')).not.toBeNull();
  });

  test('Just open the file opens it without an account', async () => {
    const calls = service((b) => b.as === 'guest' ? [200, {blob: vector.blob}] : [200, {choose: true, email: 'dan@client.com'}]);
    await prove();
    document.querySelectorAll('main button')[1].click();
    await settle();
    expect(calls.find((c) => c.body?.as === 'guest').body.terms).toBeUndefined();
    expect(state()).toBe('ready');
    button('View on the web').click();
    await settle();
    expect(document.querySelector('iframe')).not.toBeNull();
  });

  test('an address the file was not shared with is told so', async () => {
    service(() => [403, {error: 'no-access'}]);
    await prove();
    expect(state()).toBe('denied');
  });

  test('the Terms and Privacy versions shown are the ones published', () => {
    const version = (page) => /Version (\d{4}-\d{2}-\d{2})/.exec(read(page))[1];
    expect(TERMS_SHOWN).toBe(version('./terms.html') + '_' + version('./privacy.html'));
    // The phone apps show the same ones when someone makes an account from an invite.
    expect(read('../ios/Protocol/Sources/NekkoKit/LibrarySharing.swift')).toContain(`shown = "${TERMS_SHOWN}"`);
    expect(read('../android/protocol/src/main/kotlin/com/nekko/protocol/LibrarySharing.kt')).toContain(`SHOWN = "${TERMS_SHOWN}"`);
  });
});

describe('what a chat app shows for the link', () => {
  test('is one card for every file, naming nothing about it', () => {
    const html = read('./share.html');
    const meta = (p) => new RegExp(`<meta property="${p}" content="([^"]+)"`).exec(html)?.[1];
    expect(meta('og:title')).toBe('Someone shared a file with you');
    const image = new URL(meta('og:image'));
    expect(image.origin).toBe('https://nekkoagent.com');
    expect(readFileSync(new URL('.' + image.pathname, import.meta.url)).length).toBeGreaterThan(10_000);
  });
});

describe('a file people are editing now', () => {
  const dana = {id: '1', person: 'a', name: 'Dana', role: 'editor'};
  const sam = {id: '2', person: 'b', name: 'Sam', role: 'editor'};
  const draw = (text, cursors) => {
    const box = document.createElement('pre');
    box.append(drawn(document, text, cursors.map((c) => ({at: Date.now(), ...c})), ['a', 'b']));
    return box;
  };
  test('carets stand in their places and a selection is marked, whichever way it was made', () => {
    const box = draw('one two three', [{peer: dana, anchor: 7, head: 4}, {peer: sam, anchor: 13, head: 13}]);
    expect(box.querySelector('mark').textContent).toBe('two');
    const [first, second] = box.querySelectorAll('.live-caret');
    expect(first.previousSibling.textContent).toBe('one ');
    expect(second.nextSibling).toBeNull();
    expect(first.style.getPropertyValue('--who')).not.toBe(second.style.getPropertyValue('--who'));
    for (const caret of [first, second]) caret.remove();
    expect(box.textContent).toBe('one two three');
  });
  test('markup, in the text or in a name, is only ever text', () => {
    const box = draw('<img src=x>', [{peer: {...dana, name: '<b>Dana</b>'}, anchor: 0, head: 99}]);
    expect(box.querySelector('img, b')).toBeNull();
    expect(box.querySelector('.live-caret span').textContent).toBe('<b>Dana</b>');
  });
  test('shows the words as they come, hands Download the same ones, and leaves with the page', async () => {
    let room;
    class LiveShare {
      constructor(o) { room = this; Object.assign(this, {o, me: 'me', status: 'joining', text: o.text, peers: [], cursors: [], leave: vi.fn()}); }
    }
    const view = document.querySelector('main');
    const pre = document.createElement('pre');
    pre.textContent = 'saved';
    view.append(pre);
    const file = {bytes: new TextEncoder().encode('saved')};
    vi.stubGlobal('requestAnimationFrame', (f) => { f(); return 1; });
    await startLive(view, pre, {id: ID, key: vector.key}, file, async () => ({LiveShare, LiveRefused: Error}));
    expect(view.querySelector('.live-chip').hidden).toBe(true);
    Object.assign(room, {status: 'live', text: 'saved and more', peers: [{id: 'me', person: 'z', name: 'Guest', role: 'viewer'}, dana]});
    room.o.on();
    expect(pre.textContent).toBe('saved and more');
    expect(new TextDecoder().decode(file.bytes)).toBe('saved and more');
    expect(view.querySelector('.live-chip').textContent).toBe('Live with Dana');
    view.remove();
    room.o.on();
    expect(room.leave).toHaveBeenCalled();
  });
});

describe('what the site sends with it', () => {
  const site = JSON.parse(read('../../vercel.json'));
  const csp = (source) => site.headers.find((h) => h.source === source).headers.find((h) => h.key === 'Content-Security-Policy').value;
  test('the frame has an origin of its own and no network', () => {
    const frame = csp('/share-frame');
    expect(frame).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(frame).not.toMatch(/allow-same-origin|https?:|connect-src/);
  });
  test('no other site can frame a page, and only the share frame is left to its own policy', () => {
    const sent = (path) => Object.fromEntries(site.headers.filter((h) => new RegExp(`^${h.source}$`).test(path)).flatMap((h) => h.headers.map((x) => [x.key, x.value])));
    for (const path of ['/', '/docs/plugins', '/pricing', '/open', '/auth/openrouter']) expect(sent(path)['X-Frame-Options'], path).toBe('SAMEORIGIN');
    for (const path of ['/account', '/admin', '/console', '/s/x']) expect(sent(path)['X-Frame-Options'], path).toBe('DENY');
    expect(sent('/share-frame')['X-Frame-Options']).toBeUndefined();
    for (const path of ['/', '/share-frame', '/site.js']) expect(sent(path)['X-Content-Type-Options'], path).toBe('nosniff');
    for (const path of ['/account', '/admin']) expect(sent(path)['Content-Security-Policy']).toContain("base-uri 'none'");
  });
  test('the page around it runs only our scripts and frames only our site', () => {
    expect(csp('/s/(.*)')).toBe(csp('/share'));
    expect(csp('/share')).toMatch(/script-src 'self';/);
    expect(csp('/share')).toMatch(/frame-src 'self'/);
    expect(site.rewrites).toContainEqual({source: '/s/:id', destination: '/share'});
  });
});
