import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseSharedLink } from './artifactLinks.js';
import { openSealed } from './shareCrypto.js';
import { openShared, problemOf, refreshSharedCopy, SharedLinkError, type OpenSharedDeps } from './sharedLinkOpen.js';

const vector = JSON.parse(readFileSync(new URL('../../../../scripts/fixtures/share-v1-vector.json', import.meta.url), 'utf8'));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const link = { id: ID, key: vector.key as string };

function deps(over: Partial<OpenSharedDeps> = {}) {
  const steps: Array<[string, string | undefined, boolean | undefined]> = [];
  const d: OpenSharedDeps = {
    owned: () => null,
    fetchSealed: vi.fn(async () => ({ blob: vector.blob as string, revision: 4 })),
    unlock: openSealed,
    keep: vi.fn(async (id: string, name: string) => `/data/shared-with-you/${id}/${name}`),
    step: (stage, name, own) => { steps.push([stage, name, own]); },
    ...over,
  };
  return { d, steps };
}
it('redeems a verified ticket and falls back to normal access on expiry', async () => {
  const ticket = 'a'.repeat(43);
  const redeem = vi.fn().mockResolvedValueOnce({ blob: vector.blob }).mockRejectedValueOnce(new Error('expired'));
  const { d } = deps({ redeem });
  await openShared({ ...link, ticket }, d);
  expect(redeem).toHaveBeenCalledWith(ID, ticket);
  expect(d.fetchSealed).not.toHaveBeenCalled();
  await openShared({ ...link, ticket }, d);
  expect(d.fetchSealed).toHaveBeenCalledWith(ID);
});
const problem = (p: Promise<unknown>) => p.then(() => 'opened', (e) => (e instanceof SharedLinkError ? e.problem : 'other'));

describe('the link the share page hands over (#4720)', () => {
  it('is the id and the key, and nothing else', () => {
    expect(parseSharedLink(`nekko-agent://library/shared?id=${ID}&k=${vector.key}`)).toEqual(link);
    for (const url of [
      `nekko-agent://library/shared?id=${ID}`,
      `nekko-agent://library/shared?id=short&k=${vector.key}`,
      `nekko-agent://library/shared?id=${ID}&k=${vector.key}x`,
      `nekko-agent://library/open?id=${ID}&k=${vector.key}`,
      `https://nekkoagent.com/library/shared?id=${ID}&k=${vector.key}`,
      'not a url',
    ]) expect(parseSharedLink(url)).toBeNull();
  });
});

describe('opening it', () => {
  it('fetches, unlocks here, keeps the copy and opens it, in that order', async () => {
    const { d, steps } = deps();
    expect(await openShared(link, d)).toBe(`/data/shared-with-you/${ID}/${vector.name}`);
    expect(steps).toEqual([['download', undefined, undefined], ['unlock', undefined, undefined], ['open', vector.name, undefined]]);
    expect(d.fetchSealed).toHaveBeenCalledWith(ID);
    expect(new TextDecoder().decode((d.keep as ReturnType<typeof vi.fn>).mock.calls[0][2])).toBe(vector.text);
    // The key and the version are kept beside the copy, for Library's Shared with you (#4728).
    expect((d.keep as ReturnType<typeof vi.fn>).mock.calls[0][3]).toMatchObject({ role: 'viewer', sent: expect.any(String), key: link.key, revision: 4 });
  });

  it('opens your own file when this computer shared it, fetching nothing', async () => {
    const { d, steps } = deps({ owned: (id) => (id === ID ? 'C:\\Users\\me\\nekko-designs\\checkout-design.html' : null) });
    expect(await openShared(link, d)).toBe('C:\\Users\\me\\nekko-designs\\checkout-design.html');
    expect(steps).toEqual([['open', 'checkout-design.html', true]]);
    expect(d.fetchSealed).not.toHaveBeenCalled();
  });

  it('says what each of Nekko Cloud’s answers means', async () => {
    const fails = (message: string) => deps({ fetchSealed: async () => { throw new Error(message); } }).d;
    expect(parseSharedLink(`nekko-agent://library/shared?id=${ID}&k=${vector.key}&ticket=${'a'.repeat(43)}`)?.ticket).toBe('a'.repeat(43));
    expect(await problem(openShared(link, fails('guest-verification-required')))).toBe('guest');
    expect(await problem(openShared(link, fails('Sign in to Nekko Cloud first.')))).toBe('sign-in');
    expect(await problem(openShared(link, fails('You\'re signed out of Nekko Cloud. Sign in again.')))).toBe('sign-in');
    expect(await problem(openShared(link, fails('no-access')))).toBe('denied');
    expect(await problem(openShared(link, fails('no-longer-shared')))).toBe('gone');
    expect(await problem(openShared(link, fails('not-found')))).toBe('gone');
    expect(await problem(openShared(link, fails('Nekko Cloud is busy right now. Try again in a moment.')))).toBe('unavailable');
    expect(problemOf('Too many requests. Try again in a minute.')).toBe('unavailable');
  });

  it('keeps nothing when the key does not fit', async () => {
    const { d } = deps();
    expect(await problem(openShared({ id: ID, key: 'A'.repeat(43) }, d))).toBe('damaged');
    expect(d.keep).not.toHaveBeenCalled();
  });

  it('asks for the desktop app where it can keep no copy', async () => {
    const { d } = deps({ keep: undefined });
    expect(await problem(openShared(link, d))).toBe('desktop-only');
    expect(d.fetchSealed).not.toHaveBeenCalled();
  });
});

describe('a kept copy follows newer versions (#4728)', () => {
  const copy = { id: ID, key: link.key, revision: 4 };

  it('keeps a newer version and says so', async () => {
    const { d } = deps({ fetchSealed: vi.fn(async () => ({ blob: vector.blob as string, revision: 5 })) });
    expect(await refreshSharedCopy(copy, d)).toEqual({ state: 'updated', path: `/data/shared-with-you/${ID}/${vector.name}`, revision: 5 });
    expect((d.keep as ReturnType<typeof vi.fn>).mock.calls[0][3]).toMatchObject({ role: 'viewer', sent: expect.any(String), key: link.key, revision: 5 });
  });

  it('leaves the copy alone when it is the newest', async () => {
    const { d } = deps();
    expect(await refreshSharedCopy(copy, d)).toEqual({ state: 'current' });
    expect(d.keep).not.toHaveBeenCalled();
  });

  it('keeps the last copy when sharing stopped or Nekko Cloud could not be asked', async () => {
    const fails = (message: string) => deps({ fetchSealed: async () => { throw new Error(message); } }).d;
    expect(await refreshSharedCopy(copy, fails('no-longer-shared'))).toEqual({ state: 'gone' });
    expect(await refreshSharedCopy(copy, fails('not-found'))).toEqual({ state: 'gone' });
    expect(await refreshSharedCopy(copy, fails('You’re signed out of Nekko Cloud. Sign in again.'))).toEqual({ state: 'unchecked', problem: 'sign-in' });
    expect(await refreshSharedCopy(copy, fails('Nekko Cloud is busy right now. Try again in a moment.'))).toEqual({ state: 'unchecked', problem: 'unavailable' });
  });

  it('refuses a newer version the key does not open', async () => {
    const { d } = deps({ fetchSealed: vi.fn(async () => ({ blob: (vector.blob as string).slice(0, -4) + 'AAAA', revision: 9 })) });
    expect(await refreshSharedCopy(copy, d)).toEqual({ state: 'unchecked', problem: 'damaged' });
    expect(d.keep).not.toHaveBeenCalled();
  });
});
