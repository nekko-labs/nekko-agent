import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseThemeMirror, readThemeMirror, resetThemeMirrorCache, THEME_MIRROR_FILE, writeThemeMirror } from './themeMirror.js';

const good = { paper: '#1e1f22', color: '#1e1f22', symbolColor: '#a9adb5' };
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'theme-mirror-')); resetThemeMirrorCache(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('theme mirror', () => {
  it('reads back what was written', async () => {
    expect(await writeThemeMirror(dir, good)).toBe(true);
    expect(readThemeMirror(dir)).toEqual(good);
  });

  it('writes only when the value changed', async () => {
    expect(await writeThemeMirror(dir, good)).toBe(true);
    expect(await writeThemeMirror(dir, { ...good, extra: 'ignored' })).toBe(false);
    expect(await writeThemeMirror(dir, { ...good, paper: '#ffffff' })).toBe(true);
    expect(readThemeMirror(dir)?.paper).toBe('#ffffff');
  });

  it('does not write what the file already holds, as read at window creation', async () => {
    await writeThemeMirror(dir, good);
    resetThemeMirrorCache();
    expect(readThemeMirror(dir)).toEqual(good);
    expect(await writeThemeMirror(dir, good)).toBe(false);
    expect(await writeThemeMirror(dir, { ...good, symbolColor: '#ffffff' })).toBe(true);
  });

  it('keeps nothing but the three colours', async () => {
    await writeThemeMirror(dir, { ...good, secret: 'x' });
    expect(Object.keys(JSON.parse(readFileSync(join(dir, THEME_MIRROR_FILE), 'utf8'))).sort()).toEqual(['color', 'paper', 'symbolColor']);
  });

  it('accepts an alpha overlay colour but an opaque paper only', () => {
    expect(parseThemeMirror({ ...good, color: '#00000000' })).toBeDefined();
    expect(parseThemeMirror({ ...good, paper: '#00000000' })).toBeUndefined();
  });

  it('rejects anything that is not hex', () => {
    for (const bad of ['red', 'rgb(0,0,0)', '#fff', '#12345g', 'url(x)', '#1e1f22; x', ' #1e1f22', '', 4, null, undefined]) {
      expect(parseThemeMirror({ ...good, paper: bad })).toBeUndefined();
      expect(parseThemeMirror({ ...good, color: bad })).toBeUndefined();
      expect(parseThemeMirror({ ...good, symbolColor: bad })).toBeUndefined();
    }
    expect(parseThemeMirror(null)).toBeUndefined();
    expect(parseThemeMirror('#1e1f22')).toBeUndefined();
  });

  it('does not write an invalid value', async () => {
    expect(await writeThemeMirror(dir, { ...good, paper: 'red' })).toBe(false);
    expect(readThemeMirror(dir)).toBeUndefined();
  });

  it('falls back when the file is missing, corrupt, invalid or oversized', () => {
    expect(readThemeMirror(dir)).toBeUndefined();
    writeFileSync(join(dir, THEME_MIRROR_FILE), '{nope');
    expect(readThemeMirror(dir)).toBeUndefined();
    writeFileSync(join(dir, THEME_MIRROR_FILE), JSON.stringify({ ...good, paper: 'red' }));
    expect(readThemeMirror(dir)).toBeUndefined();
    writeFileSync(join(dir, THEME_MIRROR_FILE), JSON.stringify({ ...good, pad: 'x'.repeat(600) }));
    expect(readThemeMirror(dir)).toBeUndefined();
    expect(readThemeMirror(join(dir, 'missing'))).toBeUndefined();
  });
});
