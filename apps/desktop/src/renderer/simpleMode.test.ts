// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customizations } from '@nekko-agent/shared';

/*
 * What shows with the engine and Style plugins (#4335). A fresh module per
 * test: the engine connection is made once per page.
 */

const doc = (pieces: Customizations['pieces']): Customizations => ({
  format: 1, pieces, theme: { mode: null, preset: null, accent: null, accent2: null, fontSans: null, fontMono: null, textScale: null },
  nav: { order: null, views: null }, placements: {}, deviceOnly: [],
});

let changed: ((d: Customizations) => void) | undefined;
const nekko = {
  getCustomizations: vi.fn(async () => doc(null)),
  updateCustomizations: vi.fn(async () => doc({})),
  onCustomizationsChanged: vi.fn((cb: (d: Customizations) => void) => { changed = cb; return () => {}; }),
};

async function load() {
  vi.resetModules();
  const mode = await import('./simpleMode.js');
  const layer = await import('./pluginPieces.js');
  return { ...mode, ...layer };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  (window as unknown as { nekko: unknown }).nekko = nekko;
});

describe('What shows, kept by the engine', () => {
  it("hands this computer's choices to an engine that has none, then saves there", async () => {
    localStorage.setItem('nekko.pieces', JSON.stringify({ computers: 'hide' }));
    const m = await load();
    m.connectEngine();
    await flush();
    expect(nekko.updateCustomizations).toHaveBeenCalledWith({ pieces: { computers: 'hide' } });
    m.setChoice('stats', 'show');
    expect(nekko.updateCustomizations).toHaveBeenLastCalledWith({ pieces: { stats: 'show', computers: 'hide' } });
  });

  it("takes the engine's choices, and follows them when another window or app changes them", async () => {
    nekko.getCustomizations.mockResolvedValueOnce(doc({ computers: 'hide' }));
    const m = await load();
    expect(m.shownNow('computers', { computers: true })).toBe(true);
    m.connectEngine();
    await flush();
    expect(m.shownNow('computers', { computers: true })).toBe(false);
    expect(nekko.updateCustomizations).not.toHaveBeenCalled();
    changed?.(doc({}));
    expect(m.shownNow('computers', { computers: true })).toBe(true);
  });

  it("lets a Style plugin's pieces apply under the person's own choices", async () => {
    const m = await load();
    m.setPluginPieces({ computers: 'hide', stats: 'show' });
    expect(m.shownNow('computers', { computers: true })).toBe(false);
    expect(m.shownNow('stats')).toBe(true);
    // The person turns Model back on: theirs wins over the plugin, and stays.
    m.setChoice('computers', null);
    expect(JSON.parse(localStorage.getItem('nekko.pieces')!)).toMatchObject({ computers: 'show' });
    expect(m.shownNow('computers', { computers: true })).toBe(true);
    // Turning Stats off is theirs too; turning it on again leaves it to the plugin.
    m.setChoice('stats', null);
    expect(m.shownNow('stats')).toBe(false);
    m.setChoice('stats', 'show');
    expect(JSON.parse(localStorage.getItem('nekko.pieces')!).cost).toBeUndefined();
    // The plugin turned off: its choices go, the person's stay.
    m.setPluginPieces({});
    expect(m.shownNow('computers', { computers: true })).toBe(true);
    expect(m.shownNow('stats')).toBe(false);
  });

  it('reads the settings again when the theme changed elsewhere, and only then', async () => {
    const m = await load();
    const { useStore } = await import('./store.js');
    const refreshSettings = vi.fn(async () => {});
    useStore.setState({ settings: { theme: 'light', themePreset: 'light' }, refreshSettings } as never);
    m.connectEngine();
    await flush();
    const same = doc({});
    same.theme = { ...same.theme, mode: 'light', preset: 'light' };
    changed?.(same);
    expect(refreshSettings).not.toHaveBeenCalled();
    changed?.({ ...same, theme: { ...same.theme, preset: 'midnight' } });
    expect(refreshSettings).toHaveBeenCalledWith(false);
  });
});
