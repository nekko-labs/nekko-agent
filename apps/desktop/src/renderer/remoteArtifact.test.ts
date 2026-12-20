import { afterEach, expect, it, vi } from 'vitest';
import { chatArtifacts } from './chatArtifacts.js';
import { filePaneRef, readRemoteOutput, remoteRef, replyBase } from './remoteArtifact.js';

const sessionId = '@laptop01:s_example';
const path = 'nekko-designs/example.html';
afterEach(() => vi.unstubAllGlobals());
it('keeps the same design on a viewer without a workspace and isolates the pane', () => {
  const named = '`' + path + '`';
  const [host] = chatArtifacts(named, replyBase('s_example', '/source'));
  const [remote] = chatArtifacts(named, replyBase(sessionId));
  expect(remote).toEqual({ ...host, path });
  expect(remoteRef(filePaneRef(path, sessionId))).toEqual({ sessionId, path });
  expect(filePaneRef(path, 'local')).toBe(path);
});
it('reads only from the chat, including a unique nested design after merge', async () => {
  const readScopedFile = vi.fn().mockRejectedValueOnce(Error('not-found: moved')).mockResolvedValue({ content: 'ok' });
  const searchScopedFiles = vi.fn().mockResolvedValue({ complete: true, hits: [{ name: 'example.html', path: 'project/' + path }] });
  vi.stubGlobal('window', { nekko: { readScopedFile, searchScopedFiles } });
  expect(await readRemoteOutput(sessionId, path)).toEqual({ content: 'ok' });
  expect(readScopedFile).toHaveBeenLastCalledWith({ sessionId }, 'project/' + path, expect.anything());
  await expect(readRemoteOutput(sessionId, '../private')).rejects.toThrow();
  expect(readScopedFile).toHaveBeenCalledTimes(2);
});
it('finds a design one project down when the chat folder is too big to search', async () => {
  const readScopedFile = vi.fn(async (_root: unknown, rel: string) => {
    if (rel === 'nekko-brain/' + path) return { name: 'example.html', content: 'design' };
    throw Error('not-found: ' + rel);
  });
  const listScopedFiles = vi.fn().mockResolvedValue({ entries: [
    { name: 'nekko-agent', path: 'nekko-agent', dir: true }, { name: 'nekko-brain', path: 'nekko-brain', dir: true },
    { name: 'node_modules', path: 'node_modules', dir: true }, { name: 'notes.md', path: 'notes.md', dir: false },
  ] });
  // A search of ~/code stops early, so it can never prove a match is unique.
  const searchScopedFiles = vi.fn().mockResolvedValue({ complete: false, truncated: true, hits: [] });
  vi.stubGlobal('window', { nekko: { readScopedFile, listScopedFiles, searchScopedFiles } });
  expect(await readRemoteOutput(sessionId, './' + path)).toEqual({ name: 'example.html', content: 'design' });
  expect(searchScopedFiles).not.toHaveBeenCalled();
  expect(readScopedFile).not.toHaveBeenCalledWith({ sessionId }, 'node_modules/' + path, expect.anything());
});
it('does not guess between two projects that both have the design', async () => {
  const readScopedFile = vi.fn(async (_root: unknown, rel: string) => {
    if (rel.endsWith('/' + path)) return { content: rel };
    throw Error('not-found: ' + rel);
  });
  const listScopedFiles = vi.fn().mockResolvedValue({ entries: [{ name: 'a', path: 'a', dir: true }, { name: 'b', path: 'b', dir: true }] });
  const searchScopedFiles = vi.fn().mockResolvedValue({ complete: false, truncated: true, hits: [] });
  vi.stubGlobal('window', { nekko: { readScopedFile, listScopedFiles, searchScopedFiles } });
  await expect(readRemoteOutput(sessionId, path)).rejects.toThrow('No unique file in this chat');
});
