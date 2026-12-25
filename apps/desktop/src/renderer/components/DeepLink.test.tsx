// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { artifactLink } from '../artifactLinks.js';
import { useStore } from '../store.js';
import { DeepLinkListener } from './DeepLink.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('a link to a file on another computer', () => {
  let root: Root, open: (url: string) => void;
  const listDir = vi.fn(), openInLibrary = vi.fn();
  const NAS = '\\\\nas\\share\\a.html';
  const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;

  beforeEach(async () => {
    listDir.mockReset().mockResolvedValue([{ name: 'a.html', path: NAS, isDir: false }]);
    openInLibrary.mockReset();
    Object.assign(window, { nekko: { listDir, onDeepLink: (cb: (url: string) => void) => { open = cb; return () => undefined; } } });
    useStore.setState({ openInLibrary });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root.render(<DeepLinkListener />));
  });
  afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

  it('names the computer and touches nothing until the person opens it', async () => {
    await act(async () => open(artifactLink(NAS)));
    expect(document.body.textContent).toContain('Open a file from nas?');
    expect(listDir).not.toHaveBeenCalled();
    expect(openInLibrary).not.toHaveBeenCalled();
    await act(async () => button('Open').click());
    expect(listDir).toHaveBeenCalled();
    expect(openInLibrary).toHaveBeenCalledWith(NAS);
  });

  it('touches nothing when the person says not now', async () => {
    await act(async () => open(artifactLink(NAS)));
    await act(async () => button('Not now').click());
    expect(document.body.textContent).not.toContain('nas');
    expect(listDir).not.toHaveBeenCalled();
  });

  it('opens a file on this computer without asking', async () => {
    listDir.mockResolvedValue([{ name: 'a.html', path: '/home/me/a.html', isDir: false }]);
    await act(async () => open(artifactLink('/home/me/a.html')));
    expect(openInLibrary).toHaveBeenCalledWith('/home/me/a.html');
  });
});
