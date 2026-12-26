import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { settings: { language: 'en' } };
vi.mock('./store.js', () => ({ useStore: { getState: () => state, setState: () => {} } }));

import { formatMonth, formatUsd, providerDisplayName, thresholdText, thresholdToast } from './spendingText.js';
import { loadTexts } from './texts.js';

describe('spending text', () => {
  beforeEach(() => { state.settings.language = 'en'; });

  it('names a provider as people know it', () => {
    expect(providerDisplayName('openai')).toBe('OpenAI');
    expect(providerDisplayName('not-a-provider')).toBe('not-a-provider');
  });

  it('formats money and months in the language in use', () => {
    expect(formatUsd('en', 42)).toBe('$42.00');
    expect(formatUsd('de', 42)).toContain('42,00');
    expect(formatUsd('xx-invalid-language-tag-too-long', 42)).toBe('$42.00');
    expect(formatMonth('en', '2026-12')).toBe('December 2026');
    expect(formatMonth('de', '2026-12')).toBe('Dezember 2026');
    expect(formatMonth('ja', '2026-12')).toContain('12月');
    expect(formatMonth('en', 'nonsense')).toBe('nonsense');
  });

  it('words the 80% and 100% alerts in the language in use, with the name of the provider', async () => {
    expect(thresholdText(80)).toBe('Monthly spending reached the 80% threshold.');
    expect(thresholdToast(null, 100)).toBe('Reached 100% of the monthly spending limit.');
    for (const lang of ['de', 'ja']) { state.settings.language = lang; await loadTexts(lang as 'de'); }
    state.settings.language = 'de';
    expect(thresholdText(80)).toBe('Die Monatsausgaben haben die Schwelle von 80 % erreicht.');
    expect(thresholdToast('openai', 100)).toBe('OpenAI: 100 % des monatlichen Ausgabenlimits erreicht.');
    state.settings.language = 'ja';
    expect(thresholdToast('openai', 80)).toBe('OpenAI: 月間の支出上限の 80% に達しました。');
  });
});
