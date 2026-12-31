import { expect, it } from 'vitest';
import { startWords } from './automationProposal.js';

const words = (cron: string) => startWords({ id: 't', kind: 'schedule', cron } as never).replace(/\s/g, ' ');

it('says days that follow each other as a range, Monday first', () => {
  expect(words('0 9 * * 1,2,3,4,5,6')).toBe('Monday to Saturday at 9:00 AM');
  expect(words('0 9 * * 0,5,6')).toBe('Friday to Sunday at 9:00 AM');
  expect(words('0 9 * * 0,1,2,3,4,5,6')).toBe('Every day at 9:00 AM');
  expect(words('0 9 * * 1,3')).toBe('Monday and Wednesday at 9:00 AM');
  expect(words('0 9 * * 0,6')).toBe('Saturday and Sunday at 9:00 AM');
  expect(words('0 9 * * 1-5')).toBe('Monday to Friday at 9:00 AM');
});
