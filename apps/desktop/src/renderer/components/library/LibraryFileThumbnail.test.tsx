// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryFileThumbnail } from './LibraryFileThumbnail.js';
import { TilePreview } from './TilePreview.js';
import { remoteEntries } from './librarySyncState.js';

const png = 'data:image/png;base64,AAAA';
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('does not look up folded rows or remote paths and rejects external thumbnails', async () => {
  const get = vi.fn(async () => png);
  const serve = vi.fn();
  const read = vi.fn();
  vi.stubGlobal('nekko', { libraryThumbGet: get, serveHtmlPreview: serve, readFile: read });
  await act(async () => root.render(<>
    <LibraryFileThumbnail kind="doc" path="/folded.md" revision={1} enabled={false} />
    <LibraryFileThumbnail kind="image" path="/remote.png" revision={1} enabled thumbnailData={null} />
    <TilePreview kind="design" path="/remote.html" ext="html" revision={1} enabled thumbnailData="https://example.invalid/preview.png" />
  </>));
  expect(get).not.toHaveBeenCalled();
  expect(serve).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(host.querySelector('img,iframe')).toBeNull();
});

it('captures an already synced design offline, without a live iframe or a read of the original', async () => {
  const path = 'C:/data/cloud/library/0123456789abcdef0123456789abcdef/design.html';
  const record = { path, originalPath: '/other/design.html', device: 'Laptop', deviceId: 'laptop', id: 'f', title: 'Design', chat: '', kind: 'design', size: 500, modifiedAt: 3 };
  const [copy, large, original, outside] = remoteEntries([record, { ...record, thumbOnly: true }, { ...record, originalPath: path }, { ...record, path: 'C:/private/design.html' }]);
  expect([copy, large, original, outside].map((r) => r.hasCloudCopy)).toEqual([true, false, false, false]);
  const serve = vi.fn(async () => ({ id: 'test', url: 'http://127.0.0.1:3000/' }));
  const release = vi.fn(async () => {});
  const capture = vi.fn(async () => png);
  vi.stubGlobal('nekko', { serveHtmlPreview: serve, releaseHtmlPreview: release, libraryThumbCapture: capture });
  await act(async () => root.render(<TilePreview kind="design" path={copy.path} ext="html" revision={3} enabled offlineCopy />));
  expect(serve).toHaveBeenCalledExactlyOnceWith(path, { internet: false, controls: true });
  expect(capture).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:3000/');
  expect(release).toHaveBeenCalledExactlyOnceWith('test');
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.querySelector('img')?.src).toBe(png);
});

it('shares the same revision between row and HTML tile, and ignores stale results', async () => {
  let finishOld!: (value: string | null) => void;
  const get = vi.fn((_path: string, revision: number) => revision === 1
    ? new Promise<string | null>((resolve) => { finishOld = resolve; })
    : Promise.resolve(png));
  const serve = vi.fn();
  vi.stubGlobal('nekko', { libraryThumbGet: get, serveHtmlPreview: serve });
  const pair = (revision: number) => <>
    <LibraryFileThumbnail kind="design" path="/versioned.html" revision={revision} enabled />
    <TilePreview kind="design" path="/versioned.html" ext="html" revision={revision} enabled />
  </>;
  await act(async () => root.render(pair(1)));
  expect(get.mock.calls).toEqual([['/versioned.html', 1]]);
  await act(async () => root.render(pair(2)));
  expect(get.mock.calls).toEqual([['/versioned.html', 1], ['/versioned.html', 2]]);
  expect(host.querySelectorAll('img')).toHaveLength(2);
  await act(async () => finishOld('data:image/png;base64,BBBB'));
  expect([...host.querySelectorAll('img')].map((img) => img.src)).toEqual([png, png]);
  expect(serve).not.toHaveBeenCalled();
});
