import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
vi.mock('../store.js', async (original) => {
  const actual = await original<typeof import('../store.js')>();
  return { ...actual, useStore: Object.assign((selector: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()), actual.useStore) };
});
import type { ComputerStatus } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { MonitorComputerSwitch } from './ResourceMonitor.js';

const computer = (over: Partial<ComputerStatus>) => ({ id: 'c1', name: 'Studio', state: 'online', color: 0, ...over }) as ComputerStatus;

describe('the Monitors computer switch', () => {
  const prev = useStore.getState().computers;
  afterEach(() => { useStore.setState({ computers: prev }); });

  it('is absent with no computer connected', () => {
    useStore.setState({ computers: [] });
    expect(renderToStaticMarkup(<MonitorComputerSwitch />)).toBe('');
  });

  it('is one icon per computer, this one chosen first, names in tooltips, never a native select', () => {
    useStore.setState({ computers: [computer({ id: 'c1', name: 'Studio', icon: 'tower' }), computer({ id: 'c2', name: 'Render box', state: 'offline' })] });
    const out = renderToStaticMarkup(<MonitorComputerSwitch />);
    expect(out).not.toContain('<select');
    expect(out).toContain('role="radiogroup" aria-label="Computer the monitors read"');
    expect(out.match(/role="radio"/g)).toHaveLength(3);
    expect(out).toMatch(/data-hover-tip="This (PC|Mac|computer)"/);
    expect(out).toContain('data-hover-tip="Studio"');
    // An offline computer stays visible and says why it can't be picked.
    expect(out).toContain('data-hover-tip="Render box is offline"');
    expect(out).toMatch(/aria-checked="true"[^>]*data-computer-option="here"/);
    expect(out).toMatch(/aria-label="Render box" aria-disabled="true"/);
  });
});
