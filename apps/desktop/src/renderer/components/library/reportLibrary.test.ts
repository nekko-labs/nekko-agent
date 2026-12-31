import { afterEach, expect, it, vi } from 'vitest';
import { reportLibrary } from './reportLibrary.js';

const cache = vi.hoisted(() => ({
  peek: vi.fn((_path: string) => null as string | null),
  compact: vi.fn(async (url: string) => url),
  stop: vi.fn(),
  notify: (_path: string, _rev: number) => {},
}));
vi.mock('./thumbnailCache.js', () => ({
  diskThumbnails: { peek: cache.peek }, syncThumbnail: cache.compact,
  onThumbnail: (cb: typeof cache.notify) => { cache.notify = cb; return cache.stop; },
}));
const files = Array.from({ length: 20 }, (_, i) => ({ path: `/d${i}.html`, title: 'Design', kind: 'design', chat: '', thumbnailRevision: 42 }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('reports the list once then batches only late local pictures at the right revision', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async (_batch: unknown[]) => {});
  const stop = reportLibrary(files, send);
  await vi.advanceTimersByTimeAsync(801);
  expect(send).toHaveBeenCalledExactlyOnceWith(files);
  cache.peek.mockReturnValue('still');
  cache.notify('/another-computer.html', 42);
  cache.notify(files[0].path, 41);
  await vi.advanceTimersByTimeAsync(401);
  expect(send).toHaveBeenCalledTimes(1);
  for (const f of files) cache.notify(f.path, 42);
  await vi.advanceTimersByTimeAsync(810);
  expect(send.mock.calls.map(([batch]) => batch.length)).toEqual([20, 16, 4]);
  expect(send.mock.calls[2][0][0]).toEqual({ ...files[16], thumbnailData: 'still' });
  cache.notify(files[0].path, 42);
  await vi.advanceTimersByTimeAsync(500);
  expect(send).toHaveBeenCalledTimes(3);
  stop();
  expect(cache.stop).toHaveBeenCalledOnce();
});

it('drops work when sync closes during conversion', async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  cache.peek.mockReturnValue('still');
  const stop = reportLibrary(files, send);
  cache.compact.mockImplementationOnce(async (url) => { stop(); return url; });
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).not.toHaveBeenCalled();
});
