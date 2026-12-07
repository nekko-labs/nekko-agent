import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../store.js', () => ({ useStore: { getState: () => ({ pushToast: toast }) } }));
import { CopyLinkButton, copyArtifactLink } from './ArtifactLinkMenu.js';

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('copy link', () => {
  it('puts the Library link on the clipboard and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyArtifactLink('/Users/me/nekko-designs/a b.html');
    expect(writeText).toHaveBeenCalledWith('nekko-agent://library/open?path=%2FUsers%2Fme%2Fnekko-designs%2Fa%20b.html');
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
