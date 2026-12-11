import { describe, expect, it } from 'vitest';
import { STARTERS, firstChatGreeting, shouldShowFirstChat, shouldShowFirstPromptIntro, startersFor, usesOf } from './firstPromptIntroGate.js';

const fresh = [{ exchangeCount: 0 }];
const ready = {};

describe('shouldShowFirstChat', () => {
  it('opens on the first ever new chat', () => {
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: fresh })).toBe(true);
  });

  it('waits for the new-chat screen, the settings and the chat list', () => {
    expect(shouldShowFirstChat({ cleanStart: false, settings: ready, sessions: fresh })).toBe(false);
    expect(shouldShowFirstChat({ cleanStart: true, settings: null, sessions: fresh })).toBe(false);
    // The list is empty until it loads; once loaded it holds the new chat itself.
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: [] })).toBe(false);
  });

  it('waits for first-run setup, so it never stacks on the wizard', () => {
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: fresh, setupOpen: true })).toBe(false);
  });

  it('leaves out people who have chatted before, and ends at the first send', () => {
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: [{ exchangeCount: 0 }, { exchangeCount: 4 }] })).toBe(false);
  });

  it('keeps the starters when the coach was dismissed or tips are off', () => {
    expect(shouldShowFirstChat({ cleanStart: true, settings: { firstPromptIntroSeen: true, showTips: false }, sessions: fresh })).toBe(true);
  });
});

describe('shouldShowFirstPromptIntro (the coach line)', () => {
  it('shows on the first chat', () => {
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: ready, sessions: fresh })).toBe(true);
  });

  it('is gone for good once dismissed or sent', () => {
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: { firstPromptIntroSeen: true }, sessions: fresh })).toBe(false);
  });

  it('is not shown where the first chat is not', () => {
    expect(shouldShowFirstPromptIntro({ cleanStart: false, settings: ready, sessions: fresh })).toBe(false);
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: ready, sessions: fresh, setupOpen: true })).toBe(false);
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: ready, sessions: [{ exchangeCount: 2 }] })).toBe(false);
  });

  it('follows the contextual tips switch', () => {
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: { showTips: false }, sessions: fresh })).toBe(false);
  });
});

describe('Settings > Developer\'s First chat', () => {
  const chatted = [{ exchangeCount: 3 }];
  it('shows the first chat and its coach for someone who has chatted and dismissed it', () => {
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: chatted, forced: true })).toBe(true);
    expect(shouldShowFirstPromptIntro({ cleanStart: true, settings: { firstPromptIntroSeen: true }, sessions: chatted, forced: true })).toBe(true);
  });

  it('still waits for the new-chat screen and for setup to close', () => {
    expect(shouldShowFirstChat({ cleanStart: false, settings: ready, sessions: chatted, forced: true })).toBe(false);
    expect(shouldShowFirstChat({ cleanStart: true, settings: ready, sessions: chatted, setupOpen: true, forced: true })).toBe(false);
  });
});

describe('startersFor', () => {
  it('follows the first use picked', () => {
    expect(startersFor({ uses: ['design', 'code'] })).toBe(STARTERS.design);
    expect(startersFor({ uses: ['research'] })).toBe(STARTERS.write);
    expect(startersFor({ uses: ['work'] })).toBe(STARTERS.plan);
    expect(startersFor({ uses: ['fun', 'code'] })).toBe(STARTERS.explore);
  });

  it('skips picks it does not know, then falls back to the old work answer, then to exploring', () => {
    expect(startersFor({ uses: ['unknown', 'learn'] })).toBe(STARTERS.learn);
    expect(startersFor({ uses: [], workProfile: 'developer' })).toBe(STARTERS.code);
    expect(startersFor({ workProfile: 'business' })).toBe(STARTERS.plan);
    expect(startersFor({ uses: ['unknown'] })).toBe(STARTERS.explore);
    expect(startersFor({})).toBe(STARTERS.explore);
  });

  it('always offers three', () => {
    for (const set of Object.values(STARTERS)) expect(set).toHaveLength(3);
  });
});

describe('usesOf and the greeting', () => {
  it('reads a list of strings and nothing else', () => {
    expect(usesOf({ uses: ['code', 'fun'] })).toEqual(['code', 'fun']);
    expect(usesOf({ uses: 'code' })).toBeUndefined();
    expect(usesOf({ uses: [1] })).toBeUndefined();
    expect(usesOf(null)).toBeUndefined();
  });

  it('greets by name when there is one', () => {
    expect(firstChatGreeting('Sam')).toBe('What should we work on, Sam?');
    expect(firstChatGreeting('  ')).toBe('What should we work on?');
    expect(firstChatGreeting(undefined)).toBe('What should we work on?');
  });
});
