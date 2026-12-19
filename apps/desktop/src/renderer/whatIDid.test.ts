import { describe, expect, it } from 'vitest';
import type { AutomationTask } from '@nekko-agent/shared';
import { findWhatIDid, latestSummary, periodOf, summaryFileName, systemPurpose, whatIDidPrompt, whatIDidTask } from './whatIDid.js';

describe('whatIDid', () => {
  it('makes one recurring digest task per period', () => {
    const week = whatIDidTask('week');
    expect(week).toMatchObject({ title: 'What I did this week', kind: 'recurring', intervalMs: 604_800_000, digestMs: 604_800_000, system: 'whatIDid.week' });
    expect(periodOf(week)).toBe('week');
    expect(periodOf({ system: 'whatIDid.decade' })).toBeUndefined();
    expect(periodOf({})).toBeUndefined();
    expect(whatIDidPrompt('year')).toContain('the last 365 days');
    expect(whatIDidPrompt('day')).not.toContain('—');
  });

  it('finds the newest task for a period', () => {
    const t = (id: string, system: string | undefined, createdAt: number) => ({ id, system, createdAt }) as AutomationTask;
    expect(findWhatIDid([t('a', 'whatIDid.day', 1), t('b', 'whatIDid.day', 5), t('c', 'whatIDid.week', 9), t('d', undefined, 9)], 'day')?.id).toBe('b');
    expect(findWhatIDid([], 'day')).toBeUndefined();
  });

  it('reads the last reply with text as the summary', () => {
    const messages = [
      { id: '1', role: 'user', content: 'go', createdAt: 1 },
      { id: '2', role: 'assistant', content: ' Done. ', createdAt: 2 },
      { id: '3', role: 'assistant', content: '  ', createdAt: 3 },
    ] as never;
    expect(latestSummary({ messages })).toEqual({ text: 'Done.', at: 2 });
    expect(latestSummary(null)).toBeUndefined();
  });

  it('names what each system automation does and its saved file', () => {
    expect(systemPurpose({ system: 'whatIDid.month' })).toBe('Writes What I did for the last 30 days from your chats, every 30 days. Shown in Next up.');
    expect(systemPurpose({ system: 'other' })).toBe('Set up by Nekko Agent.');
    expect(summaryFileName('day', new Date(2026, 11, 19, 9).getTime())).toBe('what-i-did-today-2026-12-19.md');
  });
});
