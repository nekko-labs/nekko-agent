import { describe, expect, it, vi } from 'vitest';
import { nameAppToPlayers } from './embedReferrer.js';

describe('nameAppToPlayers', () => {
  const ask = (details: object) => {
    const onBeforeSendHeaders = vi.fn();
    nameAppToPlayers({ webRequest: { onBeforeSendHeaders } } as never);
    const [filter, handler] = onBeforeSendHeaders.mock.calls[0];
    const callback = vi.fn();
    handler(details, callback);
    return { filter, headers: callback.mock.calls[0][0].requestHeaders };
  };
  it('names the app to the player page when it has no referrer', () => {
    const { filter, headers } = ask({ resourceType: 'subFrame', requestHeaders: { Accept: '*/*' } });
    expect(filter).toEqual({ urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.tiktok.com/player/*'] });
    expect(headers).toEqual({ Accept: '*/*', Referer: 'https://dev.nekkolabs.nekkoagent/' });
  });
  it('leaves a referrer that is there, and any other request, alone', () => {
    expect(ask({ resourceType: 'subFrame', requestHeaders: { referer: 'http://127.0.0.1:7777/' } }).headers).toEqual({ referer: 'http://127.0.0.1:7777/' });
    expect(ask({ resourceType: 'mainFrame', requestHeaders: {} }).headers).toEqual({});
  });
});
