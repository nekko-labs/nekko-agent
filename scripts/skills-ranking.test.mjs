import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RANKING_SIZE,
  buildIndex,
  hasSkillFolder,
  metadataVerdict,
  pruneHistory,
  rankGains,
  sha256Hex,
  sortAndCap,
  stableStringify,
} from './skills-ranking-lib.mjs';
import { createFixtureClient, createGitHubClient, runPipeline } from './skills-ranking.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TODAY = '2026-12-17';

test('gain over a normal 7-day window uses the snapshot exactly 7 days back', () => {
  const snapshots = { '2026-12-10': { 'a/b': 100 }, [TODAY]: { 'a/b': 120 } };
  assert.deepEqual(rankGains(snapshots, TODAY, 7), [{ repo: 'a/b', stars: 120, gained: 20, windowDays: 7 }]);
});

test('base is the latest snapshot not after the target, and windowDays is the real length', () => {
  const snapshots = {
    '2026-12-07': { 'a/b': 90 },
    '2026-12-08': { 'a/b': 95 },
    '2026-12-14': { 'a/b': 110 },
    [TODAY]: { 'a/b': 120 },
  };
  // target is 2026-12-10: 12-08 is the latest not after it
  assert.deepEqual(rankGains(snapshots, TODAY, 7), [{ repo: 'a/b', stars: 120, gained: 25, windowDays: 9 }]);
});

test('no snapshot old enough falls back to the oldest one and says the window is short', () => {
  const snapshots = { '2026-12-15': { 'a/b': 110 }, [TODAY]: { 'a/b': 120 } };
  assert.deepEqual(rankGains(snapshots, TODAY, 30), [{ repo: 'a/b', stars: 120, gained: 10, windowDays: 2 }]);
});

test('a repo that appears later is measured from its first snapshot, and a brand-new one gains nothing', () => {
  const snapshots = {
    '2026-12-01': { 'old/one': 50 },
    '2026-12-15': { 'old/one': 52, 'late/one': 30 },
    [TODAY]: { 'old/one': 55, 'late/one': 40, 'new/one': 7 },
  };
  const byRepo = Object.fromEntries(rankGains(snapshots, TODAY, 30).map(g => [g.repo, g]));
  assert.deepEqual(byRepo['late/one'], { repo: 'late/one', stars: 40, gained: 10, windowDays: 2 });
  assert.deepEqual(byRepo['new/one'], { repo: 'new/one', stars: 7, gained: 0, windowDays: 0 });
  assert.deepEqual(byRepo['old/one'], { repo: 'old/one', stars: 55, gained: 5, windowDays: 16 });
});

test('a repo missing from the target-day snapshot uses an earlier snapshot that has it', () => {
  const snapshots = {
    '2026-12-08': { 'a/b': 100 },
    '2026-12-10': { 'other/x': 1 },
    [TODAY]: { 'a/b': 130 },
  };
  assert.deepEqual(rankGains(snapshots, TODAY, 7), [{ repo: 'a/b', stars: 130, gained: 30, windowDays: 9 }]);
});

test('rankGains needs a snapshot for today', () => {
  assert.throws(() => rankGains({ '2026-12-10': {} }, TODAY, 7), /no snapshot for 2026-12-17/);
});

test('sort is gained, then stars, then repo name, and the list is capped at 50', () => {
  const entries = [
    { repo: 'b/x', gained: 5, stars: 100 },
    { repo: 'a/x', gained: 5, stars: 100 },
    { repo: 'c/x', gained: 5, stars: 200 },
    { repo: 'd/x', gained: 9, stars: 10 },
  ];
  assert.deepEqual(sortAndCap(entries).map(e => e.repo), ['d/x', 'c/x', 'a/x', 'b/x']);

  const many = Array.from({ length: 60 }, (_, i) => ({ repo: `o/r${String(i).padStart(2, '0')}`, gained: i, stars: 1 }));
  const capped = sortAndCap(many);
  assert.equal(capped.length, RANKING_SIZE);
  assert.equal(capped[0].repo, 'o/r59');
  assert.equal(capped.at(-1).repo, 'o/r10');
});

test('index has the contract keys, every ranking, and the entry shape', () => {
  const snapshots = { '2026-12-10': { 'a/b': 100 }, [TODAY]: { 'a/b': 120 } };
  const index = buildIndex({
    snapshots,
    today: TODAY,
    meta: { 'a/b': { description: 'Skills', license: 'MIT', stars: 120 } },
    generatedAt: '2026-12-17T04:00:00.000Z',
  });
  assert.deepEqual(Object.keys(index).sort(), ['generatedAt', 'rankings', 'schema']);
  assert.equal(index.schema, 1);
  assert.deepEqual(Object.keys(index.rankings).sort(), ['month', 'week', 'year']);
  assert.deepEqual(index.rankings.week, [{
    description: 'Skills',
    gained: 20,
    license: 'MIT',
    repo: 'a/b',
    stars: 120,
    url: 'https://github.com/a/b',
    windowDays: 7,
  }]);
});

test('index file text has sorted keys, 2-space indent and a trailing newline', () => {
  const text = stableStringify({ b: 1, a: { d: [{ z: 1, c: 2 }], c: null } });
  assert.equal(text, '{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "c": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
});

test('sha256 sidecar is the lowercase hex digest of the exact index bytes plus a newline', async () => {
  const fixture = JSON.parse(await readFile(join(here, 'fixtures', 'skills-ranking-dry-run.json'), 'utf8'));
  const result = await runPipeline({
    client: createFixtureClient(fixture),
    today: fixture.today,
    generatedAt: '2026-12-17T04:00:00.000Z',
    history: fixture.history,
  });
  const expected = createHash('sha256').update(Buffer.from(result.indexText, 'utf8')).digest('hex');
  assert.equal(result.shaText, `${expected}\n`);
  assert.match(result.shaText, /^[0-9a-f]{64}\n$/);
  assert.equal(sha256Hex(result.indexText), expected);
  assert.ok(result.indexText.endsWith('\n'));
});

test('metadata filters: each rule and its boundary', () => {
  const base = {
    full_name: 'Owner/Repo',
    archived: false,
    license: { spdx_id: 'MIT' },
    stargazers_count: 20,
    created_at: '2026-11-17T12:00:00Z',
  };
  assert.equal(metadataVerdict(base, TODAY, []), null, 'exactly 30 days old and 20 stars passes');
  assert.equal(metadataVerdict({ ...base, archived: true }, TODAY, []), 'archived');
  assert.equal(metadataVerdict({ ...base, license: null }, TODAY, []), 'no-license');
  assert.equal(metadataVerdict({ ...base, license: { spdx_id: 'NOASSERTION' } }, TODAY, []), 'no-license');
  assert.equal(metadataVerdict({ ...base, stargazers_count: 19 }, TODAY, []), 'too-few-stars');
  assert.equal(metadataVerdict({ ...base, created_at: '2026-11-18T00:00:00Z' }, TODAY, []), 'too-new');
  assert.equal(metadataVerdict(base, TODAY, ['owner/repo']), 'excluded', 'exclusions ignore case');
});

test('a skill collection has SKILL.md inside a folder, not only at the root', () => {
  assert.equal(hasSkillFolder(['SKILL.md', 'README.md']), false);
  assert.equal(hasSkillFolder(['skills/a/SKILL.md']), true);
  assert.equal(hasSkillFolder(['x/y/z/SKILL.md', 'README.md']), true);
  assert.equal(hasSkillFolder([]), false);
});

test('pipeline: rankings, filter skips, exclusions of the fixture, and the history it writes', async () => {
  const fixture = JSON.parse(await readFile(join(here, 'fixtures', 'skills-ranking-dry-run.json'), 'utf8'));
  const logs = [];
  const result = await runPipeline({
    client: createFixtureClient(fixture),
    today: fixture.today,
    generatedAt: '2026-12-17T04:00:00.000Z',
    history: fixture.history,
    log: message => logs.push(message),
  });
  const index = JSON.parse(result.indexText);
  assert.deepEqual(index.rankings.week.map(e => [e.repo, e.gained, e.windowDays]), [
    ['acme/skills-a', 20, 7],
    ['iota/new-entrant', 10, 2],
    ['beta/agent-kit', 2, 7],
  ]);
  assert.deepEqual(index.rankings.month.map(e => [e.repo, e.gained, e.windowDays]), [
    ['acme/skills-a', 40, 30],
    ['beta/agent-kit', 10, 30],
    ['iota/new-entrant', 10, 2],
  ]);
  assert.equal(result.eligible, 3);
  assert.ok(logs.some(line => line.includes('gamma/too-new: too-new')));
  assert.ok(logs.some(line => line.includes('zeta/root-only: no SKILL.md in a folder')));
  const history = JSON.parse(result.historyText);
  assert.deepEqual(Object.keys(history.snapshots[TODAY]).sort(), ['acme/skills-a', 'beta/agent-kit', 'iota/new-entrant']);
});

test('pipeline: a second run on the same day replaces that day, and no candidates publishes nothing', async () => {
  const fixture = JSON.parse(await readFile(join(here, 'fixtures', 'skills-ranking-dry-run.json'), 'utf8'));
  const history = { schema: 1, snapshots: { ...fixture.history.snapshots, [TODAY]: { 'stale/one': 1 } } };
  const result = await runPipeline({ client: createFixtureClient(fixture), today: TODAY, generatedAt: 'x', history });
  assert.equal(JSON.parse(result.historyText).snapshots[TODAY]['stale/one'], undefined);

  await assert.rejects(
    runPipeline({ client: createFixtureClient({ ...fixture, candidates: [] }), today: TODAY, generatedAt: 'x', history }),
    /no candidate repositories/,
  );
});

test('history keeps about 400 days', () => {
  const history = { schema: 1, snapshots: { '2025-11-01': { a: 1 }, '2025-11-20': { a: 2 }, '2026-12-17': { a: 3 } } };
  assert.deepEqual(Object.keys(pruneHistory(history, TODAY).snapshots), ['2025-11-20', '2026-12-17']);
});

function jsonResponse(status, body, headers = {}) {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers });
}

test('client waits for Retry-After on a 429 and then succeeds', async () => {
  const waits = [];
  let calls = 0;
  const client = createGitHubClient({
    token: 't',
    fetchImpl: async () => (calls++ === 0 ? jsonResponse(429, {}, { 'retry-after': '2' }) : jsonResponse(200, { full_name: 'a/b' })),
    sleep: async ms => waits.push(ms),
  });
  assert.deepEqual(await client.getRepo('a/b'), { full_name: 'a/b' });
  assert.deepEqual(waits, [3000]);
});

test('client waits for the reset on an exhausted rate limit, and fails on a plain 403', async () => {
  const waits = [];
  const now = () => 1_000_000;
  let first = true;
  const client = createGitHubClient({
    fetchImpl: async () => {
      if (first) {
        first = false;
        return jsonResponse(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1010' });
      }
      return jsonResponse(200, { ok: true });
    },
    sleep: async ms => waits.push(ms),
    now,
  });
  assert.deepEqual(await client.getRepo('a/b'), { ok: true });
  assert.deepEqual(waits, [11_000]);

  const denied = createGitHubClient({ fetchImpl: async () => jsonResponse(403, {}), sleep: async () => {} });
  await assert.rejects(denied.getRepo('a/b'), /GitHub 403/);
});

test('client stops at the call budget instead of exceeding it', async () => {
  const client = createGitHubClient({ fetchImpl: async () => jsonResponse(200, {}), maxCalls: 2 });
  await client.getRepo('a/b');
  await client.getRepo('a/c');
  await assert.rejects(client.getRepo('a/d'), /call budget of 2/);
});

test('search merges code and topic hits, de-duplicated and sorted', async () => {
  const client = createGitHubClient({
    fetchImpl: async url => {
      const u = new URL(url);
      if (u.pathname === '/search/code') {
        return jsonResponse(200, { items: [{ repository: { full_name: 'z/code' } }, { repository: { full_name: 'a/both' } }] });
      }
      return jsonResponse(200, { items: [{ full_name: 'a/both' }, { full_name: 'm/topic' }] });
    },
  });
  assert.deepEqual(await client.searchCandidates(), ['a/both', 'm/topic', 'z/code']);
});
