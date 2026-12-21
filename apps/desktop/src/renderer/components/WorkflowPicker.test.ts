import { expect, it } from 'vitest';
import { workflowText } from './WorkflowPicker.js';

it('leaves optimized sends and explicit overrides alone', () => {
  expect(workflowText(undefined, 'ask')).toBe('ask');
  expect(workflowText({ mode: 'optimized', fit: true, retry: true }, 'ask')).toBe('ask');
  expect(workflowText({ mode: 'raw' }, '@workflow recommended\nask')).toBe('@workflow recommended\nask');
});

it('keeps raw isolated and validates plugin ids', () => {
  expect(workflowText({ mode: 'raw', retry: true, shortHistory: true }, 'ask')).toBe('@workflow baseline-v1\nask');
  expect(workflowText({ mode: 'plugin example.tools:short' }, 'ask')).toBe('@workflow plugin example.tools:short\nask');
  expect(workflowText({ mode: 'plugin bad\nextra' }, 'ask')).toBe('ask');
});

it('composes independent options without changing the prompt', () => {
  expect(workflowText({ retry: false, fit: false, shortHistory: true }, 'ask')).toBe('@workflow agent-v1 no-retry no-fit history=4\nask');
});
