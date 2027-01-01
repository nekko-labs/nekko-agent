import type { Session } from 'electron';

/** The app, as YouTube asks an app to name itself: its id as an https address (developers.google.com/youtube/terms/required-minimum-functionality). */
const APP = 'https://dev.nekkolabs.nekkoagent';

/**
 * YouTube's player (error 153) and TikTok's refuse to play for a page that sends no
 * referrer, and the packaged app's own page is a file, which has none. Only their
 * players' own pages get one, and only when it has none: it names the app, never a person or a chat.
 */
export function nameAppToPlayers(session: Pick<Session, 'webRequest'>): void {
  session.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.tiktok.com/player/*'] }, (details, callback) => {
    const headers = details.requestHeaders;
    const named = Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'referer' && value);
    callback({ requestHeaders: named || details.resourceType !== 'subFrame' ? headers : { ...headers, Referer: `${APP}/` } });
  });
}
