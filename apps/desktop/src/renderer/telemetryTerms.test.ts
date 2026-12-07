import { describe, expect, it, vi } from 'vitest';

vi.mock('./store.js', () => ({ useStore: { getState: () => ({}), subscribe: () => () => {} } }));
vi.mock('./displays.js', () => ({ isScreenWindow: false }));
vi.mock('./settingsIndex.js', () => ({ openSettingsGroup: () => {} }));

import { REMIND_EVERY_MS, claimReminder } from './telemetryTerms.js';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

describe('reminding people on older report terms', () => {
  it('reminds at most once a week', () => {
    const store = memory();
    expect(claimReminder(5, store)).toBe(true);
    expect(claimReminder(5 + REMIND_EVERY_MS - 1, store)).toBe(false);
    expect(claimReminder(5 + REMIND_EVERY_MS, store)).toBe(true);
  });
});
