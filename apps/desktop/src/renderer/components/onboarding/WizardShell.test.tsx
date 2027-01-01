// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WizardShell } from './WizardShell.js';
import { useReportBusy, useStillLoading } from './useModelsData.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STEPS = [{ id: 'welcome', title: 'Hello' }, { id: 'you', title: 'You' }, { id: 'models', title: 'Models' }];

describe('WizardShell keys and loading pages', () => {
  let root: Root | undefined;
  afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });
  const mount = (props: Partial<React.ComponentProps<typeof WizardShell>> = {}) => {
    const onNext = vi.fn();
    const onBack = vi.fn();
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(
      <WizardShell steps={STEPS} index={1} onBack={onBack} onNext={onNext} onSkipStep={() => {}} onGoTo={() => {}} {...props}>
        <button type="button">inside</button>
      </WizardShell>,
    ));
    return { host, onNext, onBack };
  };
  const press = (target: Element, init: KeyboardEventInit) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('lets the text size keys through to the app, and keeps its own arrow keys from reaching it', () => {
    const { host, onNext } = mount();
    const seen: string[] = [];
    const listen = (e: KeyboardEvent) => seen.push(`${e.ctrlKey ? 'ctrl+' : ''}${e.key}`);
    window.addEventListener('keydown', listen);
    try {
      const inside = host.querySelector('button')!;
      for (const key of ['=', '+', '-', '0']) press(inside, { key, ctrlKey: true });
      press(inside, { key: 'ArrowRight' });
    } finally {
      window.removeEventListener('keydown', listen);
    }
    // textZoom.ts listens on window: Ctrl + Plus, Minus and 0 must get there, as everywhere else in the app.
    expect(seen).toEqual(['ctrl+=', 'ctrl++', 'ctrl+-', 'ctrl+0']);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('hides Back, Skip and Next while the page is still loading, and ignores the arrow keys', () => {
    const { host, onNext, onBack } = mount({ navHidden: true });
    expect(host.querySelector('[data-testid="setup-nav"]')).toBeNull();
    expect(host.textContent).not.toContain('Next');
    const inside = host.querySelector('button')!;
    press(inside, { key: 'ArrowRight' });
    press(inside, { key: 'ArrowLeft' });
    expect(onNext).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('shows the buttons again once the page is ready', () => {
    const { host } = mount({ navHidden: false });
    expect(host.querySelector('[data-testid="setup-nav"]')).not.toBeNull();
  });

  it('stops counting a page as loading after the grace period, so a silent engine cannot trap setup', () => {
    vi.useFakeTimers();
    try {
      const seen: boolean[] = [];
      const Probe = ({ loading }: { loading: boolean }) => { seen.push(useStillLoading(loading, 1000)); return null; };
      root = createRoot(document.body.appendChild(document.createElement('div')));
      act(() => root!.render(<Probe loading />));
      expect(seen.at(-1)).toBe(true);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(seen.at(-1)).toBe(false);
      // Done before the grace period: not loading either.
      act(() => root!.render(<Probe loading={false} />));
      expect(seen.at(-1)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a loading page before the screen is drawn, and stops when the page goes', () => {
    const order: string[] = [];
    const onBusy = (busy: boolean) => order.push(`busy:${busy}`);
    // A child's passive effect runs before its parent's, but after every layout effect, so
    // "busy" first proves the report comes from the layout phase (no one-frame button flash).
    const Child = () => { React.useEffect(() => { order.push('painted'); }, []); return null; };
    const Page = () => { useReportBusy(true, onBusy); return <Child />; };
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root!.render(<Page />));
    expect(order).toEqual(['busy:true', 'painted']);
    act(() => root!.render(null));
    expect(order.at(-1)).toBe('busy:false');
  });
});
