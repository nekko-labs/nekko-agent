import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppSettings } from '@nekko-agent/shared';
import { BrowserSettings, blockedSites, siteFromInput, withoutDownloadSite } from './BrowserSettings.js';

const api = { webTaskSites: vi.fn(async () => ['fly.io']), webTaskSignOut: vi.fn(async () => {}) };
const render = (settings: Partial<AppSettings>, shell: typeof api | Record<string, never> = api) =>
  renderToStaticMarkup(<BrowserSettings settings={settings as AppSettings} update={vi.fn()} api={shell} />);

it('reads a site the way a person types one', () => {
  expect(siteFromInput(' https://www.Fly.io/dashboard?x=1 ')).toBe('fly.io');
  expect(siteFromInput('app.vercel.com:443')).toBe('app.vercel.com');
  for (const bad of ['', 'localhost', 'not a site', '*.com', 'a..b', '-a.com', 'http://']) expect(siteFromInput(bad)).toBeNull();
});

it('adds to and takes from the never-use list without repeats', () => {
  expect(blockedSites(undefined, 'fly.io', true)).toEqual(['fly.io']);
  expect(blockedSites(['fly.io', 'a.com'], 'fly.io', true)).toEqual(['a.com', 'fly.io']);
  expect(blockedSites(['fly.io', 'a.com'], 'fly.io', false)).toEqual(['a.com']);
});

it('takes back one always-from-this-site choice and keeps the rest', () => {
  expect(withoutDownloadSite({ safeFiles: true, sites: ['fly.io', 'vercel.com'] }, 'fly.io')).toEqual({ safeFiles: true, sites: ['vercel.com'] });
  expect(withoutDownloadSite(undefined, 'fly.io')).toEqual({ sites: [] });
});

it('shows the never-use list and the download choices from settings', () => {
  const html = render({ webTaskBlockedSites: ['bank.example'], webTaskDownloads: { safeFiles: true, sites: ['vercel.com'] } });
  expect(html).toContain('data-blocked-site="bank.example"');
  expect(html).toContain('Allow again');
  expect(html).toContain('data-download-site="vercel.com"');
  expect(html).toContain('Ask again');
  expect(html).toContain('Programs, installers, scripts and archives always ask');
  expect(html).toContain('never synced');
});

it('says so where the sign-ins cannot be read, instead of an empty list', () => {
  const html = render({}, {});
  expect(html).toContain('Open Nekko Agent on the computer itself');
  expect(html).not.toContain('Sign out of all');
});
