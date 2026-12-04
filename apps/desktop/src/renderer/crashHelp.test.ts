import { describe, expect, it, vi } from 'vitest';

vi.mock('./store.js', () => ({ useStore: { getState: () => ({}) } }));
vi.mock('./displays.js', () => ({ isScreenWindow: false }));
vi.mock('./components/FeedbackSheet.js', () => ({ openFeedback: () => {} }));

import { OFFER_EVERY_MS, claimOffer, crashSummary } from './crashHelp.js';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

describe('offering help after an engine crash', () => {
  it('offers at most once an hour, across windows sharing storage', () => {
    const store = memory();
    expect(claimOffer(1_000, store)).toBe(true);
    expect(claimOffer(1_000 + OFFER_EVERY_MS - 1, store)).toBe(false);
    expect(claimOffer(1_000 + OFFER_EVERY_MS, store)).toBe(true);
  });

  it('names the exit in the summary it fills in', () => {
    expect(crashSummary('0xC0000409')).toBe("Nekko's engine stopped unexpectedly (0xC0000409)");
  });
});
