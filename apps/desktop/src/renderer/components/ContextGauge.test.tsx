// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContextGauge } from './ChatMetrics.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const breakdown = () => document.querySelector('[data-context-breakdown]');
const meter = () => host.querySelector<HTMLElement>('[data-context-meter]')!;
const point = (type: 'mouseover' | 'mouseout') => act(() => { meter().dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body })); });

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root.render(<ContextGauge bundle={null} reported={{ used: 42000, window: 200000 }} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('context breakdown', () => {
  it('opens on hover outside the composer, so nothing in it can cover or clip it', () => {
    expect(breakdown()).toBeNull();
    point('mouseover');
    expect(breakdown()?.parentElement).toBe(document.body);
    expect(breakdown()?.textContent).toContain('Reported by Claude Code after its last model call.');
    expect(breakdown()?.textContent).toContain('Total in use42,000 tok');
    point('mouseout');
    expect(breakdown()).toBeNull();
  });

  it('opens on keyboard focus and describes the meter', () => {
    act(() => meter().focus());
    expect(meter().getAttribute('aria-describedby')).toBe(breakdown()?.id);
    act(() => meter().blur());
    expect(breakdown()).toBeNull();
  });
});
