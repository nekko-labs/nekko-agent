import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fleetLinkIdOf, type LibraryRemoteFile } from '@nekko-agent/shared';
import { copyFor } from './syncedCopy.js';

const laptop = '8ac1b572a17-0000';
const file = (originalPath: string, extra: Partial<LibraryRemoteFile> = {}): LibraryRemoteFile => ({
  id: originalPath, deviceId: laptop, device: 'Laptop', path: 'C:/cloud/library/k/x.html', originalPath, title: '', kind: 'design', chat: '', modifiedAt: 1, size: 1, ...extra,
});
const design = '/Users/me/code/shop/nekko-designs/x.html';
const account = { computerId: fleetLinkIdOf(laptop) };

it('finds the file by its path on the chat\'s own computer', () => {
  const list = [file('/Users/me/other.html'), file(design)];
  expect(copyFor(list, design, account)).toBe(list[1]);
  expect(copyFor(list, design, { deviceId: laptop })).toBe(list[1]);
  expect(copyFor(list, design, { computerId: 'ab12cd34', name: 'laptop' })).toBe(list[1]);
  expect(copyFor([file('C:\\code\\a.md')], 'c:/code/a.md', account)).not.toBeNull();
});
it('never offers another computer\'s file, or a thumbnail without its file', () => {
  expect(copyFor([file(design, { deviceId: 'ffff', device: 'Studio' })], design, { ...account, name: 'Laptop' })).toBeNull();
  expect(copyFor([file(design)], design, {})).toBeNull();
  expect(copyFor([file(design, { thumbOnly: true })], design, account)).toBeNull();
});
it('takes a relative name only when one file fits, counting a worktree as its repo', () => {
  const tree = file('/Users/me/code/shop/.worktrees/t/nekko-designs/x.html', { modifiedAt: 9 });
  expect(copyFor([file(design), tree], 'nekko-designs/x.html', account)).toBe(tree);
  expect(copyFor([file(design), file('/Users/me/code/blog/nekko-designs/x.html')], 'nekko-designs/x.html', account)).toBeNull();
  expect(copyFor([file(design)], tree.originalPath, account)?.originalPath).toBe(design);
});

describe('reading a file of a chat on another computer', () => {
  const path = design;
  const sessionId = '@' + account.computerId + ':s_1';
  const cloud = (remote: LibraryRemoteFile[]) => ({ cloudStatus: vi.fn(async () => ({ library: { on: true, files: {}, remote } })), onCloudStatus: vi.fn() });
  const readFile = vi.fn(async () => ({ content: 'copy', truncated: false, binary: false }));
  beforeEach(() => { vi.resetModules(); readFile.mockClear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the copy at once when the computer is known to be offline', async () => {
    const readLinkedFile = vi.fn();
    vi.stubGlobal('window', { nekko: { ...cloud([file(path)]), readFile, readLinkedFile } });
    const { readRemoteOutput, copyRemoteOutput } = await import('./remoteArtifact.js');
    const got = await readRemoteOutput(sessionId, path, { online: false });
    expect(got).toMatchObject({ content: 'copy', name: 'x.html', editable: false, synced: { device: 'Laptop' } });
    expect(readLinkedFile).not.toHaveBeenCalled();
    await copyRemoteOutput(sessionId, got);
    expect(readFile).toHaveBeenLastCalledWith('C:/cloud/library/k/x.html', { copy: true });
  });
  it('prefers the computer while it answers, by the link itself, and falls back when it stops', async () => {
    const readLinkedFile = vi.fn().mockResolvedValueOnce({ path, name: 'x.html', mime: 'text/html', size: 4, mtime: 2, kind: 'text', content: 'live', truncated: false })
      .mockRejectedValue(Error('Laptop is offline'));
    const searchScopedFiles = vi.fn().mockRejectedValue(Error('Laptop is offline'));
    vi.stubGlobal('window', { nekko: { ...cloud([file(path)]), readFile, readLinkedFile, searchScopedFiles } });
    const { readRemoteOutput, copyRemoteOutput } = await import('./remoteArtifact.js');
    const live = await readRemoteOutput(sessionId, path, { online: true });
    expect(live.content).toBe('live');
    expect(readLinkedFile).toHaveBeenCalledWith(sessionId, path);
    expect(atob((await copyRemoteOutput(sessionId, live)).bytesBase64!)).toBe('live');
    expect(searchScopedFiles).not.toHaveBeenCalled();
    expect((await readRemoteOutput(sessionId, path, { online: true })).synced?.device).toBe('Laptop');
  });
  it('a synced copy of a chat reads only the synced file, never this disk at the same path', async () => {
    vi.stubGlobal('window', { nekko: { ...cloud([]), readFile } });
    const { readRemoteOutput } = await import('./remoteArtifact.js');
    await expect(readRemoteOutput('s_1', path, { deviceId: laptop, online: false })).rejects.toThrow('No synced copy');
    expect(readFile).not.toHaveBeenCalled();
  });
});
