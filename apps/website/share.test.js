// @vitest-environment jsdom
/** nekkoagent.com/s/<id>#k=<key>: what the page opens, and what it says when it can't. */
import {readFileSync} from 'node:fs';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {linkParts, openSealed, run} from './share.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const vector = JSON.parse(read('../../scripts/fixtures/share-v1-vector.json'));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const at = {pathname: '/s/' + ID, hash: '#k=' + vector.key};
const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), {status}));
const state = () => document.querySelector('[data-share-state]')?.dataset.shareState;

beforeEach(() => {
  document.body.innerHTML = '<span data-share-name></span><button data-share-download hidden></button><main data-share></main>';
});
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
  test('shows a page only in the sandboxed frame, and never sends the key', async () => {
    const fetched = answer(200, {blob: vector.blob});
    vi.stubGlobal('fetch', fetched);
    await run(document, at);
    const frame = document.querySelector('iframe');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBe('/share-frame');
    expect(document.querySelector('main h1')).toBeNull();
    expect(document.querySelector('[data-share-name]').textContent).toBe('checkout-design.html');
    expect(document.querySelector('[data-share-download]').hidden).toBe(false);
    expect(JSON.stringify(fetched.mock.calls)).not.toContain(vector.key);
  });
  test('asks a visitor to sign in, by email code only, when the file is for some people', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url).includes('/auth/config')
      ? new Response(JSON.stringify({supabaseUrl: 'https://x.supabase.co', providers: [{id: 'google', name: 'Google'}]}))
      : new Response(JSON.stringify({error: 'sign-in'}), {status: 401})));
    await run(document, at);
    await new Promise((r) => setTimeout(r));
    expect(state()).toBe('sign-in');
    expect(document.querySelector('h1').textContent).toBe('Sign in to open this file');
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
