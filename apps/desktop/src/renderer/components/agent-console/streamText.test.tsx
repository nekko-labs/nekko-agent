// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyReduceMotion } from '../../motion.js';
import { FADE_STEPS, tailRange, useWordFade, wholeWords, useMotionAllowed } from './streamText.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const os = (matches: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never;
};

describe('wholeWords', () => {
  it.each([
    ['', ''],
    ['Hel', ''],
    ['Hello wor', 'Hello '],
    ['Hello world ', 'Hello world '],
    ['Line one\nLin', 'Line one\n'],
    ['- a\n- b', '- a\n- '],
  ])('%j streams as %j', (text, shown) => expect(wholeWords(text)).toBe(shown));
});

describe('tailRange', () => {
  it('covers the last characters across nested elements, from the end', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Alpha <b>beta</b></p><p>gamma delta</p>';
    expect(tailRange(root, 5)?.toString()).toBe('delta');
    expect(tailRange(root, 15)?.toString()).toBe('betagamma delta');
    expect(tailRange(root, 0)).toBeNull();
    expect(tailRange(document.createElement('div'), 3)).toBeNull();
  });
});

describe('useWordFade', () => {
  const sets = new Map<string, { ranges: Set<Range> }>();
  beforeEach(() => {
    vi.useFakeTimers();
    sets.clear();
    class FakeHighlight { ranges = new Set<Range>(); add(r: Range) { this.ranges.add(r); } delete(r: Range) { this.ranges.delete(r); } }
    (globalThis as Record<string, unknown>).Highlight = FakeHighlight;
    (globalThis as Record<string, unknown>).CSS = { highlights: { set: (name: string, h: FakeHighlight) => sets.set(name, h), delete: () => {} } };
  });
  afterEach(() => { vi.useRealTimers(); });

  function Probe({ text, active }: { text: string; active: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useWordFade(ref, active);
    return <div ref={ref}>{text}</div>;
  }

  it('walks only the new text through every fade step, then lets it go', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<Probe text="Hello " active />));
    await act(async () => root.render(<Probe text="Hello world " active />));
    const step = (i: number) => [...(sets.get(`stream-fade-${i}`)?.ranges ?? [])].map((r) => r.toString());
    expect(step(0)).toEqual(['world ']);
    for (let i = 1; i < FADE_STEPS; i++) {
      await act(async () => { vi.advanceTimersByTime(60); });
      expect(step(i - 1)).toEqual([]);
      expect(step(i)).toEqual(['world ']);
    }
    await act(async () => { vi.advanceTimersByTime(60); });
    for (let i = 0; i < FADE_STEPS; i++) expect(step(i)).toEqual([]);
    await act(async () => root.unmount());
  });

  it('marks nothing when not streaming', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<Probe text="Hello " active={false} />));
    await act(async () => root.render(<Probe text="Hello world " active={false} />));
    expect(sets.size === 0 || [...sets.values()].every((h) => h.ranges.size === 0)).toBe(true);
    await act(async () => root.unmount());
  });
});

describe('the wave', () => {
  afterEach(() => applyReduceMotion('system'));

  // The reply sets data-streaming from useMotionAllowed; the wave is CSS on that attribute.
  function Probe({ active }: { active: boolean }) {
    return useMotionAllowed(active) ? <div className="stream-wave" /> : null;
  }
  const render = async (active: boolean) => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<Probe active={active} />));
    return { host, root };
  };

  it('draws while streaming with motion allowed', async () => {
    os(false);
    const { host, root } = await render(true);
    expect(host.querySelector('.stream-wave')).not.toBeNull();
    await act(async () => root.unmount());
  });

  it('stays off once the reply is written', async () => {
    os(false);
    const { host, root } = await render(false);
    expect(host.querySelector('.stream-wave')).toBeNull();
    await act(async () => root.unmount());
  });

  it('stays off under the OS preference, and when Settings says Always, live', async () => {
    os(true);
    let r = await render(true);
    expect(r.host.querySelector('.stream-wave')).toBeNull();
    await act(async () => r.root.unmount());
    os(false);
    r = await render(true);
    expect(r.host.querySelector('.stream-wave')).not.toBeNull();
    await act(async () => applyReduceMotion('always'));
    expect(r.host.querySelector('.stream-wave')).toBeNull();
    await act(async () => r.root.unmount());
  });

});
