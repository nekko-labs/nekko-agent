import { describe, expect, it } from 'vitest';
import cases from './complex-prompt.cases.json' with { type: 'json' };
import words from './complex-prompt.json' with { type: 'json' };
import { isComplexPrompt, pickAcrossProviders } from './model-select.js';

// The daemon runs the same cases (crates/nekko-messaging/src/auto.rs).
describe('what reads as real work, in every language', () => {
  it.each(cases.complex)('complex: %s', (prompt) => expect(isComplexPrompt(prompt)).toBe(true));
  it.each(cases.quick)('quick: %s', (prompt) => expect(isComplexPrompt(prompt)).toBe(false));

  it('covers the app\'s languages and Italian', () => {
    expect([...Object.keys(words.words), ...Object.keys(words.anywhere)].sort()).toEqual(['de', 'en', 'es', 'fr', 'it', 'ja', 'pt', 'zh']);
  });

  it('sends the same request to the same model whatever language it is in', () => {
    const models = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'].map((id) => ({ id, name: id, providerId: 'p' }));
    const pick = (prompt: string) => pickAcrossProviders([{ providerId: 'p', providerLabel: 'Claude', models, subscriptionKey: 'k' }], prompt, { homeProviderId: 'p', switchOnCapacity: true, strategy: 'balanced' })?.modelId;
    expect(pick('Implementa il nuovo provider e rifattorizza il codice')).toBe('claude-sonnet-5-6');
    expect(pick('Implement the new provider and refactor the code')).toBe('claude-sonnet-5-6');
    expect(pick('Ok, grazie')).toBe('claude-haiku-5-5');
  });
});
