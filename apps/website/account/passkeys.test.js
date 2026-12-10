// @vitest-environment jsdom
/**
 * Passkeys in the browser (#4646): the copy per platform, the base64url hand-off to
 * navigator.credentials, and the screens in nekko-designs/web-sign-in-design-v3.html.
 */
import {describe, test, expect, vi, beforeEach, afterEach} from 'vitest';
import {offerCopy, platform, defaultName, addPasskey, signInWithPasskey, cancelled} from './passkeys.js';
import {showOffer, renderReminder, renderSignIn} from './passkey-pages.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130.0 Mobile Safari/537.36';

const fetchMock = vi.fn();
const json = (body, status = 200) => ({ok: status < 400, status, json: async () => body});
const bytes = (...n) => new Uint8Array(n).buffer;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('PublicKeyCredential', function () {});
  history.replaceState(null, '', '/account');
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.replaceChildren(); });

describe('the offer copy', () => {
  const base = "We strongly recommend using a passkey to protect your data against quickly evolving hackers. It's as easy as one button to add, and you can use your ";
  test.each([
    [MAC, 'Touch ID'],
    [IPHONE, 'Face ID'],
    [WIN, 'Windows Hello'],
    [ANDROID, 'fingerprint or face'],
  ])('says the platform\'s own name', (ua, say) => {
    expect(offerCopy(ua)).toBe(base + say + '.');
  });
  test('names the device for a new passkey', () => {
    expect(platform(IPHONE).device).toBe('iPhone');
    expect(defaultName(WIN)).toBe('Passkey on Windows PC');
  });
  test('never uses the em dash', () => {
    for (const ua of [MAC, IPHONE, WIN, ANDROID]) expect(offerCopy(ua)).not.toContain('—');
  });
});

describe('the ceremony', () => {
  test('addPasskey decodes the options, sends the answer as base64url and returns the new passkey', async () => {
    const create = vi.fn(async () => ({
      id: 'abc', rawId: bytes(1, 2, 3), type: 'public-key', getClientExtensionResults: () => ({}),
      response: {clientDataJSON: bytes(251, 255), attestationObject: bytes(4, 5), getTransports: () => ['internal']},
    }));
    vi.stubGlobal('navigator', {...navigator, credentials: {create}});
    fetchMock
      .mockResolvedValueOnce(json({challengeId: 'c1', options: {challenge: 'AQID', rp: {id: 'nekkoagent.com'}, user: {id: 'BAUG', name: 'a@b.co'}, excludeCredentials: [{id: 'AQ', type: 'public-key'}]}}))
      .mockResolvedValueOnce(json({passkey: {id: 'p1', name: 'Passkey on Mac'}}, 201));
    const p = await addPasskey('Passkey on Mac');
    expect(p.id).toBe('p1');
    const opts = create.mock.calls[0][0].publicKey;
    expect([...opts.challenge]).toEqual([1, 2, 3]);
    expect([...opts.user.id]).toEqual([4, 5, 6]);
    expect([...opts.excludeCredentials[0].id]).toEqual([1]);
    const sent = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(sent.challengeId).toBe('c1');
    expect(sent.response.rawId).toBe('AQID');
    expect(sent.response.response.clientDataJSON).toBe('-_8');
    expect(sent.name).toBe('Passkey on Mac');
  });

  test('signInWithPasskey asks the browser for conditional UI only when told to', async () => {
    const get = vi.fn(async () => ({
      id: 'abc', rawId: bytes(1), type: 'public-key', getClientExtensionResults: () => ({}),
      response: {clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: null},
    }));
    vi.stubGlobal('navigator', {...navigator, credentials: {get}});
    fetchMock.mockImplementation(async url => url.endsWith('/options') ? json({challengeId: 'c', options: {challenge: 'AQ'}}) : json({token: 'nk_x', account: {email: 'a@b.co'}}, 201));
    const ctl = new AbortController();
    const out = await signInWithPasskey({conditional: true, signal: ctl.signal});
    expect(out.token).toBe('nk_x');
    expect(get.mock.calls[0][0].mediation).toBe('conditional');
    expect(get.mock.calls[0][0].signal).toBe(ctl.signal);
    await signInWithPasskey();
    expect(get.mock.calls[1][0].mediation).toBeUndefined();
  });

  test('a closed sheet counts as cancelled, a server refusal does not', () => {
    expect(cancelled(Object.assign(new Error(), {name: 'NotAllowedError'}))).toBe(true);
    expect(cancelled(new Error('x'))).toBe(false);
  });
});

describe('the offer screen', () => {
  const fakeCreate = (ok) => {
    const create = vi.fn(async () => {
      if (!ok) throw Object.assign(new Error('cancelled'), {name: 'NotAllowedError'});
      return {id: 'a', rawId: bytes(1), type: 'public-key', getClientExtensionResults: () => ({}), response: {clientDataJSON: bytes(1), attestationObject: bytes(2)}};
    });
    vi.stubGlobal('navigator', {...navigator, userAgent: MAC, credentials: {create}});
  };
  const routes = () => fetchMock.mockImplementation(async url =>
    url.endsWith('/passkeys/options') ? json({challengeId: 'c', options: {challenge: 'AQ', user: {id: 'AQ'}}})
    : url.endsWith('/passkeys/prompt') ? json(null, 204)
    : json({passkey: {id: 'p'}}, 201));

  test('shows the new copy with a key icon and no plate, and Not now moves on', async () => {
    fakeCreate(true); routes();
    const main = document.body.appendChild(document.createElement('main'));
    const done = showOffer(main);
    expect(main.querySelector('h1').textContent).toBe('Add a passkey');
    expect(main.querySelector('.pk-why').textContent).toContain('It\'s as easy as one button to add');
    expect(main.querySelector('.pk-mark svg.gf-icon')).not.toBeNull();
    expect(main.textContent).not.toContain('Recommended');
    [...main.querySelectorAll('button')].find(b => b.textContent === 'Not now').click();
    await done;
    expect(fetchMock.mock.calls.some(c => c[0].endsWith('/passkeys/prompt') && JSON.parse(c[1].body).action === 'offered')).toBe(true);
  });

  test('Create a passkey saves, shows the check, then moves on by itself', async () => {
    vi.useFakeTimers();
    fakeCreate(true); routes();
    const main = document.body.appendChild(document.createElement('main'));
    const done = showOffer(main);
    [...main.querySelectorAll('button')].find(b => b.textContent.includes('Create a passkey')).click();
    await vi.advanceTimersByTimeAsync(10);
    expect(main.querySelector('h1').textContent).toBe('Passkey saved');
    expect(main.querySelector('.pk-why').textContent).toBe('Next time, sign in with your Touch ID.');
    await vi.advanceTimersByTimeAsync(1400);
    await done;
  });

  test('a cancelled sheet is a neutral line and Try again, not an error', async () => {
    fakeCreate(false); routes();
    const main = document.body.appendChild(document.createElement('main'));
    showOffer(main);
    [...main.querySelectorAll('button')].find(b => b.textContent.includes('Create a passkey')).click();
    await vi.waitFor(() => expect(main.querySelector('.feedback')).not.toBeNull());
    expect(main.querySelector('.feedback').textContent).toBe('No passkey was created. You can add one any time in your account.');
    expect([...main.querySelectorAll('button')].map(b => b.textContent)).toContain('Try again');
  });
});

describe('the reminder and the passkey list', () => {
  test('Later puts the reminder off and removes it', async () => {
    fetchMock.mockResolvedValue(json(null, 204));
    const root = document.body.appendChild(document.createElement('div'));
    renderReminder(root, {reminder: true});
    expect(root.querySelector('.pk-nudge').textContent).toContain('We strongly recommend using a passkey');
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Later').click();
    await vi.waitFor(() => expect(root.querySelector('.pk-nudge')).toBeNull());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({action: 'later'});
  });

  test('no reminder when the account does not need one', () => {
    const root = document.createElement('div');
    renderReminder(root, {reminder: false});
    renderReminder(root, null);
    expect(root.children.length).toBe(0);
  });

  test('Remove asks first, in place of the row, and only then removes', async () => {
    vi.useFakeTimers({toFake: ['setTimeout']});
    let removed = false;
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') { removed = true; return json(null, 204); }
      return json({passkeys: removed ? [] : [{id: 'p1', name: "Mika's iPhone", createdAt: '2026-12-03T00:00:00Z', lastUsedAt: null, synced: false}], max: 10, offer: false, reminder: false});
    });
    const root = document.body.appendChild(document.createElement('div'));
    await renderSignIn(root, () => true, 'mika@example.com');
    const text = () => root.textContent;
    expect(text()).toContain("Mika's iPhone");
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Remove').click();
    expect(text()).toContain("Remove Mika's iPhone?");
    expect(text()).toContain('You can still sign in with an email code.');
    expect(root.querySelector('.toast')).toBeNull();
    expect(removed).toBe(false);
    // Cancel puts the row back and removes nothing.
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click();
    expect(text()).toContain('Added');
    expect(removed).toBe(false);
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Remove').click();
    [...root.querySelectorAll('button')].filter(b => b.textContent === 'Remove').at(0).click();
    await vi.waitFor(() => expect(removed).toBe(true));
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(root.textContent).toContain('No passkeys yet'));
  });
});
