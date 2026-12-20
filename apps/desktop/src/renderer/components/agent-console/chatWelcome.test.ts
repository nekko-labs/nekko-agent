import { describe, expect, it } from 'vitest';
import { chatWelcomeState } from './chatWelcome.js';

const empty = { loaded: true, messages: 0, streaming: false, hasLive: false };

describe('new-chat welcome', () => {
  it('opens the regular new chat for an empty chat, with or without a model chosen', () => {
    expect(chatWelcomeState(empty)).toEqual({ welcome: true });
  });
  it('hides the welcome immediately at startup, before messages or live output arrive', () => {
    expect(chatWelcomeState({ ...empty, streaming: true })).toEqual({ welcome: false });
  });
  it('never overlays a transcript or a held/live reply', () => {
    expect(chatWelcomeState({ ...empty, messages: 1 }).welcome).toBe(false);
    expect(chatWelcomeState({ ...empty, hasLive: true }).welcome).toBe(false);
  });
  it('waits for the transcript, so a saved chat never opens on the welcome', () => {
    expect(chatWelcomeState({ ...empty, loaded: false })).toEqual({ welcome: false });
  });
});
