import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import handler, { desktopFeed } from '../api/desktop-releases.mjs';

const stable = {
  tag_name: 'v0.11.1009', prerelease: false, published_at: '2026-12-14T21:00:00Z',
  assets: ['latest.yml', 'latest-mac.yml', 'latest-linux.yml'].map(name =>
    ({ name, state: 'uploaded', size: 100, browser_download_url: 'stable/' + name })),
  body: '* New settings by @author in https://github.com/nekko-labs/nekko-agent/pull/34',
};
const nightly = { ...stable, tag_name: 'v0.11.1010', prerelease: true };

test('new nightlies have notes but only Latest supplies installers, even during promotion', () => {
  const feed = desktopFeed(stable, [nightly, { ...stable, prerelease: true },
    { ...nightly, tag_name: 'pr-media-7' }, { ...nightly, draft: true },
    { ...nightly, assets: nightly.assets.slice(1) }]);
  assert.equal(feed.version, stable.tag_name);
  assert.equal(feed.assets['latest.yml'], 'stable/latest.yml');
  assert.deepEqual(feed.builds.map(b => [b.version, b.nightly]), [[nightly.tag_name, true], [stable.tag_name, false]]);
  assert.deepEqual(feed.builds[0].changes, [{ title: 'New settings', pr: '34' }]);
  assert.equal(feed.builds[0].total, 1);
  const busy = { ...stable, body: [1, 2, 3, 4, 5].map(n => stable.body.replace('34', n)).join('\n') };
  const [build] = desktopFeed(busy, []).builds;
  assert.deepEqual([build.changes.length, build.total], [3, 5], 'three are named, all are counted');
  assert.throws(() => desktopFeed(nightly, []));
  assert.throws(() => desktopFeed({ ...stable, assets: [] }, []));
});

test('history failure keeps the stable download, Latest failure leaves the static fallback', async t => {
  const res = { setHeader(k, v) { this[k] = v; }, status(n) { this.code = n; return this; },
    json(body) { this.body = body; }, end() {} };
  const fetch = t.mock.method(globalThis, 'fetch', async url => url.endsWith('/latest')
    ? Response.json(stable) : new Response(null, { status: 403 }));
  await handler({ method: 'GET' }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.builds.length, 1);
  assert.match(res['Cache-Control'], /s-maxage=300/);
  fetch.mock.mockImplementation(async () => { throw Error('timeout'); });
  await handler({ method: 'GET' }, res);
  assert.equal(res.code, 503);
  assert.equal(res['Cache-Control'], 'no-store');
});

test('the first-party download URL is backed by the release feed', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  assert.equal(config.rewrites.find(r => r.source === '/release.json').destination, '/api/desktop-releases');
});
