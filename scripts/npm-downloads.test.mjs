import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, dailyEvent, send } from './npm-downloads.mjs';

const now = Date.parse('2026-01-05T00:01Z');
const response = async url => {
  if (url.startsWith('https://registry.npmjs.org/')) return Response.json({
    versions: { '1.0.0': {}, '1.1.0': {} },
    time: { created: '2025-11-01T00:00:00.000Z', modified: '2026-01-02T03:04:05.000Z', '1.0.0': '2025-11-01T00:00:00.000Z', '1.1.0': '2026-01-02T03:04:05.000Z' },
  });
  assert.match(url, /range\/2025-12-28:2026-01-03\//);
  const downloads = Array.from({ length: 7 }, (_, i) => ({
    day: new Date(Date.UTC(2025, 11, 28 + i)).toISOString().slice(0, 10), downloads: i,
  }));
  return Response.json({ package: url.split('2026-01-03/')[1], downloads });
};

test('entry packages, engines and publishes, stable identities across retries, no person profiles', async () => {
  const batch = await collect(now, response);
  const of = event => batch.filter(e => e.event === event);
  assert.equal(new Set(batch.map(e => e.uuid)).size, 14 + 28 + 2);
  // Engines stay out of the headline event, so one install is never counted twice.
  assert.deepEqual([...new Set(of('npm_downloads_daily').map(e => e.properties.package_name))], ['nekko-agent', 'nekko-agent-local-web-ui']);
  assert.deepEqual([...new Set(of('npm_engine_downloads_daily').map(e => e.properties.platform))], ['linux-x64', 'linux-arm64', 'win32-x64', 'darwin-arm64']);
  // Only versions published inside the window, at the time npm gives.
  assert.deepEqual(of('npm_version_published').map(e => [e.timestamp, e.properties.version]), Array(2).fill(['2026-01-02T03:04:05.000Z', '1.1.0']));
  // The id the first imports used, so replayed days are not stored twice.
  assert.equal(dailyEvent('nekko-agent', '2026-01-01', 5).uuid, '17753871-7643-5a20-944b-4cc5b13559a7');
  assert.deepEqual(batch, await collect(now, response));
  assert.equal(batch[0].properties.downloads, 0);
  assert.equal(of('npm_downloads_daily').at(-1).timestamp, '2026-01-03T00:00:00.000Z');
  await send(batch, async (url, options) => {
    assert.match(url, /\/batch\/$/);
    const sent = JSON.parse(options.body).batch;
    assert.deepEqual(sent, batch);
    assert.ok(sent.every(e => e.properties.$process_person_profile === false));
    return Response.json({ status: 'Ok' });
  });
});

test('unpublished web package does not block CLI, other failures surface', async () => {
  const missing = () => new Response(null, { status: 404 });
  const events = await collect(now, url => url.endsWith('web-ui') ? missing() : response(url));
  assert.equal(events.filter(e => e.event === 'npm_downloads_daily').length, 7);
  await assert.rejects(collect(now, missing), /404/);
  await assert.rejects(collect(now, () => Response.json({})), /Unexpected/);
  assert.throws(() => dailyEvent('nekko-agent', '2026-01-01', -1), /Invalid/);
  await assert.rejects(send([], () => Response.json({ status: 0 })), /failed/);
});
