// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ArtifactPreview } from './ArtifactPreview.js';

const source = '<p>Summary</p>';
const serve = vi.fn();
const release = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
const sandbox = () => host.querySelector('iframe')?.getAttribute('sandbox');
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  serve.mockReset().mockResolvedValue({ id: 'one', url: 'http://127.0.0.1:5555/one/index.html' });
  release.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('nekko', { serveHtmlPreview: serve, releaseHtmlPreview: release });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('opens just the copy, releases it on stop and restarts on request', async () => {
  await act(async () => root.render(<ArtifactPreview sourceOnly source={source} />));
  expect(serve).toHaveBeenCalledWith('', { internet: false, source });
  expect(sandbox()).toContain('allow-scripts');
  expect(host.querySelector('[data-preview-internet]')).toBeNull();
  await click('[data-preview-stop]');
  expect(release).toHaveBeenCalledWith('one');
  expect(sandbox()).toBe('');
  await click('button');
  expect(sandbox()).toContain('allow-scripts');
  await click('[data-preview-reload]');
  expect(serve).toHaveBeenCalledTimes(3);
});

it('requires explicit opt-in for an external file and never shares its folder', async () => {
  await act(async () => root.render(<ArtifactPreview external source={source} path="/files/input.html" />));
  expect(sandbox()).toBe('');
  expect(serve).not.toHaveBeenCalled();
  await click('button');
  expect(serve).toHaveBeenCalledWith('', { internet: false, source });
  await act(async () => root.render(<ArtifactPreview external source={source} path="/files/other.html" />));
  expect(sandbox()).toBe('');
});

it('never carries internet permission between files or reloads', async () => {
  await act(async () => root.render(<ArtifactPreview source={source} path="/a.html" />));
  await click('[data-preview-internet]');
  expect(serve).toHaveBeenLastCalledWith('/a.html', { internet: true, edit: false });
  await act(async () => root.render(<ArtifactPreview source={source} path="/b.html" />));
  expect(serve).toHaveBeenLastCalledWith('/b.html', { internet: false, edit: false });
  await click('[data-preview-internet]');
  await click('[data-preview-reload]');
  expect(serve).toHaveBeenLastCalledWith('/b.html', { internet: false, edit: false });
});

it('explains refusal and releases a late page after stop', async () => {
  serve.mockRejectedValueOnce(new Error('Host refused'));
  await act(async () => root.render(<ArtifactPreview sourceOnly source={source} />));
  expect(sandbox()).toBe('');
  expect(host.textContent).toContain('Host refused');
  let finish!: (value: unknown) => void;
  serve.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click('button');
  await click('[data-preview-stop]');
  await act(async () => finish({ id: 'late', url: 'http://127.0.0.1:5555/late/' }));
  expect(release).toHaveBeenCalledWith('late');
  expect(sandbox()).toBe('');
});
