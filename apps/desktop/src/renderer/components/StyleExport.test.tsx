// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./primitives/Modal.js', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));
const saved = vi.fn(async (_patch: unknown) => {});
vi.mock('../settingsIndex.js', () => ({ saveSettings: (p: unknown) => saved(p) }));

import { setPluginThemePresets } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { applyExportedTheme, isOwnExport, StyleExportSheet } from './StyleExport.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
const nekko: Record<string, ReturnType<typeof vi.fn>> = {};
beforeEach(() => {
  for (const k of Object.keys(nekko)) delete nekko[k];
  (window as unknown as { nekko: unknown }).nekko = nekko;
  window.matchMedia = vi.fn(() => ({ matches: false })) as never;
  host = document.createElement('div');
  root = createRoot(host);
  saved.mockClear();
});
afterEach(() => { act(() => root?.unmount()); root = undefined; });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('Export your look', () => {
  it('asks the engine for a Style plugin with the theme on screen, and downloads it', async () => {
    nekko.exportStylePlugin = vi.fn(async () => ({ id: 'local.my-setup', fileName: 'my-setup.nekko', data: btoa('PK') }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    useStore.setState({ settings: { theme: 'dark', themePreset: 'dark' }, pushToast: vi.fn() } as never);
    const onClose = vi.fn();
    act(() => root!.render(<StyleExportSheet onClose={onClose} />));
    act(() => { (host.querySelector('[data-style-export-go]') as HTMLButtonElement).click(); });
    await flush();
    const opts = nekko.exportStylePlugin.mock.calls[0][0];
    expect(opts.name).toBe('My setup');
    expect(opts.theme).toMatchObject({ mode: 'dark' });
    expect(opts.theme.accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(click).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the engine's reason when there is nothing to export", async () => {
    nekko.exportStylePlugin = vi.fn(async () => { throw new Error('there is nothing to export yet'); });
    useStore.setState({ settings: {}, pushToast: vi.fn() } as never);
    act(() => root!.render(<StyleExportSheet onClose={() => {}} />));
    act(() => { (host.querySelector('[data-style-export-go]') as HTMLButtonElement).click(); });
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('nothing to export');
  });

  it('switches to the theme of your own export once installed, and only then', async () => {
    useStore.setState({ settings: {}, loadPluginThemes: async () => {
      setPluginThemePresets([{ id: 'local.my-setup:theme', mode: 'dark', accent: '#6b4eff', accent2: '#00c2a8', swatch: ['#6b4eff'], label: 'My setup' }]);
    } } as never);
    expect(isOwnExport({ id: 'com.example.calm', level: 'style' })).toBe(false);
    expect(isOwnExport({ id: 'local.x', level: 'mod' })).toBe(false);
    expect(await applyExportedTheme({ id: 'local.my-setup', level: 'style' } as never)).toBe(true);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ themePreset: 'local.my-setup:theme', theme: 'dark' }));
    expect(await applyExportedTheme({ id: 'com.example.calm', level: 'style' } as never)).toBe(false);
  });
});
