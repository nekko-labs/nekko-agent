import { expect, it } from 'vitest';
import { budgetAlerts } from './budgetAlerts.js';

it('remembers thresholds across restarts, not profiles, scopes or months', () => {
  const data = new Map<string, string>();
  const restart = () => budgetAlerts(() => ({ getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } }));
  expect(restart()('home', '2026-12', 'all', 80)).toBe(true);
  expect(restart()('home', '2026-12', 'all', 80)).toBe(false);
  expect(restart()('home', '2026-12', 'all', 100)).toBe(true);
  expect(restart()('home', '2026-12', 'all', 80)).toBe(false);
  expect(restart()('work', '2026-12', 'all', 80)).toBe(true);
  expect(restart()('home', '2026-12', 'openrouter', 80)).toBe(true);
  expect(restart()('home', '2027-01', 'all', 80)).toBe(true);
});

it('keeps alerts usable without browser storage', () => {
  const alert = budgetAlerts(() => { throw new Error('disabled'); });
  expect(alert('home', '2026-12', 'all', 100)).toBe(true);
  expect(alert('home', '2026-12', 'all', 100)).toBe(false);
});
