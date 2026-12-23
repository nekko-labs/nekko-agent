// @vitest-environment jsdom
/** nekkoagent.com/s/<id>#k=<key>: what the page opens, and what it says when it can't. */
import {readFileSync} from 'node:fs';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {TERMS_SHOWN, appLink, handOff, linkParts, openSealed, pace, run} from './share.js';
import {useToken} from './account/session.js';
import {startReview} from './review.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const vector = JSON.parse(read('../../scripts/fixtures/share-v1-vector.json'));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const at = {pathname: '/s/' + ID, hash: '#k=' + vector.key};
const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), {status}));
const state = () => document.querySelector('[data-share-state]')?.dataset.shareState;

beforeEach(() => {
  useToken('');
  Object.assign(pace, {step: 0, leave: 0, appWait: 0, frameWait: 0});
  document.body.innerHTML = '<span data-share-name></span><button data-share-download hidden></button><button data-share-app hidden></button><main data-share></main>';
});
const button = (name) => [...document.querySelectorAll('main button')].find((b) => b.textContent === name);
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r)); };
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
    await new Promise((r) => setTimeout(r));
    expect(state()).toBe('sign-in');
    expect(document.querySelector('h1').textContent).toBe('Enter your email to proceed');
    expect(document.querySelector('.provider-btn')).toBeNull();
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
      calls.push({u, body});
      if (u.includes('/auth/config')) return new Response(JSON.stringify({supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon', codeLength}));
      if (u.endsWith('/auth/v1/otp')) return new Response('{}');
      if (u.endsWith('/auth/v1/verify')) return new Response(JSON.stringify({access_token: 'jwt'}));
      if (u.endsWith('/auth/session')) return new Response(JSON.stringify({token: 'nk_fleet'}));
      if (refused && init.headers?.Authorization) return new Response('{}', {status: 403});
      if (u.endsWith('/open')) { const [status, answer] = open(body); return new Response(JSON.stringify(answer), {status}); }
      return init.headers?.Authorization ? new Response(JSON.stringify({blob: vector.blob})) : new Response(JSON.stringify({error: 'sign-in', access}), {status: 401});
    });
    vi.stubGlobal('fetch', fetched);
    return calls;
  }
  const tick = () => new Promise((r) => setTimeout(r));
  async function prove() {
    await run(document, at);
    await tick();
    const submit = async (name, value) => {
      const input = document.querySelector(`input[name=${name}]`);
      input.value = value;
      input.form.requestSubmit();
      for (let i = 0; i < 5; i++) await tick();
    };
    await submit('email', 'dan@client.com');
    await submit('code', '123456');
  }

  test.each(['Open only', 'Open and keep me posted', 'implicit', 'unchecked'])('public guest: %s', async choice => {
    const calls = service(() => [200, {blob: vector.blob}], 'link');
    await run(document, at);
    expect(document.querySelectorAll('.guest-points li')).toHaveLength(3);
    const updates = document.querySelector('[name=updates]');
    expect(updates.checked).toBe(true);
    if (choice === 'unchecked') updates.click();
    document.querySelector('[name=name]').value = 'Alex';
    document.querySelector('[name=email]').value = 'alex@example.com';
    button('Send code').click();
    await settle();
    const code = document.querySelector('[name=code]');
    code.value = '123456';
    if (choice === 'unchecked') expect(button('Open and keep me posted')).toBeUndefined();
    if (choice === 'implicit') code.form.requestSubmit();
    else button(choice === 'unchecked' ? 'Verify code' : choice).click();
    await settle();
    const {body} = calls.find(c => c.u.endsWith('/open'));
    expect(body.updates).toBe(choice === 'Open and keep me posted');
    expect(body.consent).toBe(body.updates ? 'guest-updates-v1' : undefined);
  });

  test('guest form: lines stagger in, the pressed button is busy, a refusal shakes and clears on the next edit', async () => {
    service(() => [200, {blob: vector.blob}], 'link');
    let release;
    const fetched = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, init) => String(url).endsWith('/auth/v1/otp')
      ? new Promise((r) => { release = () => r(new Response('{}', {status: 429})); })
      : fetched(url, init)));
    await run(document, at);
    const order = [...document.querySelectorAll('.stagger')].map((n) => n.style.getPropertyValue('--i'));
    expect(order).toEqual(order.map((_, i) => String(i)));
    expect(document.querySelectorAll('.guest-points li.stagger')).toHaveLength(3);
    const form = document.querySelector('[name=name]').form;
    // The browser refusing an empty name shakes that field's label.
    document.querySelector('[name=name]').dispatchEvent(new Event('invalid'));
    expect(document.querySelector('[name=name]').closest('label').dataset.shake).toBe('');
    document.querySelector('[name=name]').value = 'Alex';
    document.querySelector('[name=email]').value = 'alex@example.com';
    button('Send code').click();
    await settle();
    expect(form.dataset.busy).toBe('');
    expect(button('Send code').dataset.busy).toBe('');
    release();
    await settle();
    expect(form.dataset.busy).toBeUndefined();
    expect(button('Send code').dataset.busy).toBeUndefined();
    expect(form.querySelector('.feedback').textContent).toMatch(/Could not send a code/);
    expect(form.dataset.error).toBe('');
    expect(form.dataset.shake).toBe('');
    document.querySelector('[name=email]').dispatchEvent(new Event('input', {bubbles: true}));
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
      for (let i = 0; i < 5; i++) await tick();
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
    await tick();
    const code = document.querySelector('input[autocomplete=one-time-code]');
    code.value = '1234-5678';
    code.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.code-digit')).toHaveLength(8);
    expect(code.parentNode.textContent).toBe('1234-5678');
    code.form.requestSubmit();
    await tick();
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
    for (let i = 0; i < 6; i++) await tick();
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
    for (let i = 0; i < 6; i++) await tick();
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

describe('what the site sends with it', () => {
  const site = JSON.parse(read('../../vercel.json'));
  const csp = (source) => site.headers.find((h) => h.source === source).headers.find((h) => h.key === 'Content-Security-Policy').value;
  test('the frame has an origin of its own and no network', () => {
    const frame = csp('/share-frame');
    expect(frame).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(frame).not.toMatch(/allow-same-origin|https?:|connect-src/);
  });
  test('the page around it runs only our scripts and frames only our site', () => {
    expect(csp('/s/(.*)')).toBe(csp('/share'));
    expect(csp('/share')).toMatch(/script-src 'self';/);
    expect(csp('/share')).toMatch(/frame-src 'self'/);
    expect(site.rewrites).toContainEqual({source: '/s/:id', destination: '/share'});
  });
});
