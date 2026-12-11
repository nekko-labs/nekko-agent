// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PILL_LIMIT, PillList, splitPills } from './PillList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `skill${i + 1}`, label: `skill${i + 1}`, title: `Skill ${i + 1}` }));

let host: HTMLDivElement | null = null;
let root: Root | null = null;
const mount = (node: React.ReactElement) => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
};
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null; root = null;
  vi.useRealTimers();
});
const hover = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
const counter = () => document.querySelector<HTMLElement>('[data-pill-overflow]');
const popover = () => document.querySelector<HTMLElement>('[data-pill-popover]');

describe('PillList', () => {
  it('splits at three', () => {
    expect(PILL_LIMIT).toBe(3);
    expect(splitPills([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], rest: [4, 5] });
    expect(splitPills([1, 2, 3]).rest).toEqual([]);
  });

  it('shows up to three pills and no counter', () => {
    mount(<PillList items={items(3)} onRemove={() => {}} noun="skill" prefix="/" />);
    expect(document.querySelectorAll('[data-pill]').length).toBe(3);
    expect(counter()).toBeNull();
    expect(document.body.textContent).toContain('/');
  });

  it('shows three pills and a +N counter when there are more', () => {
    mount(<PillList items={items(5)} onRemove={() => {}} noun="skill" />);
    expect([...document.querySelectorAll('[data-pill]')].map((p) => p.getAttribute('data-pill'))).toEqual(['skill1', 'skill2', 'skill3']);
    expect(counter()?.textContent).toBe('+2');
    expect(counter()?.getAttribute('aria-label')).toBe('2 more skills');
    expect(popover()).toBeNull();
  });

  it('opens a popover listing the rest on hover, and closes it when the pointer leaves', () => {
    vi.useFakeTimers();
    mount(<PillList items={items(5)} onRemove={() => {}} noun="skill" />);
    hover(counter()!);
    expect([...document.querySelectorAll('[data-pill-overflow-item]')].map((r) => r.getAttribute('data-pill-overflow-item'))).toEqual(['skill4', 'skill5']);
    // Moving onto the popover keeps it open.
    act(() => { counter()!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: popover() })); });
    hover(popover()!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(popover()).not.toBeNull();
    act(() => { popover()!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(popover()).toBeNull();
  });

  it('removes a folded skill with its X in the popover', () => {
    const onRemove = vi.fn();
    mount(<PillList items={items(5)} onRemove={onRemove} noun="skill" />);
    hover(counter()!);
    act(() => { document.querySelector<HTMLElement>('[data-pill-overflow-item="skill5"] button')!.click(); });
    expect(onRemove).toHaveBeenCalledWith('skill5');
  });

  it('removes a shown pill with its own X', () => {
    const onRemove = vi.fn();
    mount(<PillList items={items(4)} onRemove={onRemove} noun="skill" />);
    act(() => { document.querySelector<HTMLElement>('[data-pill="skill2"] button')!.click(); });
    expect(onRemove).toHaveBeenCalledWith('skill2');
  });

  it('drops the counter and popover when the folded items are gone', () => {
    mount(<PillList items={items(4)} onRemove={() => {}} noun="skill" />);
    hover(counter()!);
    expect(popover()).not.toBeNull();
    act(() => root!.render(<PillList items={items(3)} onRemove={() => {}} noun="skill" />));
    expect(counter()).toBeNull();
    expect(popover()).toBeNull();
  });

  it('opens from the keyboard too, and Escape closes it', () => {
    mount(<PillList items={items(4)} onRemove={() => {}} noun="prompt" />);
    act(() => { counter()!.click(); });
    expect(popover()?.getAttribute('aria-label')).toBe('More prompts');
    act(() => { counter()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(popover()).toBeNull();
  });

  it('keeps the popover open when a hover is followed by a click', () => {
    mount(<PillList items={items(4)} onRemove={() => {}} noun="skill" />);
    hover(counter()!);
    act(() => { counter()!.click(); });
    expect(popover()).not.toBeNull();
    act(() => { counter()!.click(); });
    expect(popover()).not.toBeNull();
  });

  it('opens on Enter and Space, moves focus to the first X, and Escape returns focus to the counter', () => {
    const onRemove = vi.fn();
    mount(<PillList items={items(5)} onRemove={onRemove} noun="skill" />);
    for (const key of ['Enter', ' ']) {
      act(() => { counter()!.focus(); });
      act(() => { counter()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      expect(popover()).not.toBeNull();
      expect(document.activeElement).toBe(document.querySelector('[data-pill-overflow-item="skill4"] button'));
      act(() => { popover()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(popover()).toBeNull();
      expect(document.activeElement).toBe(counter());
    }
    act(() => { counter()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    act(() => { (document.activeElement as HTMLElement).click(); });
    expect(onRemove).toHaveBeenCalledWith('skill4');
  });

  it('closes when focus leaves for elsewhere, but not when it moves into the popover', () => {
    vi.useFakeTimers();
    mount(<><PillList items={items(4)} onRemove={() => {}} noun="skill" /><button id="elsewhere" /></>);
    act(() => { counter()!.focus(); });
    expect(popover()).not.toBeNull();
    const x = document.querySelector<HTMLElement>('[data-pill-overflow-item] button')!;
    act(() => { x.focus(); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(popover()).not.toBeNull();
    act(() => { document.getElementById('elsewhere')!.focus(); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(popover()).toBeNull();
  });
});
