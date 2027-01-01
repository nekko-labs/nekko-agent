// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirstChatCoach, FirstChatStarters } from './FirstPromptIntro.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement | null = null;
const mount = (node: React.ReactElement) => {
  host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(node));
  return host;
};
afterEach(() => { host?.remove(); host = null; });

describe('FirstChatStarters', () => {
  it('shows each starter and types the chosen one in without sending', () => {
    const onPick = vi.fn();
    const el = mount(<FirstChatStarters starters={['A', 'B', 'C']} picked="B" onPick={onPick} />);
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['A', 'B', 'C']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    act(() => buttons[2].click());
    expect(onPick).toHaveBeenCalledWith('C');
  });
});

describe('FirstChatCoach', () => {
  it('says the line from the design and closes on its button', () => {
    const onClose = vi.fn();
    const el = mount(<FirstChatCoach onClose={onClose} />);
    expect(el.textContent).toContain('Your turn. Type anything, or pick one above. Drop files on the box any time; I’ll ask before I change anything.');
    act(() => (el.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalledOnce();
  });
});
