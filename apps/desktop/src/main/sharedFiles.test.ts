import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHARED_FILE_CHANNELS, safeSharedName } from '@nekko-agent/shared';

const handle = vi.hoisted(() => vi.fn());
const data = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ ipcMain: { handle }, app: { getPath: () => data.dir } }));
import { registerSharedFiles, sharedCopyPath } from './sharedFiles.js';

data.dir = mkdtempSync(join(tmpdir(), 'nekko-shared-'));
afterAll(() => rmSync(data.dir, { recursive: true, force: true }));
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const frame = {};
const event = { sender: { mainFrame: frame }, senderFrame: frame };

describe('a shared file kept on this computer (#4720)', () => {
  beforeEach(() => handle.mockReset());

  it('names are made safe on every system', () => {
    expect(safeSharedName('checkout-design.html')).toBe('checkout-design.html');
    expect(safeSharedName('../../etc/passwd')).toBe('passwd');
    expect(safeSharedName('C:\\Windows\\a?b*.md')).toBe('a_b_.md');
    expect(safeSharedName('CON.txt')).toBe('_CON.txt');
    expect(safeSharedName(' . ')).toBe('shared-file');
    expect(safeSharedName('. a b . ')).toBe('a b');
    // Long runs of whitespace stay fast (CodeQL js/polynomial-redos).
    const started = Date.now();
    expect(safeSharedName('a' + '\t'.repeat(100_000) + 'b')).toMatch(/^a_+/);
    expect(safeSharedName('a' + ' '.repeat(100_000) + '.')).toBe('a');
    expect(Date.now() - started).toBeLessThan(500);
    expect(safeSharedName('x'.repeat(300) + '.html')).toMatch(/^x{115}\.html$/);
  });

  it('only a share id makes a folder', () => {
    expect(sharedCopyPath('/data', ID, 'a.html')).toBe(join('/data', ID, 'a.html'));
    for (const id of ['', '..', 'short', ID + 'x', '../' + ID.slice(3)]) expect(() => sharedCopyPath('/data', id, 'a.html')).toThrow();
  });

  it('keeps one copy per share, and only from the app window', async () => {
    registerSharedFiles(() => true);
    expect(handle.mock.calls[0][0]).toBe(SHARED_FILE_CHANNELS.save);
    const save = handle.mock.calls[0][1];
    const first = await save(event, ID, 'old-name.html', new TextEncoder().encode('one'));
    const path = await save(event, ID, 'new-name.html', new TextEncoder().encode('two'));
    expect(path).toBe(join(data.dir, 'shared-with-you', ID, 'new-name.html'));
    expect(first).not.toBe(path);
    expect(readdirSync(join(data.dir, 'shared-with-you', ID))).toEqual(['new-name.html']);
    expect(readFileSync(path, 'utf8')).toBe('two');
    await expect(save(event, ID, 'a.html', 'not bytes')).rejects.toThrow();
    await expect(save(event, ID, 'a.html', new Uint8Array(12 * 1024 * 1024))).rejects.toThrow('too large');
    await expect(save({ sender: { mainFrame: {} }, senderFrame: {} }, ID, 'a.html', new Uint8Array(1))).rejects.toThrow('main frame');
    registerSharedFiles(() => false);
    await expect(handle.mock.calls[1][1](event, ID, 'a.html', new Uint8Array(1))).rejects.toThrow('main frame');
  });
});
