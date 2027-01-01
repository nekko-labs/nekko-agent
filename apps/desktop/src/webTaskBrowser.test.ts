import { expect, it } from 'vitest';
import { controlArguments, sessionArgument, siteArgument, sitesOfCookies } from './webTaskBrowser.js';

it('lists the sites a cookie jar holds, as a person would name them', () => {
  expect(sitesOfCookies([{ domain: '.fly.io' }, { domain: 'www.fly.io' }, { domain: 'Vercel.com' }, { domain: 'app.vercel.com' }, { domain: '' }, {}, { domain: 'bad host' }]))
    .toEqual(['app.vercel.com', 'fly.io', 'vercel.com']);
  expect(sitesOfCookies(Array.from({ length: 300 }, (_, i) => ({ domain: `s${i}.example` })))).toHaveLength(200);
});

it('takes a plain host or nothing from Settings, and refuses anything else', () => {
  expect(siteArgument(undefined)).toBeUndefined();
  expect(siteArgument(null)).toBeUndefined();
  expect(siteArgument('fly.io')).toBe('fly.io');
  for (const bad of ['', 'https://fly.io', 'fly.io/x', '*.io', 'a b', 5, {}, '.fly.io', 'x'.repeat(300)]) expect(() => siteArgument(bad)).toThrow('Not a site.');
});

it('takes only a chat id and one of the four controls from the chat', () => {
  expect(controlArguments('chat-1', 'takeOver')).toEqual({ sessionId: 'chat-1', op: 'takeOver' });
  for (const op of ['signOut', 'evaluate', '', null, 3]) expect(() => controlArguments('chat-1', op)).toThrow('Not a web task control.');
  for (const id of ['', null, 7, 'x'.repeat(201)]) expect(() => sessionArgument(id)).toThrow('Not a chat.');
});
