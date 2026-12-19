import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { useWorkflow, workflowText } from './WorkflowPicker.js';

it('preserves defaults, explicit overrides, and rejects malformed ids', () => {
  expect(workflowText('', 'ask')).toBe('ask');
  expect(workflowText('compact-v1', '@workflow baseline-v1\nask')).toBe('@workflow baseline-v1\nask');
  expect(workflowText('plugin example.tools:short', 'ask')).toBe('@workflow plugin example.tools:short\nask');
  expect(workflowText('plugin bad\nextra', 'ask')).toBe('ask');
});

it('restores only the selected chat and skips storage in private chats', () => {
  const getItem = vi.fn((key: string) => key === 'nekko.chatWorkflow.a' ? 'baseline-v1' : null);
  vi.stubGlobal('localStorage', { getItem });
  function Choice({ id, hidden }: { id: string; hidden: boolean }) {
    return useWorkflow(id, hidden).value;
  }
  try {
    expect(renderToStaticMarkup(createElement(Choice, { id: 'a', hidden: false }))).toBe('baseline-v1');
    expect(renderToStaticMarkup(createElement(Choice, { id: 'b', hidden: false }))).toBe('');
    expect(renderToStaticMarkup(createElement(Choice, { id: 'a', hidden: true }))).toBe('');
    expect(getItem).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
