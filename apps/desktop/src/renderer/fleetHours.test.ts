import { expect, it } from 'vitest';
import { minutes, withinHours, type Hours } from './fleetHours.js';

// 2026-12-25 is a Friday (5).
const at = (day: number, time: string) => { const [h, m] = time.split(':').map(Number); return new Date(2026, 11, day, h, m); };
const weekdays: Hours = { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' };
const nights: Hours = { days: [5], from: '18:00', to: '08:00' };

it('takes work always without hours, and never with hours it cannot read', () => {
  expect(withinHours(undefined)).toBe(true);
  expect(withinHours({ ...weekdays, from: 'soon' }, at(25, '12:00'))).toBe(false);
  expect(minutes('24:00')).toBeNull();
});
it('starts on the minute and stops on the minute, on the chosen days', () => {
  expect(withinHours(weekdays, at(25, '08:59'))).toBe(false);
  expect(withinHours(weekdays, at(25, '09:00'))).toBe(true);
  expect(withinHours(weekdays, at(25, '17:00'))).toBe(false);
  expect(withinHours(weekdays, at(26, '12:00'))).toBe(false);
});
it('runs overnight into the next morning, and only for the night it started', () => {
  expect(withinHours(nights, at(25, '19:00'))).toBe(true);
  expect(withinHours(nights, at(26, '07:59'))).toBe(true);
  expect(withinHours(nights, at(26, '08:00'))).toBe(false);
  expect(withinHours(nights, at(25, '07:00'))).toBe(false);
  expect(withinHours(nights, at(26, '19:00'))).toBe(false);
});
it('takes work all day when both times are the same', () => {
  const all: Hours = { days: [5], from: '08:00', to: '08:00' };
  expect(withinHours(all, at(25, '20:00'))).toBe(true);
  expect(withinHours(all, at(26, '03:00'))).toBe(true);
  expect(withinHours(all, at(26, '12:00'))).toBe(false);
});
