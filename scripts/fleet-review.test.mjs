import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { configFrom, github, hasVerdict, leaseFor, localReview, modelTarget, parseVerdict,
  reviewPayload, runFleet, verifyDiff } from './fleet-review.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const other = 'c'.repeat(40);
const created_at = '2026-12-01T00:00:00Z';
const now = Date.parse(created_at) + 10_000;
const workers = ['alice', 'bob'];
const repo = 'nekko-labs/nekko-agent';
const pulls = `repos/${repo}/pulls`;
const pr = { number: 42, state: 'open', draft: false, created_at,
  base: { ref: 'main', sha: base, repo: { full_name: repo } },
  head: { sha: head, repo: { full_name: 'contributor/fork' } },
  changed_files: 1, additions: 1, deletions: 1 };
const diff = 'diff --git a/a.txt b/a.txt\nindex 1234567..2345678 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n context\n-old\n+new\n';
const pass = { verdict: 'pass', findings: [] };
const fail = { verdict: 'fail', findings: ['a.txt: Regression in handling empty input.'] };
const env = { NEKKO_FLEET_WORKERS: 'bob, Alice', NEKKO_FLEET_WORKER: 'Alice', NEKKO_FLEET_MODEL: 'local-model',
  NEKKO_FLEET_HYPERGATE_BIN: '/trusted/hypergate', NEKKO_FLEET_GH_BIN: '/managed/gh' };
const submitted = (login, sha = head, verdict = pass) => ({ ...reviewPayload(sha, verdict),
  state: 'COMMENTED', user: { login }, submitted_at: created_at });
const completion = (value, finish_reason = 'stop') => ({ choices: [{ finish_reason,
  message: { role: 'assistant', content: JSON.stringify(value) } }] });

function fixture(options = {}) {
  const calls = [], writes = [], logs = [];
  const time = options.time ?? now;
  const worker = options.worker ?? leaseFor(pr, workers, time).worker;
  let detail = 0, reviews = 0, identity = 0, reviewed = 0;
  const api = (endpoint, args) => {
    calls.push(endpoint);
    if (endpoint === 'user') return { login: options.logins?.[identity++] ?? worker };
    if (endpoint.startsWith(`${pulls}?`)) return options.candidates ?? [pr];
    if (endpoint === `${pulls}/${pr.number}`) return options.details?.[detail++] ?? pr;
    if (endpoint.includes('/compare/')) {
      assert.equal(endpoint, `repos/${repo}/compare/${base}...${head}`);
      assert.deepEqual(args, { diff: true });
      if (options.missingCompare) throw new Error('GitHub read failed');
      return options.diff ?? diff;
    }
    if (endpoint.includes('/reviews?')) return options.reviews?.[reviews++] ?? [];
    assert.equal(endpoint, `${pulls}/${pr.number}/reviews`);
    writes.push(args.payload);
    return options.result ?? { ...submitted(worker), ...args.payload };
  };
  const run = () => runFleet({ config: { workers, worker }, api, publish: options.publish ?? true,
    review: async (patch) => {
      reviewed++;
      assert.equal(patch, diff);
      if (options.badModel) throw new Error('Invalid or unfinished local model verdict');
      return options.verdict ?? pass;
    }, clock: options.clock ?? (() => time), log: (line) => logs.push(line) });
  return { run, calls, writes, logs, reviewed: () => reviewed };
}

test('requires a unique allowlist and trusted CLI paths; normalizes roster order and login case', () => {
  const config = configFrom(env);
  assert.deepEqual(config.workers, workers);
  assert.equal(config.worker, 'alice');
  for (const override of [
    { NEKKO_FLEET_WORKERS: 'alice,Alice' }, { NEKKO_FLEET_WORKER: 'other' },
    { NEKKO_FLEET_GH_BIN: 'gh' }, { NEKKO_FLEET_GITHUB_CREDENTIAL: '--some-flag' },
  ]) assert.throws(() => configFrom({ ...env, ...override }));
});

test('only literal loopback URLs are accepted; localhost does not use DNS', () => {
  const route = '/v1/chat/completions';
  assert.deepEqual(modelTarget(`http://localhost:11500${route}`), { hostname: '127.0.0.1', port: 11500, path: route });
  assert.equal(modelTarget(`http://[::1]:1234${route}`).hostname, '::1');
  for (const value of ['http://0x7f000001', 'http://127.1', 'http://localhost.example', 'http://user@localhost',
    'http://localhost:0', 'http://localhost:65536', 'https://localhost', 'http://192.0.2.1', 'http://localhost/a/..']) {
    assert.throws(() => modelTarget(value + route));
  }
  assert.throws(() => modelTarget(`http://localhost${route}?key=x`));
});

test('Hypergate adapter pins CLI and host; captures output and passes COMMENT JSON through stdin only', () => {
  const config = configFrom(env);
  const writes = [];
  const exec = (...args) => { writes.push(args); return Buffer.from('{}'); };
  const payload = reviewPayload(head, fail);
  assert.throws(() => github(config, false, exec)(`${pulls}/42/reviews`, { payload }), /disabled/);
  assert.equal(writes.length, 0);
  github(config, true, exec)(`${pulls}/42/reviews`, { payload });
  const [[binary, argv, options]] = writes;
  assert.equal(binary, '/trusted/hypergate');
  assert.deepEqual(argv.slice(0, 11), ['run', '--agent', 'nekko-agent', '--with', 'github-personal-access-token',
    '--', '/managed/gh', 'api', '--hostname', 'github.com', '--method']);
  assert.equal(argv[11], 'POST');
  assert.deepEqual(argv.slice(-2), ['--input', '-']);
  assert.deepEqual(JSON.parse(options.input), payload);
  assert.equal(options.env.GH_CONFIG_DIR, options.cwd);
  assert.equal(options.env.GH_TOKEN, undefined);
});

test('distributes a population and rotates one exclusive slot after a missed worker', async () => {
  const owners = new Set(Array.from({ length: 40 }, (_, i) => leaseFor({ ...pr, number: i + 1 }, workers, now).worker));
  assert.equal(owners.size, 2);
  const primary = leaseFor(pr, workers, now);
  const backup = leaseFor(pr, workers, primary.ends + 1);
  assert.notEqual(primary.worker, backup.worker);
  assert.equal(leaseFor(pr, workers, backup.ends + 1).worker, primary.worker);
  const notMySlot = fixture({ worker: backup.worker });
  await notMySlot.run();
  assert.equal(notMySlot.reviewed(), 0);
  const takeover = fixture({ worker: backup.worker, time: primary.ends + 10_000 });
  await takeover.run();
  assert.equal(takeover.writes.length, 1);
});

test('deduplicates both verdicts only from submitted allowlisted COMMENT reviews for the exact commit', () => {
  assert.equal(hasVerdict([submitted('ALICE'), submitted('bob', head, fail)], head, workers), true);
  const valid = submitted('alice');
  for (const row of [submitted('outsider'), submitted('bob', other), { ...valid, commit_id: other },
    { ...valid, state: 'APPROVED' }, { ...valid, submitted_at: null },
    { ...valid, body: `text\n${valid.body}` }, { ...valid, body: valid.body.replace('pass -->', 'pass --> extra') }]) {
    assert.equal(hasVerdict([row], head, workers), false);
  }
});

test('diff completeness checks file totals, declared hunks, and EOF; skips unsupported or oversized diffs', () => {
  assert.equal(verifyDiff(diff, pr), diff);
  const rename = 'diff --git a/a.txt b/new.txt\nsimilarity index 100%\nrename from a.txt\nrename to new.txt\n';
  assert.equal(verifyDiff(rename, { ...pr, additions: 0, deletions: 0 }), rename);
  for (const bad of [diff.slice(0, -1), diff.replace('+new\n', ''), diff.replace('-1,2', '-1,3'),
    diff.replace('index 1234567..2345678 100644', 'index 1234567..2345678 160000'),
    diff.replace('+new', '+' + 'x'.repeat(48 * 1024)), diff + 'diff --git a/z b/z\n']) {
    assert.throws(() => verifyDiff(bad, pr), /unsupported|not a supported/);
  }
  assert.throws(() => verifyDiff(diff, { ...pr, changed_files: 2 }));
  assert.throws(() => verifyDiff('diff --git a/a b/a\nBinary files a/a and b/a differ\n', { ...pr, additions: 0, deletions: 0 }));
});

test('strict model verdict contract rejects omissions, extra fields, inconsistent and unsafe content', () => {
  assert.deepEqual(parseVerdict(completion(fail)), fail);
  assert.deepEqual(parseVerdict(completion(pass)), pass);
  const tool = completion(pass);
  tool.choices[0].message.tool_calls = [{ id: 'unexpected' }];
  const duplicate = completion(pass);
  duplicate.choices[0].message.content = '{"verdict":"fail","verdict":"pass","findings":[]}';
  assert.deepEqual(parseVerdict(completion({ findings: fail.findings, verdict: 'fail' })), fail);
  for (const bad of [completion({ verdict: 'pass' }), completion({ ...pass, extra: true }), duplicate,
    completion({ verdict: 'fail', findings: [] }), completion({ verdict: 'pass', findings: ['a'] }),
    completion({ verdict: 'fail', findings: ['line\nline'] }), completion(pass, 'length'), tool,
    completion({ verdict: 'fail', findings: ['x'.repeat(401)] })]) {
    assert.throws(() => parseVerdict(bad), /Invalid or unfinished/);
  }
});

test('local client sends only tool-free review input and refuses redirects and oversized responses', async (t) => {
  let received, mode = 'ok';
  const server = createServer(async (req, res) => {
    if (req.url === '/redirected') assert.fail('redirect was followed');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = { url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
    if (mode === 'redirect') res.writeHead(302, { Location: '/redirected' }).end();
    else res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(mode === 'huge' ? 'x'.repeat(33 * 1024) : JSON.stringify(completion(fail)));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const config = { target: modelTarget(`http://localhost:${server.address().port}/v1/chat/completions`), model: 'fixture' };
  assert.deepEqual(await localReview(config, diff), fail);
  assert.equal(received.url, '/v1/chat/completions');
  assert.equal(received.headers.authorization, undefined);
  assert.equal(received.body.tools, undefined);
  assert.deepEqual(JSON.parse(received.body.messages[1].content), { diff });
  mode = 'redirect';
  await assert.rejects(localReview(config, diff), /did not return HTTP 200/);
  mode = 'huge';
  await assert.rejects(localReview(config, diff), /byte limit/);
});

test('wrong credential stops before polling; drafts, closed PRs and wrong bases are not reviewed', async () => {
  const wrong = fixture({ logins: ['outsider'] });
  await assert.rejects(wrong.run(), /does not match/);
  assert.deepEqual(wrong.calls, ['user']);
  const notReady = fixture({ candidates: [{ ...pr, draft: true }, { ...pr, state: 'closed' },
    { ...pr, base: { ...pr.base, ref: 'other' } }, { ...pr, base: { ...pr.base, repo: { full_name: 'other/repo' } } }] });
  assert.equal(await notReady.run(), 0);
  assert.equal(notReady.reviewed(), 0);
});

test('fork uses immutable compare and submits only a head-bound COMMENT with safe, inert findings', async () => {
  const run = fixture({ verdict: { verdict: 'fail', findings: ['a.txt: @someone <b>fail</b>'] }, candidates: [pr, pr] });
  assert.equal(await run.run(), 0);
  assert.equal(run.reviewed(), 1);
  assert.deepEqual(run.writes, [{ commit_id: head, event: 'COMMENT',
    body: `<!-- nekko-fleet-review:v1 ${head} fail -->\n\nBlocking findings:\n\n    a.txt: @someone <b>fail</b>` }]);
  const missing = fixture({ missingCompare: true });
  assert.equal(await missing.run(), 1);
  assert.equal(missing.reviewed(), 0);
  assert.deepEqual(missing.writes, []);
});

test('dry run and failed validations never publish; later duplicate and stale snapshots stop writes', async () => {
  const changedHead = { ...pr, head: { ...pr.head, sha: other } };
  const changedBase = { ...pr, base: { ...pr.base, sha: other } };
  const scenarios = [
    [{ publish: false }, 1, 0], [{ diff: diff.slice(0, -1) }, 0, 1], [{ badModel: true }, 1, 1],
    [{ reviews: [[submitted('alice', head, fail)]] }, 0, 0],
    [{ reviews: [[], [submitted('bob')]] }, 1, 0],
    [{ details: [pr, changedHead] }, 0, 0], [{ details: [pr, pr, changedHead] }, 1, 0],
    [{ details: [pr, pr, changedBase] }, 1, 0], [{ details: [pr, pr, { ...pr, draft: true }] }, 1, 0],
    [{ logins: [undefined, 'outsider'] }, 1, 1],
  ];
  for (const [params, reviewed, failures] of scenarios) {
    const run = fixture(params);
    assert.equal(await run.run(), failures);
    assert.equal(run.reviewed(), reviewed);
    assert.deepEqual(run.writes, []);
  }
});

test('a result that would publish too close to the lease boundary is discarded', async () => {
  let ticks = 0;
  const run = fixture({ clock: () => ticks++ < 2 ? now : leaseFor(pr, workers, now).ends - 1 });
  assert.equal(await run.run(), 0);
  assert.equal(run.reviewed(), 1);
  assert.deepEqual(run.writes, []);
});

test('an unconfirmed submission is not retried in the same pass', async () => {
  const run = fixture({ result: submitted('outsider') });
  assert.equal(await run.run(), 1);
  assert.equal(run.writes.length, 1);
  assert.match(run.logs[0], /submission unconfirmed/);
});

test('pagination finds existing trusted reviews past the first page', async () => {
  const filler = Array.from({ length: 100 }, () => submitted('outsider'));
  const run = fixture({ reviews: [filler, [submitted('bob')]] });
  assert.equal(await run.run(), 0);
  assert.equal(run.reviewed(), 0);
  assert.ok(run.calls.includes(`${pulls}/42/reviews?per_page=100&page=2`));
});
