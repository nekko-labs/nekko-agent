import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BEANIE_COLOURS, BEANIE_ROWS, HOLLY_ROWS } from './SeasonalHat.js';

const repo = new URL('../../../../../', import.meta.url);
const phones = {
  iPhone: 'apps/ios/App/Views/SeasonalDecoration.swift',
  Android: 'apps/android/app/src/main/java/com/nekko/android/ui/theme/SeasonalDecoration.kt',
};

describe("Winter's beanie", () => {
  it('is a full grid that stops above his eyes (y=14)', () => {
    expect(BEANIE_ROWS).toHaveLength(25); // y -11 to 13
    for (const row of BEANIE_ROWS) expect(row).toHaveLength(33);
    for (const key of [...BEANIE_ROWS, ...HOLLY_ROWS].join('')) expect('.FN' + Object.keys(BEANIE_COLOURS).join('')).toContain(key);
  });

  it.each(Object.entries(phones))('is the same drawing on %s', (_, file) => {
    const source = readFileSync(new URL(file, repo), 'utf8');
    const rows = [...source.matchAll(/^\s*"([.a-zA-Z]{9}|[.a-zA-Z]{33})",$/gm)].map((m) => m[1]);
    expect(rows).toEqual([...BEANIE_ROWS, ...HOLLY_ROWS]);
    for (const [key, hex] of Object.entries(BEANIE_COLOURS)) {
      expect(source).toMatch(new RegExp(`["']${key}["'](?::| to) .*0x(?:FF)?${hex.slice(1)}`, 'i'));
    }
  });
});
