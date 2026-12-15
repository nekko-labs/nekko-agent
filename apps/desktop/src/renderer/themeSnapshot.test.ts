import { describe, expect, it } from 'vitest';
import type { ThemePreset } from '@nekko-agent/shared';
import { clearThemeSnapshot, lookOf, readThemeSnapshot, THEME_SNAPSHOT_KEY, writeThemeSnapshot, type ThemeLook, type ThemeSnapshotStorage } from './themeSnapshot.js';

function memory(): ThemeSnapshotStorage & { map: Map<string, string>; writes: number } {
  const map = new Map<string, string>();
  const store = {
    map, writes: 0,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { store.writes++; map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
  return store;
}

// A typical plugin theme: IDE Dark from plugins/ide/nekko.json, as the store would resolve it.
const ideDark: ThemePreset = {
  id: 'nekko.ide:dark', label: 'IDE Dark', mode: 'dark',
  accent: '#4d9df8', accent2: '#c792ea', swatch: ['#4d9df8', '#c792ea', '#1e1f22'],
  paper: '#1e1f22', surface: '#26282c', surface2: '#2e3035', line: '#393b40',
  ink: '#dfe1e5', inkSoft: '#a9adb5', inkFaint: '#868a92',
  font: 'geist-mono', corners: 'square', density: 'compact', panes: 'flat', arrangement: 'editor',
  plugin: { id: 'nekko.ide', name: 'IDE' },
};

const ideLook: ThemeLook = lookOf({ mode: 'dark', presetId: 'nekko.ide:dark', preset: ideDark, accent: '#4d9df8', accent2: '#c792ea' });

describe('theme snapshot', () => {
  it('keeps only the bounded look of a plugin theme', () => {
    expect(ideLook).toEqual({
      mode: 'dark', presetId: 'nekko.ide:dark', accent: '#4d9df8', accent2: '#c792ea',
      tokens: { paper: '#1e1f22', surface: '#26282c', surface2: '#2e3035', ink: '#dfe1e5', inkSoft: '#a9adb5', inkFaint: '#868a92', line: '#393b40' },
      shape: { font: 'geist-mono', corners: 'square', density: 'compact', panes: 'flat', arrangement: 'editor' },
      arrangement: 'editor',
    });
  });

  it('a built-in theme keeps no plugin fields', () => {
    const look = lookOf({ mode: 'light', presetId: 'nebula', accent: '#6652a3', accent2: '#a13d76' });
    expect(look).toEqual({ mode: 'light', presetId: 'nebula', accent: '#6652a3', accent2: '#a13d76', tokens: {}, shape: {}, arrangement: undefined });
  });

  it('writes, then reads back the same look', () => {
    const storage = memory();
    expect(writeThemeSnapshot(ideLook, storage)).toBe(true);
    expect(storage.map.get(THEME_SNAPSHOT_KEY)).toBeTypeOf('string');
    expect(readThemeSnapshot(storage)).toEqual(ideLook);
  });

  it('writes only when the value changed', () => {
    const storage = memory();
    writeThemeSnapshot(ideLook, storage);
    expect(writeThemeSnapshot({ ...ideLook }, storage)).toBe(false);
    expect(storage.writes).toBe(1);
    expect(writeThemeSnapshot({ ...ideLook, accent: '#000000' }, storage)).toBe(true);
    expect(storage.writes).toBe(2);
  });

  it('clears the saved look', () => {
    const storage = memory();
    writeThemeSnapshot(ideLook, storage);
    clearThemeSnapshot(storage);
    expect(storage.map.has(THEME_SNAPSHOT_KEY)).toBe(false);
    expect(readThemeSnapshot(storage)).toBeUndefined();
  });

  it('reads nothing when storage is missing, empty or unreadable', () => {
    expect(readThemeSnapshot(undefined)).toBeUndefined();
    expect(readThemeSnapshot(memory())).toBeUndefined();
    const storage = memory();
    storage.map.set(THEME_SNAPSHOT_KEY, '{not json');
    expect(readThemeSnapshot(storage)).toBeUndefined();
    const broken: ThemeSnapshotStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => {}, removeItem: () => {} };
    expect(readThemeSnapshot(broken)).toBeUndefined();
    expect(writeThemeSnapshot(ideLook, broken)).toBe(false);
  });

  it('ignores a snapshot from another version or with bad values', () => {
    const storage = memory();
    const save = (value: unknown) => storage.map.set(THEME_SNAPSHOT_KEY, JSON.stringify(value));
    save({ v: 2, ...ideLook });
    expect(readThemeSnapshot(storage)).toBeUndefined();
    save({ v: 1, ...ideLook, accent: 'red' });
    expect(readThemeSnapshot(storage)).toBeUndefined();
    save({ v: 1, ...ideLook, mode: 'sepia' });
    expect(readThemeSnapshot(storage)).toBeUndefined();
    // A bad token or shape choice is dropped; the rest still paints.
    save({ v: 1, ...ideLook, tokens: { paper: 'url(x)', ink: '#101010', evil: '#ffffff' }, shape: { font: 'comic', corners: 'square' }, arrangement: 'unknown' });
    expect(readThemeSnapshot(storage)).toEqual({ ...ideLook, tokens: { ink: '#101010' }, shape: { corners: 'square' }, arrangement: undefined });
  });

  it('a removed plugin theme leaves no colours behind once it is cleared', () => {
    // The store's fallback: the engine no longer lists the id, so the snapshot is cleared
    // and the built-in default look is what the store paints from then on.
    const storage = memory();
    writeThemeSnapshot(ideLook, storage);
    clearThemeSnapshot(storage);
    const fallback = lookOf({ mode: 'dark', presetId: 'x-plum-dark', accent: '#c084b5', accent2: '#c99bb3' });
    expect(readThemeSnapshot(storage)).toBeUndefined();
    expect(fallback.tokens).toEqual({});
    expect(fallback.shape).toEqual({});
  });
});
