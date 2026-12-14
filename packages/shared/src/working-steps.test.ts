import { describe, expect, it } from 'vitest';
import { isCodingRequest, parseWorkingSteps, stepsFolded } from './working-steps.js';

describe('smart working steps', () => {
  it.each([
    'Hello',
    'Research flights to Osaka',
    'How much disk space am I using?',
    'What is a discount code?',
    'Write a welcome email; code is attached',
    'Investigate why this chat shows as a code folder icon in the chat when I never actually used the code folder',
    'Summarize this article: https://example.com/guide.ts',
    'Write a note with the attached repository as background',
    '',
  ])('folds non-coding requests: %s', request => {
    expect(stepsFolded('smart', isCodingRequest(request))).toBe(true);
  });

  it.each([
    'How does this Python function work?',
    'Refactor the parser',
    'Why does the build cache miss on every run?',
    'What does this mean?\n```js\ncall();\n```',
    'Please review `main.swift`',
    'Fix both so the chat icon and Smart detail mode follow the user’s query',
    'The code folder is attached, but please fix the login bug',
  ])('shows steps for coding requests without a folder: %s', request => {
    expect(stepsFolded('smart', isCodingRequest(request))).toBe(false);
  });

  it('keeps manual choices and defaults to Smart', () => {
    expect(stepsFolded('show', false)).toBe(false);
    expect(stepsFolded('fold', true)).toBe(true);
    expect(parseWorkingSteps(null)).toBe('smart');
    expect(parseWorkingSteps('detailed')).toBe('smart');
    expect(parseWorkingSteps('fold')).toBe('fold');
  });
});
