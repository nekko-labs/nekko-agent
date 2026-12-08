import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../store.js', () => ({ useStore: { getState: () => ({ pushToast: toast }) } }));
import { CopyLinkButton, copyArtifactLink } from './ArtifactLinkMenu.js';

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('copy link', () => {
  it('puts the https link that opens the file in Nekko Agent on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyArtifactLink('/Users/me/nekko-designs/a b.html');
    expect(writeText).toHaveBeenCalledWith('https://nekkoagent.com/open#path=%2FUsers%2Fme%2Fnekko-designs%2Fa%20b.html');
    expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('Link copied'));
  });

  it('reports a clipboard that refuses', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    await copyArtifactLink('/a.html');
    expect(toast).toHaveBeenCalledWith('error', expect.any(String));
  });

  it('shows a visible Copy link button', () => {
    const out = renderToStaticMarkup(<CopyLinkButton path="/a.html" />);
    expect(out).toContain('Copy link');
    expect(out).toContain('data-copy-link');
  });
});

describe('share', () => {
  it('the header offers one Share button, no Copy link of its own', async () => {
    const { ShareButton } = await import('./ArtifactLinkMenu.js');
    const out = renderToStaticMarkup(<ShareButton path="/a.html" />);
    expect(out).toContain('data-share-open');
    expect(out).toContain('btn-primary');
    expect(out).not.toContain('Copy link');
  });

  it('the panel says who can open the file and copies the one link', async () => {
    vi.stubGlobal('window', { nekko: {} });
    const { SharePanel } = await import('./ArtifactLinkMenu.js');
    const out = renderToStaticMarkup(<SharePanel path="/w/checkout-design.html" onClose={() => {}} />);
    expect(out).toContain('Share “checkout-design.html”');
    expect(out).toContain('Only you');
    expect(out).toContain('data-share-copy');
  });
});
