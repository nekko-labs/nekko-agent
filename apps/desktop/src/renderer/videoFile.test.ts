import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatArtifacts } from './chatArtifacts.js';
import { localVideoPath, readVideo } from './videoFile.js';

const part = (text: string, size: number, modified = 1) => ({ state: 'ok' as const, mime: 'video/webm', size, modified, bytesBase64: btoa(text) });
const host = (...answers: unknown[]) => {
  const readVideoPart = vi.fn();
  for (const a of answers) readVideoPart.mockResolvedValueOnce(a);
  vi.stubGlobal('window', { nekko: { readVideoPart } });
  return readVideoPart;
};
afterEach(() => vi.unstubAllGlobals());

describe('readVideo', () => {
  it('joins the parts in order and reports how far it is', async () => {
    const read = host(part('abc', 5), part('de', 5));
    const seen: number[] = [];
    const blob = await readVideo('/a.webm', { onPart: (n) => seen.push(n) });
    expect(await blob!.text()).toBe('abcde');
    expect(blob!.type).toBe('video/webm');
    expect(read.mock.calls).toEqual([['/a.webm', 0], ['/a.webm', 3]]);
    expect(seen).toEqual([3, 5]);
  });
  it('starts over when the file changes, so two versions are never joined', async () => {
    host(part('abc', 5), part('XX', 5, 2), part('vwxyz', 5, 2));
    expect(await (await readVideo('/a.webm'))!.text()).toBe('vwxyz');
  });
  it('gives up on a file that never stops changing', async () => {
    host(part('a', 5, 1), part('b', 5, 2), part('a', 5, 3), part('b', 5, 4));
    await expect(readVideo('/a.webm')).rejects.toMatchObject({ reason: 'failed' });
  });
  it('leaves a big one for the person to ask for', async () => {
    const read = host(part('abc', 50));
    expect(await readVideo('/a.webm', { limit: 10 })).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each([[{ state: 'missing' }, 'missing'], [{ state: 'unsupported' }, 'unsupported'], [part('a', 2e9), 'too-large'], [part('', 5), 'failed']])('says why not: %o', async (answer, reason) => {
    host(answer);
    await expect(readVideo('/a.webm')).rejects.toMatchObject({ reason });
  });
});

describe('videos in a reply', () => {
  it('only local files count', () => {
    expect(localVideoPath('/out/a.webm')).toBe('/out/a.webm');
    expect(localVideoPath('out/a.MP4', '/p')).toBe('/p/out/a.MP4');
    for (const src of ['https://x/a.webm', '//server/a.webm', 'a.webm', '/a.txt']) expect(localVideoPath(src)).toBeNull();
  });
  it('each linked recording is a card, one the reply shows itself is not', () => {
    const found = chatArtifacts('- [Storage](/r/motion-storage.webm)\n- [Fleet](/r/motion-fleet.webm)\n\n![Demo](/r/demo.mp4)\n[Far](https://x/a.mp4)');
    expect(found.map((a) => [a.title, a.path, !!a.inlineImage])).toEqual([['Storage', '/r/motion-storage.webm', false], ['Fleet', '/r/motion-fleet.webm', false], ['Demo', '/r/demo.mp4', true]]);
  });
});
