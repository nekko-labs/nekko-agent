// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SearchablePicker } from './SearchablePicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const items = [{ id: 'a', name: 'alpha' }, { id: 'b', name: 'bravo' }, { id: 'c', name: 'charlie' }];
let host: HTMLDivElement;
let root: Root;
const onAdd = vi.fn();
const onRemove = vi.fn();

const render = (selectedIds: string[] = []) => act(() => root.render(
  <SearchablePicker label="Skills" noun="skill" items={items} selectedIds={selectedIds} onAdd={onAdd} onRemove={onRemove} onManage={() => {}} manageLabel="Open" emptyText="none" />,
));
const rowEls = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('SearchablePicker keyboard', () => {
  it('makes the list one tab stop, with the first row holding it', () => {
    render();
    expect(rowEls().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
  });

  it('moves between rows with the arrow keys, Home and End, and the tab stop follows', () => {
    render();
    const search = host.querySelector<HTMLInputElement>('[data-picker-search]')!;
    search.focus();
    key(search, 'ArrowDown');
    expect(document.activeElement).toBe(rowEls()[0]);
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement).toBe(rowEls()[1]);
    expect(rowEls().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    key(document.activeElement!, 'End');
    expect(document.activeElement).toBe(rowEls()[2]);
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement).toBe(rowEls()[2]);
    key(document.activeElement!, 'Home');
    expect(document.activeElement).toBe(rowEls()[0]);
    key(document.activeElement!, 'ArrowUp');
    expect(document.activeElement).toBe(search);
  });

  it('adds the focused row with Enter or Space', () => {
    render();
    rowEls()[1].focus();
    key(rowEls()[1], 'Enter');
    expect(onAdd).toHaveBeenLastCalledWith('b');
    key(rowEls()[1], ' ');
    expect(onAdd).toHaveBeenCalledTimes(2);
  });

  it('removes a picked row with Enter, and keeps focus in the list afterwards', () => {
    render(['a', 'b']);
    expect(rowEls().map((r) => r.getAttribute('data-picker-item'))).toEqual(['a', 'b', 'c']);
    rowEls()[0].focus();
    key(rowEls()[0], 'Enter');
    expect(onRemove).toHaveBeenLastCalledWith('a');
    // The parent takes it away; focus lands on the neighbour rather than on the page.
    render(['b']);
    expect(document.activeElement).toBe(host.querySelector('[data-picker-item="b"]'));
  });

  it('puts each remove button in the tab order, and leaves it its own Enter and Space', () => {
    render(['a']);
    const x = host.querySelector<HTMLButtonElement>('[data-picker-remove="a"]')!;
    expect(x.tabIndex).toBe(0);
    x.focus();
    key(x, 'Enter');
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('holds no control inside an option: the remove button sits beside its row', () => {
    render(['a']);
    expect(host.querySelector('[role="option"] button, [role="option"] [tabindex="0"] button')).toBeNull();
    const x = host.querySelector('[data-picker-remove="a"]')!;
    expect(x.closest('[role="option"]')).toBeNull();
    expect(x.closest('[role="listbox"]')).not.toBeNull();
  });

  it('Delete on a picked row removes it, and not on an unpicked one', () => {
    render(['a']);
    key(rowEls()[2], 'Delete');
    expect(onRemove).not.toHaveBeenCalled();
    key(rowEls()[0], 'Delete');
    expect(onRemove).toHaveBeenLastCalledWith('a');
  });

  it('removing the only row with its x puts focus in the search field, not on the page', () => {
    const only = (ids: string[]) => act(() => root.render(
      <SearchablePicker label="Skills" noun="skill" items={[items[0]]} selectedIds={ids} onAdd={onAdd} onRemove={onRemove} onManage={() => {}} manageLabel="Open" emptyText="none" />,
    ));
    only(['a']);
    const x = host.querySelector<HTMLButtonElement>('[data-picker-remove="a"]')!;
    x.focus();
    act(() => { x.click(); });
    expect(onRemove).toHaveBeenLastCalledWith('a');
    // The parent takes it away: the row is the picked one only until then, and it becomes an unpicked one.
    act(() => root.render(
      <SearchablePicker label="Skills" noun="skill" items={[]} selectedIds={[]} onAdd={onAdd} onRemove={onRemove} onManage={() => {}} manageLabel="Open" emptyText="none" />,
    ));
    expect(document.activeElement).toBe(host.querySelector('[data-picker-search]'));
  });

  it('removing a row with the keyboard moves focus to the next one', () => {
    render(['a', 'b']);
    rowEls()[0].focus();
    key(rowEls()[0], 'Enter');
    render(['b']);
    expect(document.activeElement).toBe(host.querySelector('[data-picker-item="b"]'));
  });
});
