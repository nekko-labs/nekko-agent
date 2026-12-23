import { afterEach, expect, it, vi } from 'vitest';
import { saveArtifact } from './artifactDownload.js';
import { readRemoteOutput } from '../remoteArtifact.js';

vi.mock('../remoteArtifact.js', () => ({ readRemoteOutput: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const setItem = vi.fn();
  const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => {}) };
  const showSaveFilePicker = vi.fn(async () => ({ createWritable: async () => stream }));
  vi.stubGlobal('window', { showSaveFilePicker });
  vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem });
  return { setItem, stream, showSaveFilePicker };
}

it('writes in chunks, ignores double clicks and remembers only a completed close', async () => {
  const { setItem, stream, showSaveFilePicker } = setup();
  stream.close.mockImplementation(() => expect(setItem).not.toHaveBeenCalled());
  const first = saveArtifact('report.md', 'a'.repeat(300000));
  await saveArtifact('report.md', 'duplicate');
  await first;
  expect(showSaveFilePicker).toHaveBeenCalledOnce();
  expect(stream.write.mock.calls.map(([b]) => b.size)).toEqual([262144, 37856]);
  expect(setItem).toHaveBeenCalledOnce();
});

it('does not remember cancellation or a failed close and allows retry', async () => {
  const { setItem, stream, showSaveFilePicker } = setup();
  showSaveFilePicker.mockRejectedValueOnce(new DOMException('Canceled', 'AbortError'));
  const save = () => saveArtifact('retry.txt', 'hello');
  await save();
  expect(stream.write).not.toHaveBeenCalled();
  stream.close.mockRejectedValueOnce(new Error('disk full'));
  await expect(save()).rejects.toThrow('disk full');
  expect(setItem).not.toHaveBeenCalled();
  await save();
  expect(setItem).toHaveBeenCalledOnce();
});

it('never saves a partial remote preview or falls back to local reads', async () => {
  const { setItem, stream } = setup();
  vi.mocked(readRemoteOutput).mockResolvedValueOnce({ name: 'a', path: 'a', size: 20, hash: null, mtime: null, editable: false, kind: 'text', content: 'partial', truncated: true });
  await expect(saveArtifact('a', undefined, 'remote')).rejects.toThrow('Incomplete');
  expect(stream.write).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});
