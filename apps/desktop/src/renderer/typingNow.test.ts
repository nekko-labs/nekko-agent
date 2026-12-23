// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { TYPING_PAUSE_MS, typingNow } from './typingNow.js';

describe('typingNow', () => {
  it('is true from a key in an editor until a pause, and ignores keys elsewhere', () => {
    document.body.innerHTML = '<button>b</button><div contenteditable="plaintext-only"><span>x</span></div>';
    const key = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(typingNow()).toBe(false);
    key(document.querySelector('button')!);
    expect(typingNow()).toBe(false);
    key(document.querySelector('span')!);
    expect(typingNow()).toBe(true);
    expect(typingNow(performance.now() + TYPING_PAUSE_MS)).toBe(false);
  });
});
