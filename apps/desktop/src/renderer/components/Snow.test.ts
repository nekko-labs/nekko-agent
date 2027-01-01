import { describe, expect, it } from 'vitest';
import { dunes, ledgePath } from './Snow.js';

describe('settled snow', () => {
  it('is the same low, uneven surface every time, out to the full width', () => {
    const bank = dunes(1000, 37, 3, 9.5, 130);
    expect(bank).toEqual(dunes(1000, 37, 3, 9.5, 130));
    expect(bank.at(-1)![0]).toBe(1000);
    const heights = bank.map(([, h]) => h);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...heights)).toBeLessThan(24); // the controls behind it stay readable
  });

  it('follows the message box and thins out at both ends', () => {
    const path = ledgePath(700);
    expect(path.startsWith('M9.0 20.0L')).toBe(true);
    expect(path).toContain('L691.0 20.0');
    expect(ledgePath(40)).toBe('');
  });
});
