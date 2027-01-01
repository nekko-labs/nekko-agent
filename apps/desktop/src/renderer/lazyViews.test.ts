// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement, Suspense, useEffect, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitView } from './lazyViews.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = (f: string) => new URL(f, import.meta.url);

describe('code splitting of the non-default views', () => {
  let root: Root | undefined;
  afterEach(() => { act(() => root?.unmount()); root = undefined; });
  const mount = (el: ReactElement) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(el));
    return host;
  };

  it('keeps every split view out of the entry imports', () => {
    const app = readFileSync(here('./App.tsx'), 'utf8');
    for (const v of ['Artifacts', 'Skills', 'Training', 'Workflows', 'DesignBoard', 'ModelsWorkspace', 'Connectors', 'Memory', 'Settings', 'Onboarding']) {
      expect(app, v).not.toMatch(new RegExp(`from '\\./views/${v}\\w*\\.js'`));
    }
    expect(app).toMatch(/from '\.\/lazyViews\.js'/);
  });

  it('hands a page its props, preloaded or not', async () => {
    const Page = ({ word }: { word: string }) => createElement('p', null, word);
    const View = splitView(async () => ({ default: Page }));
    const host = mount(createElement(Suspense, { fallback: 'loading' }, createElement(View, { word: 'lazy' })));
    await act(async () => {});
    expect(host.textContent).toBe('lazy');
    act(() => root!.unmount());
    await View.preload();
    expect(mount(createElement(Suspense, { fallback: 'loading' }, createElement(View, { word: 'ready' }))).textContent).toBe('ready');
  });

  it('renders an idle-loaded page directly on the first visit', async () => {
    const Page = () => createElement('p', null, 'page');
    const load = vi.fn(async () => ({ default: Page }));
    const View = splitView(load);
    expect(load).not.toHaveBeenCalled();
    await View.preload();
    // The fallback would show if the page still went through lazy() and suspended.
    const host = mount(createElement(Suspense, { fallback: 'loading' }, createElement(View)));
    expect(host.textContent).toBe('page');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('leaves the lazy path intact when prefetch fails', async () => {
    const View = splitView(async () => { throw new Error('offline'); });
    await expect(View.preload()).rejects.toThrow('offline');
    const host = mount(createElement(Suspense, { fallback: 'loading' }, createElement(View)));
    expect(host.textContent).toBe('loading');
  });

  it('keeps an open page mounted when the idle preload lands under it', async () => {
    // Setup was drawn through lazy(); the preload finishing then switched the element type
    // on the next render, remounting the wizard and dropping the page it was moving to.
    let mounts = 0;
    const Page = () => { useEffect(() => { mounts += 1; }, []); return createElement('p', null, 'page'); };
    const View = splitView(async () => ({ default: Page }));
    let rerender = () => {};
    const Parent = () => {
      const [n, setN] = useState(0);
      rerender = () => setN(n + 1);
      return createElement(Suspense, { fallback: 'loading' }, createElement(View), String(n));
    };
    const host = mount(createElement(Parent));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.textContent).toBe('page0');
    await View.preload();
    act(() => rerender());
    expect(host.textContent).toBe('page1');
    expect(mounts).toBe(1);
  });

  it('loads the QR encoder on demand', () => {
    for (const f of ['./components/RemoteAccess.tsx', './components/security/SecuritySettings.tsx', './components/cloud/RecoveryKeyDialog.tsx']) {
      const src = readFileSync(here(f), 'utf8');
      expect(src, f).not.toMatch(/^import .*\/qr\.js'/m);
      expect(src, f).toMatch(/import\('[./]+\/qr\.js'\)/);
    }
  });
});
