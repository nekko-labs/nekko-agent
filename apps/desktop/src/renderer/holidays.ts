/**
 * Nekko's greeting on a holiday: one line for the day, in place of the usual question on a new chat.
 * The phones carry the same days (Holiday.swift, Holiday.kt); `holidays.test.ts` fails if they differ.
 * Dates are the device's own. Nothing is fetched.
 */
import { msg } from './texts.js';

export type Holiday =
  | 'newYear' | 'lunarNewYear' | 'eid' | 'diwali' | 'hanukkah' | 'valentines' | 'catDay'
  | 'easter' | 'halloween' | 'thanksgiving' | 'christmas' | 'newYearsEve';

/** Short enough for one line beside him on a phone. */
export const HOLIDAY_GREETINGS: Record<Holiday, string> = {
  newYear: msg('Happy New Year! What’s first?'),
  lunarNewYear: msg('Happy Lunar New Year!'),
  eid: msg('Eid Mubarak!'),
  diwali: msg('Happy Diwali! Let’s light up an idea.'),
  hanukkah: msg('Happy Hanukkah!'),
  valentines: msg('Happy Valentine’s Day!'),
  catDay: msg('It’s Cat Day! My favorite.'),
  easter: msg('Happy Easter! What shall we hatch?'),
  halloween: msg('Happy Halloween! Trick or task?'),
  thanksgiving: msg('Happy Thanksgiving! Glad you’re here.'),
  christmas: msg('Merry Christmas!'),
  newYearsEve: msg('Last day of the year! One more idea?'),
};

/**
 * Days that follow another calendar, from published tables: the system calendars are a day off for some
 * (ICU puts Lunar New Year 2027 on February 7). Hanukkah is its first full day, or the second when the
 * first is Christmas. shortcut: ends in 2033, where published Diwali dates stop agreeing; add years then.
 */
export const MOVING_HOLIDAYS: Partial<Record<Holiday, readonly string[]>> = {
  lunarNewYear: ['2027-02-06', '2028-01-26', '2029-02-13', '2030-02-03', '2031-01-23', '2032-02-11', '2033-01-31'],
  eid: ['2027-03-09', '2028-02-26', '2029-02-14', '2030-02-04', '2031-01-24', '2032-01-14', '2033-01-03', '2033-12-23'],
  diwali: ['2027-10-29', '2028-10-17', '2029-11-05', '2030-10-26', '2031-11-14', '2032-11-02', '2033-10-22'],
  hanukkah: ['2027-12-26', '2028-12-13', '2029-12-02', '2030-12-21', '2031-12-10', '2032-11-28', '2033-12-17'],
};

/** Western Easter Sunday as [month, day] (the anonymous Gregorian computus). */
export function easter(year: number): [number, number] {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return [Math.floor(n / 31), (n % 31) + 1];
}

const deviceRegion = (): string | undefined => {
  try { return new Intl.Locale(navigator.language).region; } catch { return undefined; }
};

/** The holiday on a local date. `region` is the device's ISO country: some days are only kept in some places. */
export function holidayOn(date: Date, region: string | undefined = deviceRegion()): Holiday | undefined {
  const year = date.getFullYear(), month = date.getMonth() + 1, day = date.getDate();
  const is = (m: number, d: number) => month === m && day === d;
  // Oshogatsu lasts three days in Japan.
  if (month === 1 && day <= (region === 'JP' ? 3 : 1)) return 'newYear';
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  for (const [id, days] of Object.entries(MOVING_HOLIDAYS)) if (days.includes(iso)) return id as Holiday;
  if (is(2, 14)) return 'valentines';
  // International Cat Day, and Japan's own (2/22 reads "nyan nyan nyan").
  if (is(8, 8) || (region === 'JP' && is(2, 22))) return 'catDay';
  if (is(...easter(year))) return 'easter';
  if (is(10, 31)) return 'halloween';
  // The fourth Thursday of November in the US, the second Monday of October in Canada.
  const week = Math.ceil(day / 7), weekday = date.getDay();
  if (region === 'US' && month === 11 && weekday === 4 && week === 4) return 'thanksgiving';
  if (region === 'CA' && month === 10 && weekday === 1 && week === 2) return 'thanksgiving';
  if (is(12, 24) || is(12, 25)) return 'christmas';
  if (is(12, 31)) return 'newYearsEve';
  return undefined;
}
