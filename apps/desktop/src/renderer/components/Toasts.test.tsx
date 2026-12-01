import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(globalThis, { window: { innerWidth: 1280, addEventListener() {} }, localStorage: { getItem: () => null } });
});
const { ToastList } = await import('./Toasts.js');

const render = (toasts: Parameters<typeof ToastList>[0]['toasts']) =>
  renderToStaticMarkup(<ToastList toasts={toasts} dismissToast={() => {}} runToastAction={() => {}} />);

describe('ToastList', () => {
  it('shows an action as its own button, after the message (#2406)', () => {
    const html = render([{ id: 'a', kind: 'success', message: 'Model removed', action: 'Undo' }]);
    expect(html).toMatch(/Model removed<\/span><button type="button" data-toast-action="[^"]*"[^>]*>Undo<\/button>/);
  });

  it('shows no action button on a plain toast', () => {
    expect(render([{ id: 'b', kind: 'info', message: 'Saved' }])).not.toContain('data-toast-action');
  });

  it('shows nothing with no toasts', () => {
    expect(render([])).toBe('');
  });
});
