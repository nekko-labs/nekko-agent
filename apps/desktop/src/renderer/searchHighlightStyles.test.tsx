// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useSearchHighlightStyles } from './searchHighlightStyles.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Box() { useSearchHighlightStyles(); return null; }
const on = () => document.documentElement.hasAttribute('data-search-highlights');

describe('search highlight styles', () => {
  it('are on while any search box is open, and off once the last one closes', () => {
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<><Box key="a" /><Box key="b" /></>));
    expect(on()).toBe(true);
    act(() => root.render(<><Box key="a" /></>));
    expect(on()).toBe(true);
    act(() => root.render(null));
    expect(on()).toBe(false);
  });
});
