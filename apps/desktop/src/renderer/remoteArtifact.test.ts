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
