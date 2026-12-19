import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../store.js', () => ({ useStore: { getState: () => ({ pushToast: toast }) } }));
import { CopyLinkButton, copyArtifactLink, downloadCopy } from './ArtifactLinkMenu.js';

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('copy link', () => {
  it('puts the https link that opens the file in Nekko Agent on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyArtifactLink('/Users/me/nekko-designs/a b.html');
    expect(writeText).toHaveBeenCalledWith('https://app.nekkoagent.com/open#path=%2FUsers%2Fme%2Fnekko-designs%2Fa%20b.html');
    expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('Link copied'));
  });

  it('reports a clipboard that refuses', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    await copyArtifactLink('/a.html');
    expect(toast).toHaveBeenCalledWith('error', expect.any(String));
  });

  it('shows a primary Share action', () => {
    const out = renderToStaticMarkup(<CopyLinkButton path="/a.html" />);
    expect(out).toContain('Share');
    expect(out).toContain('btn-primary');
    expect(out).toContain('data-share-open');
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

describe('one link for a shared file', () => {
  it('copies the share link once shared, and opens Share first for an account that can share', async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const ready = { signedIn: true, account: { email: 'p@acme.co', plan: 'pro', canSync: true, features: { libraryCloud: true } } };
    vi.stubGlobal('window', { nekko: { cloudStatus: async () => ready } });
    const needsShare = vi.fn();
    await copyArtifactLink('/w/a.html', needsShare);
    expect(needsShare).toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    // Once shared (and unchanged), Copy link copies the share link.
    mem.set('nekko.shares.v1', JSON.stringify({ '/w/a.html': { id: 'AAAAAAAAAAAAAAAAAAAAAA', key: 'k', revision: 1, digest: 'd', updatedAt: '' } }));
    vi.doMock('../shareService.js', async (orig) => ({ ...(await orig<object>()), refreshShare: async () => null }));
    vi.resetModules();
    const fresh = await import('./ArtifactLinkMenu.js');
    await fresh.copyArtifactLink('/w/a.html', needsShare);
    expect(writeText).toHaveBeenCalledWith('https://app.nekkoagent.com/s/AAAAAAAAAAAAAAAAAAAAAA#k=k');
    vi.doUnmock('../shareService.js');
  });
});

it('downloads the original PDF bytes and filename rather than the empty text field', async () => {
  const link = { download: '', click: vi.fn() };
  const createObjectURL = vi.fn().mockReturnValue('blob:preview');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  vi.stubGlobal('document', { createElement: () => link });
  vi.stubGlobal('window', { nekko: { readFile: async () => ({ binary: true, content: '', pdfBase64: 'JVBERi0A/w==' }) } });
  vi.useFakeTimers();
  try {
    await downloadCopy('C:/demo/report.PDF');
    expect(link.download).toBe('report.PDF');
    expect(link.click).toHaveBeenCalledOnce();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/pdf');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([37, 80, 68, 70, 45, 0, 255]);
    vi.runAllTimers();
  } finally { vi.useRealTimers(); }
});
