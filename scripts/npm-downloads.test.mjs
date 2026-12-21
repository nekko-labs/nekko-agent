import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, dailyEvent, send } from './npm-downloads.mjs';

const now = Date.parse('2026-01-05T00:01Z');
const response = async url => {
  assert.match(url, /range\/2025-12-28:2026-01-03\//);
  const downloads = Array.from({ length: 7 }, (_, i) => ({
    day: new Date(Date.UTC(2025, 11, 28 + i)).toISOString().slice(0, 10), downloads: i,
  }));
  return Response.json({ package: url.split('/').at(-1), downloads });
};

test('two entry packages, stable identities across retries, no person profiles', async () => {
  const batch = await collect(now, response);
  assert.equal(new Set(batch.map(e => e.uuid)).size, 14);
  assert.deepEqual(batch, await collect(now, response));
  assert.equal(batch[0].properties.downloads, 0);
  assert.equal(batch.at(-1).timestamp, '2026-01-03T00:00:00.000Z');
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
  assert.equal((await collect(now, url => url.endsWith('web-ui') ? missing() : response(url))).length, 7);
  await assert.rejects(collect(now, missing), /404/);
  await assert.rejects(collect(now, () => Response.json({})), /Unexpected/);
  assert.throws(() => dailyEvent('nekko-agent', '2026-01-01', -1), /Invalid/);
  await assert.rejects(send([], () => Response.json({ status: 0 })), /failed/);
});
