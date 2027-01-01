// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatTabs } from './ChatTabs.js';
import type { ChatTab } from '../chatTabs.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tabs: ChatTab[] = [
  { id: 'a', title: 'back-off-failed-requests', status: 'working' },
  { id: 'b', title: 'add-metrics', status: 'input' },
  { id: 'c', title: 'fix-flaky-test', status: 'idle' },
  { id: 'd', title: 'tidy-docs', status: 'done' },
];

// jsdom has no SVG animation clock, which Gentleface icons pause on mount.
Object.assign(SVGElement.prototype, { pauseAnimations: () => {}, unpauseAnimations: () => {}, setCurrentTime: () => {} });

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; });

function mount(props: Partial<React.ComponentProps<typeof ChatTabs>> = {}) {
  const fns = { onSelect: vi.fn(), onClose: vi.fn(), onNew: vi.fn(), onMove: vi.fn() };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ChatTabs tabs={tabs} activeId="a" {...fns} {...props} />));
  return fns;
}
const tab = (id: string) => host.querySelector<HTMLElement>(`[data-chat-tab="${id}"]`)!;
const dragEvent = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });

describe('ChatTabs', () => {
  it('draws one tab per chat with its status glyph, never a dot', () => {
    mount();
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(4);
    const label = (id: string) => tab(id).querySelector('[role="img"]')?.getAttribute('aria-label');
    expect([label('a'), label('b'), label('c'), label('d')]).toEqual(['Working', 'Needs your input', 'Idle, watching', 'Done']);
    expect(host.querySelector('[data-status-dot]')).toBeNull();
  });

  it('marks the active tab selected', () => {
    mount({ activeId: 'b' });
    const selected = [...host.querySelectorAll('[role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected.map((t) => t.closest('[data-chat-tab]')?.getAttribute('data-chat-tab'))).toEqual(['b']);
  });

  it('switches on a click on the label', () => {
    const { onSelect } = mount();
    act(() => { tab('c').querySelector<HTMLElement>('[role="tab"]')!.click(); });
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('closes with the x without switching to it', () => {
    const { onClose, onSelect } = mount();
    act(() => { host.querySelector<HTMLElement>('[aria-label="Close add-metrics"]')!.click(); });
    expect(onClose).toHaveBeenCalledWith('b');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('starts a new chat with +', () => {
    const { onNew } = mount();
    act(() => { host.querySelector<HTMLElement>('[aria-label="New chat"]')!.click(); });
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('reorders by dragging a tab onto another', () => {
    const { onMove } = mount();
    act(() => { tab('a').dispatchEvent(dragEvent('dragstart')); });
    act(() => { tab('c').dispatchEvent(dragEvent('dragover')); });
    expect(tab('c').hasAttribute('data-over')).toBe(true);
    act(() => { tab('c').dispatchEvent(dragEvent('drop')); });
    expect(onMove).toHaveBeenCalledWith('a', 'c');
    expect(tab('c').hasAttribute('data-over')).toBe(false);
  });

  it('ignores a drop on the tab that was dragged, and drops from elsewhere', () => {
    const { onMove } = mount();
    act(() => { tab('b').dispatchEvent(dragEvent('drop')); });
    act(() => { tab('a').dispatchEvent(dragEvent('dragstart')); });
    act(() => { tab('a').dispatchEvent(dragEvent('drop')); });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('names the shortcut on the first nine tabs', () => {
    mount();
    expect(tab('b').querySelector('[role="tab"]')!.getAttribute('title')).toBe('add-metrics (⌘2)');
  });
});
