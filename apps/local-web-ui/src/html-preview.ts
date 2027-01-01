import { HTML_PREVIEW_CHANNELS, type HtmlPreviewServed } from '@nekko-agent/shared';
import { createHtmlPreviewServer, HtmlPreviewRefusal, probeLoopbackLink, type HtmlPreviewServerOptions } from '@nekko-agent/profile/html-preview';

/**
 * The Local Web UI's answer to the HTML preview channels: pages are served on
 * a port of their own beside the UI (never on the UI's origin, which would
 * hand a page's scripts the API), at the host name the browser used to reach
 * the UI. Requests reach here through `/api/:channel`, behind the same token
 * and origin checks as every engine call. A browser can't stop a frame from
 * leaving for another address, so the server holds each offline page itself.
 */
export function localHtmlPreview(options: HtmlPreviewServerOptions) {
  const server = createHtmlPreviewServer({ ...options, contain: true });
  return {
    async call(channel: string, args: unknown[], hostHeader: string | undefined): Promise<HtmlPreviewServed | null> {
      if (channel === HTML_PREVIEW_CHANNELS.release) {
        server.release(args[0] as string);
        return null;
      }
      const opts = args[1];
      const flag = (name: 'internet' | 'controls' | 'edit') => typeof opts === 'object' && opts !== null && (opts as Record<string, unknown>)[name] === true;
      let hostname: string;
      try {
        hostname = new URL(`http://${hostHeader ?? ''}`).hostname;
      } catch {
        throw new Error('The preview needs the address this page was opened at.');
      }
      if (!hostname) throw new Error('The preview needs the address this page was opened at.');
      try {
        const source = typeof opts === 'object' && opts !== null && 'source' in opts ? opts.source : undefined;
        const served = await server.serve(args[0] as string, { internet: flag('internet'), controls: flag('controls'), edit: flag('edit'), ...(typeof source === 'string' ? { source } : {}) });
        return { id: served.id, url: `http://${hostname}:${served.port}${served.path}` };
      } catch (e) {
        throw new Error(e instanceof HtmlPreviewRefusal ? e.message : 'The preview server could not start.');
      }
    },
    /** The yes-or-no channels: is a served page still served, and does a loopback dev server answer (#4740). */
    async check(channel: string, args: unknown[]): Promise<boolean> {
      if (channel === HTML_PREVIEW_CHANNELS.alive) return typeof args[0] === 'string' && server.hasPage(args[0]);
      if (channel === HTML_PREVIEW_CHANNELS.probe) return probeLoopbackLink(args[0]);
      return false;
    },
    close: () => server.close(),
  };
}
