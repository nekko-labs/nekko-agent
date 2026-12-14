// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let view: typeof import('./agentsView.js');
let LayoutSection: typeof import('./components/LayoutSection.js').LayoutSection;
let root: Root | undefined;
let host: HTMLDivElement;
const update = vi.fn(async (patch: { agentsView?: string }) => ({ agentsView: patch.agentsView ?? 'board' }));

beforeAll(async () => {
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: update };
  view = await import('./agentsView.js');
  ({ LayoutSection } = await import('./components/LayoutSection.js'));
});
beforeEach(() => { update.mockClear(); act(() => view.takeAgentsView('board')); });
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; });

function Probe() { return <span data-view>{view.useAgentsView()}</span>; }

describe('agentsView', () => {
  it('defaults to the board and follows the engine document', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Probe />));
    expect(host.textContent).toBe('board');
    act(() => view.takeAgentsView('tabs'));
    expect(host.textContent).toBe('tabs');
    expect(window.localStorage.getItem('nekko.agentsView')).toBe('tabs');
    act(() => view.takeAgentsView(undefined));
    expect(host.textContent).toBe('board');
    expect(window.localStorage.getItem('nekko.agentsView')).toBeNull();
  });

  it('saves a choice to this computer through the engine', async () => {
    await act(async () => { await view.setAgentsView('tabs'); });
    expect(update).toHaveBeenCalledWith({ agentsView: 'tabs' });
  });

  it('is chosen in Look and layout, on this computer', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<LayoutSection />));
    const radios = () => [...host.querySelectorAll('[role="radiogroup"][aria-label="How the Agents page shows open chats"] [role="radio"]')];
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    await act(async () => { (radios()[1] as HTMLElement).click(); });
    expect(update).toHaveBeenCalledWith({ agentsView: 'tabs' });
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(host.textContent).toContain('Kept on this computer');
  });
});
