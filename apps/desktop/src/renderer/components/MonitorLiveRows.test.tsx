// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MonitorLiveRows } from './MonitorLiveRows.js';

it('updates existing rows in place and makes departures inert until their exit completes', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = (rows: [string, string][], visible = true) => act(() => root.render(
    <MonitorLiveRows visible={visible}>{rows.map(([id, text]) => <button key={id} data-id={id}>{text}</button>)}</MonitorLiveRows>,
  ));
  const button = (id: string) => host.querySelector(`[data-id="${id}"]`);
  try {
    show([['a', '12%'], ['b', '5%']]);
    const original = button('a');
    const wrapper = original!.closest('.monitor-live-row')!;
    show([['b', '6%'], ['a', '30%']]);
    expect(button('a')).toBe(original);
    expect(original?.textContent).toBe('30%');
    expect(wrapper.hasAttribute('data-exiting')).toBe(false);

    show([['b', '6%']]);
    expect(wrapper.hasAttribute('inert')).toBe(true);
    expect(wrapper.getAttribute('aria-hidden')).toBe('true');
    act(() => vi.advanceTimersByTime(100));
    show([['a', '40%'], ['b', '7%']]);
    act(() => vi.advanceTimersByTime(250));
    expect(button('a')).toBe(original);
    expect(original?.textContent).toBe('40%');
    expect(wrapper.hasAttribute('inert')).toBe(false);
    expect(host.querySelectorAll('[data-id="a"]')).toHaveLength(1);

    show([['b', '10%']]);
    act(() => vi.advanceTimersByTime(250));
    expect(button('a')).toBeNull();
    show([], false);
    expect(button('b')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
