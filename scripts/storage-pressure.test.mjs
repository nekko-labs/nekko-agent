import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const supported = ['darwin', 'linux'].includes(process.platform);
const cli = fileURLToPath(new URL('./storage-pressure.mjs', import.meta.url));
const bench = fileURLToPath(new URL('./storage-pressure-bench.mjs', import.meta.url));
function fixture(t) {
  const root = fs.mkdtempSync('/tmp/storage-pressure-test-');
  t.after(() => fs.rmSync(root, { recursive: true }));
  return root;
}
function run(script, args, env = process.env) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [script, ...args], {
    env, encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(error);
  return { status, output: stdout ? JSON.parse(stdout) : null, stderr };
}

test('report distinguishes file lengths, hardlink allocation and volume pressure', { skip: !supported }, (t) => {
  const parent = fixture(t);
  const root = path.join(parent, 'artifacts');
  fs.mkdirSync(root);
  const file = path.join(root, 'sparse');
  fs.writeFileSync(file, 'fixture');
  fs.truncateSync(file, 65536);
  fs.linkSync(file, path.join(root, 'second name'));
  const outside = path.join(parent, 'outside');
  fs.writeFileSync(outside, 'not in reported root');
  fs.symlinkSync(parent, path.join(root, 'escape'));
  fs.symlinkSync(outside, path.join(root, 'shortcut'));
  const args = ['report', '--root', `artifacts=${root}`];
  const ok = run(cli, [...args, '--budget', 'artifacts=131072', '--min-free-bytes', '0']);
  assert.equal(ok.status, 0, ok.stderr);
  const [row] = ok.output.roots;
  assert.equal(row.logicalBytes, 131072);
  assert.equal(row.allocatedEstimateBytes, fs.statSync(file).blocks * 512);
  assert.ok(Number.isSafeInteger(row.volumeAvailableBytes) && row.volumeAvailableBytes >= 0);
  assert.equal(row.files, 2);
  assert.deepEqual(row.skipped, { links: 2, otherDevices: 0, special: 0 });
  const budget = run(cli, [...args, '--budget', 'artifacts=131071']);
  assert.equal(budget.status, 1);
  assert.equal(budget.output.roots[0].overBudget, true);
  const pressure = run(cli, [...args, '--min-free-bytes', String(Number.MAX_SAFE_INTEGER)]);
  assert.equal(pressure.status, 1);
  assert.equal(pressure.output.roots[0].belowFreeFloor, true);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'not in reported root');
  assert.deepEqual(fs.readdirSync(root).sort(), ['escape', 'second name', 'shortcut', 'sparse']);
});

test('growth compares matching roots independently and fails closed on invalid inputs', { skip: !supported }, (t) => {
  const parent = fixture(t);
  const [a, b, old, current] = ['a', 'b', 'old.json', 'current.json'].map((n) => path.join(parent, n));
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(b, 'fixture'), Buffer.alloc(100));
  const take = (dest, roots) => {
    const r = run(cli, ['report', ...roots]);
    assert.equal(r.status, 0, r.stderr);
    fs.writeFileSync(dest, JSON.stringify(r.output));
  };
  take(old, ['--root', `a=${a}`, '--root', `b=${b}`]);
  fs.writeFileSync(path.join(a, 'fixture'), 'growth');
  fs.truncateSync(path.join(b, 'fixture'), 0);
  take(current, ['--root', `b=${b}`, '--root', `a=${a}`]);
  const compare = (limit) => run(cli, ['compare', old, current, '--max-growth-bytes', limit]);
  assert.equal(compare('6').status, 0);
  const regression = compare('5');
  assert.equal(regression.status, 1);
  assert.deepEqual(regression.output.roots.map((r) => [r.name, r.logicalGrowthBytes, r.regressed]),
    [['b', -100, false], ['a', 6, true]]);
  take(current, ['--root', `b=${a}`, '--root', `a=${b}`]);
  assert.equal(compare('6').status, 2);
  fs.writeFileSync(current, '{"schemaVersion":0}');
  assert.equal(compare('6').status, 2);
  assert.equal(compare('-1').status, 2);
  for (const args of [[], ['--root', `a=${a}`, '--root', `nested=${parent}`],
    ['--root', `a=${a}`, '--root', `a=${b}`], ['--root', `a=${a}`, '--budget', 'b=10'],
    ['--root', `a=${a}`, '--budget', 'a=NaN'], ['--root', `missing=${path.join(parent, 'missing')}`]]) {
    const { status, output } = run(cli, ['report', ...args]);
    assert.equal(status, 2);
    assert.equal(output, null);
  }
  fs.symlinkSync(a, path.join(parent, 'link'));
  assert.equal(run(cli, ['report', '--root', `a=${path.join(parent, 'link')}/`]).status, 2);
});

test('100-task experiments restore payloads, replay predictions and ignore caller scratch', { skip: !supported }, (t) => {
  const parent = fixture(t);
  fs.writeFileSync(path.join(parent, 'sentinel'), 'leave alone');
  assert.equal(run(bench, [parent]).status, 2);
  const { status, output, stderr } = run(bench, [], { ...process.env, TMPDIR: parent });
  assert.equal(status, 0, stderr);
  assert.equal(output.taskCount, 100);
  const [plain, dedup, gzip] = output.artifacts;
  for (const variant of output.artifacts) {
    assert.equal(variant.verifiedRestores, 100);
    assert.deepEqual(variant.snapshots.map(({ tasks }) => tasks), Array.from({ length: 11 }, (_, i) => i * 10));
  }
  assert.equal(plain.snapshots.at(-1).logicalBytes, 6_553_600);
  assert.equal(dedup.uniquePayloadFiles, 31);
  assert.equal(dedup.snapshots.at(-1).logicalBytes, 31 * 65536 + 100 * 64);
  assert.equal(gzip.compressedFiles, 90);
  assert.ok(gzip.snapshots.at(-1).logicalBytes < plain.snapshots.at(-1).logicalBytes);
  const [cold, warm] = output.prewarming;
  assert.equal(cold.foregroundFills, 100);
  assert.equal(warm.hits, 72);
  assert.equal(warm.hits + warm.wrong, warm.attempts);
  assert.equal(warm.hits + warm.foregroundFills, 100);
  assert.equal(warm.peakSlotLogicalBytes, 32);
  assert.equal(warm.finalSlotLogicalBytes, 0);
  assert.deepEqual(fs.readdirSync(parent), ['sentinel']);
  assert.equal(fs.readFileSync(path.join(parent, 'sentinel'), 'utf8'), 'leave alone');
});
