import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOLIDAY_GREETINGS, MOVING_HOLIDAYS, easter, holidayOn } from './holidays.js';

const repo = new URL('../../../../', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, repo), 'utf8');
const on = (iso: string, region?: string) => { const [y, m, d] = iso.split('-').map(Number); return holidayOn(new Date(y, m - 1, d, 12), region ?? 'FR'); };

describe('holidays', () => {
  it('knows the fixed days and leaves ordinary ones alone', () => {
    expect(on('2027-01-01')).toBe('newYear');
    expect(on('2027-02-14')).toBe('valentines');
    expect(on('2027-08-08')).toBe('catDay');
    expect(on('2027-10-31')).toBe('halloween');
    expect(on('2027-12-24')).toBe('christmas');
    expect(on('2027-12-25')).toBe('christmas');
    expect(on('2027-12-31')).toBe('newYearsEve');
    for (const day of ['2027-01-04', '2027-06-15', '2027-12-23']) expect(on(day)).toBeUndefined();
  });
  it('keeps regional days to their region', () => {
    expect(on('2027-01-03', 'JP')).toBe('newYear');
    expect(on('2027-01-03')).toBeUndefined();
    expect(on('2027-02-22', 'JP')).toBe('catDay');
    expect(on('2027-02-22')).toBeUndefined();
    expect(on('2027-11-25', 'US')).toBe('thanksgiving');
    expect(on('2028-11-23', 'US')).toBe('thanksgiving');
    expect(on('2027-10-11', 'CA')).toBe('thanksgiving');
    expect(on('2027-11-25')).toBeUndefined();
  });
  it('finds Easter', () => {
    expect(easter(2027)).toEqual([3, 28]);
    expect(easter(2028)).toEqual([4, 16]);
    expect(easter(2029)).toEqual([4, 1]);
    expect(easter(2038)).toEqual([4, 25]);
    expect(on('2027-03-28')).toBe('easter');
  });
  it('shows every moving day, never hidden by another holiday', () => {
    for (const [id, days] of Object.entries(MOVING_HOLIDAYS)) for (const day of days) expect(on(day), day).toBe(id);
  });
  it.each(['apps/ios/App/Platform/Holiday.swift', 'apps/android/app/src/main/java/com/nekko/android/Holiday.kt'])('has the same moving days in %s', (file) => {
    expect(read(file).match(/\d{4}-\d\d-\d\d/g)).toEqual(Object.values(MOVING_HOLIDAYS).flat());
  });
  it('says the same on the phones, translated everywhere', () => {
    const ios = JSON.parse(read('apps/ios/App/Localizable.xcstrings')).strings;
    const android = read('apps/android/app/src/main/res/values/strings_holidays.xml');
    for (const text of Object.values(HOLIDAY_GREETINGS)) {
      expect(Object.keys(ios[text]?.localizations ?? {}).sort(), text).toEqual(['de', 'es', 'fr', 'ja', 'pt', 'zh-Hans']);
      expect(android).toContain(`>${text}<`);
      for (const lang of ['de', 'es', 'fr', 'ja', 'pt', 'zh']) expect(JSON.parse(read(`apps/desktop/src/renderer/locales/${lang}.json`))[text], `${lang}: ${text}`).toBeTruthy();
    }
  });
});
