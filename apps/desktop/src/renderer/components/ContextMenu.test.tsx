// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ContextMenu } from './ContextMenu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ContextMenu', () => {
  it('keeps the caret in a field inside it when its owner re-renders', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const closes = [vi.fn(), vi.fn()];
    // Callers pass a new onClose every render, as an inline arrow does.
    const render = (onClose: () => void) => act(() => root.render(<ContextMenu x={0} y={0} onClose={onClose}><input aria-label="Group name" /></ContextMenu>));
    render(closes[0]);
    expect(document.activeElement?.getAttribute('role')).toBe('menu');
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')!;
    field.focus();
    render(closes[1]);
    expect(document.activeElement).toBe(field);
    // Escape still closes, through the latest onClose.
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(closes[1]).toHaveBeenCalledTimes(1);
    expect(closes[0]).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
  });
});
