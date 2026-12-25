import type { WebContents } from 'electron';

/** A frame inside the window about to load another page. Addresses are pages the frame really shows. */
export interface FrameNavigation {
  /** The page the frame is on now; for a `blob:`, `data:` or `about:` page, the page that made it. */
  from: string;
  to: string;
  /** The page that asked, when it is known. */
  initiator: string | null;
  /** The app's own page asked (it set the frame's address), not something inside a frame. */
  byApp: boolean;
}

type Frame = { url: string; frameTreeNodeId: number; parent: Frame | null };
type FrameEvent = { isMainFrame?: boolean; url: string; frame?: Frame | null; initiator?: Frame | null; preventDefault(): void };

/** An address that says nothing about who made the page. */
const NAMELESS = /^(?:blob|data|about):|^$/i;

/**
 * Asks `allow` about every navigation and redirect of a frame inside the
 * window, and stops the ones it refuses. A content policy can't: a frame
 * leaving for another address is not a fetch, and the address can carry data.
 */
export function guardFrames(contents: Pick<WebContents, 'on'>, allow: (nav: FrameNavigation) => boolean): void {
  // The last real address of each frame, so a page can't shed it by moving to a blob: of its own first.
  const homes = new Map<number, string>();
  const page = (frame: Frame | null | undefined) => (frame ? (NAMELESS.test(frame.url) ? homes.get(frame.frameTreeNodeId) ?? frame.url : frame.url) : '');
  const guard = (event: FrameEvent) => {
    if (event.isMainFrame) return;
    const byApp = !!event.initiator && !event.initiator.parent;
    const from = page(event.frame);
    if (!allow({ from, to: event.url, initiator: event.initiator ? page(event.initiator) : null, byApp })) {
      event.preventDefault();
      return;
    }
    if (!event.frame) return;
    if (!NAMELESS.test(event.url)) homes.set(event.frame.frameTreeNodeId, event.url);
    else if (byApp) homes.delete(event.frame.frameTreeNodeId);
  };
  contents.on('will-frame-navigate', guard as never);
  contents.on('will-redirect', guard as never);
  // The window's page is new: every frame it had is gone.
  contents.on('did-navigate', () => homes.clear());
}
