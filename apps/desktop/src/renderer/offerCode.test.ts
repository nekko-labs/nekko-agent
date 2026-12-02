import { describe, expect, it } from 'vitest';
import { attributeSavedReferral, clearOffer, normalizeOfferCode, offerLinkCode, readOffer, saveOffer } from './offerCode.js';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const DAY = 86_400_000;

describe('offer codes from discount links (#3935)', () => {
  it('reads the code out of a nekko-agent://offer link only', () => {
    expect(offerLinkCode('nekko-agent://offer?code=Card')).toBe('card');
    expect(offerLinkCode('nekko-agent://offer?code=../x')).toBeNull();
    expect(offerLinkCode('nekko-agent://offer')).toBeNull();
    expect(offerLinkCode('nekko-agent://settings')).toBeNull();
    expect(offerLinkCode('https://evil.test/offer?code=card')).toBeNull();
    expect(offerLinkCode('not a url')).toBeNull();
  });

  it('keeps a code for 30 days and then forgets it', () => {
    const s = memory();
    expect(saveOffer(' FOUNDER ', s, 1000)).toBe('founder');
    expect(readOffer(s, 1000 + 29 * DAY)).toBe('founder');
    expect(readOffer(s, 1000 + 31 * DAY)).toBeNull();
    expect(s.m.size).toBe(0);
  });

  it('refuses malformed codes, survives corrupt storage and can forget on request', () => {
    const s = memory();
    expect(saveOffer('no spaces allowed', s)).toBeNull();
    expect(normalizeOfferCode(7)).toBeNull();
    s.setItem('nekko-offer-v1', '{not json');
    expect(readOffer(s)).toBeNull();
    saveOffer('card', s);
    clearOffer(s);
    expect(readOffer(s)).toBeNull();
    expect(readOffer(null)).toBeNull();
  });
});

describe('attribution at sign-up (#3935)', () => {
  it('sends a saved friend invite once signed in, and nothing for a marketing code', async () => {
    const sent: string[] = [];
    const s = memory();
    saveOffer('r-abcd2345', s);
    await attributeSavedReferral(async (c) => { sent.push(c); }, s);
    expect(sent).toEqual(['r-abcd2345']);
    saveOffer('card', s);
    await attributeSavedReferral(async (c) => { sent.push(c); }, s);
    expect(sent).toHaveLength(1);
  });

  it('never fails sign-in when the service refuses', async () => {
    const s = memory();
    saveOffer('r-abcd2345', s);
    await expect(attributeSavedReferral(async () => { throw new Error('404'); }, s)).resolves.toBeUndefined();
  });
});
