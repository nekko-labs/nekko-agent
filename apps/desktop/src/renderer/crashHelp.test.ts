import { describe, expect, it, vi } from 'vitest';

vi.mock('./store.js', () => ({ useStore: { getState: () => ({}) } }));
vi.mock('./displays.js', () => ({ isScreenWindow: false }));
vi.mock('./components/FeedbackSheet.js', () => ({ openFeedback: () => {} }));

import { OFFER_EVERY_MS, claimOffer, crashContext, crashDescription, crashSummary, roughDuration } from './crashHelp.js';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

describe('offering help after an engine crash', () => {
  it('offers at most once an hour, across windows sharing storage', () => {
    const store = memory();
    expect(claimOffer(1_000, store)).toBe(true);
    expect(claimOffer(1_000 + OFFER_EVERY_MS - 1, store)).toBe(false);
    expect(claimOffer(1_000 + OFFER_EVERY_MS, store)).toBe(true);
  });

  it('names the exit in the summary it fills in', () => {
    expect(crashSummary('0xC0000409')).toBe("Nekko's engine stopped unexpectedly (0xC0000409)");
  });

  it('writes up what went wrong and the steps it knows, ending on a line for the person', () => {
    const text = crashDescription(
      { exit: '0xC0000409', ranForMs: 12 * 60_000, lastError: 'panicked at crates/nekkod/src/chat.rs:120:9: index out of bounds' },
      { screen: 'Agents', model: 'Qwen3 8B' },
    );
    expect(text).toBe([
      'What went wrong',
      "Nekko's engine stopped on its own after running for 12 minutes, then restarted.",
      'How it stopped: 0xC0000409, a Windows fast-fail: the engine stopped itself after it hit a problem it could not recover from.',
      'Its last error: panicked at crates/nekkod/src/chat.rs:120:9: index out of bounds',
      '',
      'Steps to reproduce',
      '1. I was on the Agents screen, using Qwen3 8B.',
      '2. Right before it stopped, I: ',
    ].join('\n'));
  });

  it('leaves out what it does not know', () => {
    expect(crashDescription({ exit: '7' })).toBe([
      'What went wrong',
      "Nekko's engine stopped on its own, then restarted.",
      'How it stopped: 7.',
      '',
      'Steps to reproduce',
      '1. Right before it stopped, I: ',
    ].join('\n'));
  });

  it('names the screen, and the model only on the Agents screen', () => {
    const models = [{ id: 'q', name: 'Qwen3 8B' }];
    expect(crashContext({ view: 'command', activeModelId: 'q', models })).toEqual({ screen: 'Agents', model: 'Qwen3 8B' });
    expect(crashContext({ view: 'settings', activeModelId: 'q', models })).toEqual({ screen: 'Settings' });
    expect(crashContext({ view: 'command', activeModelId: null, models })).toEqual({ screen: 'Agents' });
  });

  it('rounds how long the engine ran', () => {
    expect(roughDuration(40_000)).toBe('40 seconds');
    expect(roughDuration(60_000)).toBe('60 seconds');
    expect(roughDuration(1_000)).toBe('1 second');
    expect(roughDuration(12 * 60_000)).toBe('12 minutes');
    expect(roughDuration(3 * 3_600_000)).toBe('3 hours');
  });
});
