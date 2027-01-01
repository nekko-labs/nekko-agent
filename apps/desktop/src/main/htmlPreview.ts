import { app, ipcMain, type WebContents } from 'electron';
import { guardFrames } from './frameGuard.js';
import { HTML_PREVIEW_CHANNELS, type HtmlPreviewServed } from '@nekko-agent/shared';
import { createHtmlPreviewServer, HtmlPreviewRefusal, probeLoopbackLink } from '@nekko-agent/profile/html-preview';

/**
 * Local HTML pages served with their folder for the app's own frames (Library
 * and the file pane), on loopback only. The renderer frames the URL with
 * `sandbox="allow-scripts"`; the server's policy keeps the page off the
 * network unless the preview allowed it. See `@nekko-agent/profile/html-preview`.
 */
export function registerHtmlPreview(authorized: (sender: WebContents) => boolean): HtmlPreviewPages {
  const server = createHtmlPreviewServer({ host: '127.0.0.1' });
  let servedPort: number | undefined;

  const check = (sender: WebContents, frame: unknown) => {
    if (!authorized(sender) || frame !== sender.mainFrame) throw new Error('Preview requires the application main frame.');
  };
  ipcMain.handle(HTML_PREVIEW_CHANNELS.serve, async (event, path: unknown, options: unknown): Promise<HtmlPreviewServed> => {
    check(event.sender, event.senderFrame);
    const flag = (name: 'internet' | 'controls' | 'edit') => typeof options === 'object' && options !== null && (options as Record<string, unknown>)[name] === true;
    try {
      const source = typeof options === 'object' && options !== null && 'source' in options ? options.source : undefined;
      const served = await server.serve(path as string, { internet: flag('internet'), controls: flag('controls'), edit: flag('edit'), ...(typeof source === 'string' ? { source } : {}) });
      servedPort = served.port;
      return { id: served.id, url: `http://127.0.0.1:${served.port}${served.path}` };
    } catch (e) {
      throw new Error(e instanceof HtmlPreviewRefusal ? e.message : 'The preview server could not start.');
    }
  });
  ipcMain.handle(HTML_PREVIEW_CHANNELS.release, async (event, id: unknown) => {
    check(event.sender, event.senderFrame);
    server.release(id as string);
  });
  ipcMain.handle(HTML_PREVIEW_CHANNELS.alive, async (event, id: unknown) => {
    check(event.sender, event.senderFrame);
    return typeof id === 'string' && server.hasPage(id);
  });
  ipcMain.handle(HTML_PREVIEW_CHANNELS.probe, async (event, url: unknown) => {
    check(event.sender, event.senderFrame);
    return probeLoopbackLink(url);
  });
  app.once('will-quit', () => { void server.close(); });

  const idOf = (url: string): string | null => {
    const prefix = `http://127.0.0.1:${servedPort}/`;
    return servedPort !== undefined && url.startsWith(prefix) ? url.slice(prefix.length).split(/[/?#]/)[0] : null;
  };
  return {
    served: (url) => { const id = idOf(url); return !!id && server.hasPage(id); },
    pageOf: (url) => { const id = idOf(url); return id === null ? null : { id, internet: server.allowsInternet(id) }; },
  };
}

export interface HtmlPreviewPages {
  /** This server issued the address and still serves its page (the thumbnail capture checks this). */
  served: (url: string) => boolean;
  /** The preview an address belongs to, served or already let go of; null for any other address. */
  pageOf: (url: string) => { id: string; internet: boolean } | null;
}

/**
 * Keeps a preview that may not use the internet on its own folder's pages.
 * Main can't tell a clicked link from a script's `location = …`, so neither
 * leaves the preview; only the app's own page points the frame elsewhere.
 */
export function guardPreviewFrames(contents: Pick<WebContents, 'on'>, pageOf: HtmlPreviewPages['pageOf']): void {
  guardFrames(contents, (nav) => {
    if (nav.byApp) return true;
    const to = pageOf(nav.to);
    for (const url of [nav.from, nav.initiator ?? '']) {
      const page = pageOf(url);
      if (page && !page.internet && to?.id !== page.id && !/^(?:blob|data|about):/i.test(nav.to)) return false;
    }
    return true;
  });
}
