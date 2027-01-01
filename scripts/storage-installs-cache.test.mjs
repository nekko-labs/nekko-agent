import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cloneBackend, closeCache, inventory, openCache, prune, publish, restore, sha } from './storage-installs-cache.mjs';

const host = ['darwin', 'linux'].includes(process.platform);
const writeJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-installs-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = (name) => { const p = path.join(base, name); fs.mkdirSync(p, { mode: 0o700 }); return p; };
  return { dir, base };
}

test('real CoW clones isolate writes, preserve modes and reject corruption', { skip: !host }, (t) => {
  const { dir } = fixture(t);
  const src = dir('source');
  const file = 'packages/nested/node_modules/pkg/bin';
  const plan = { roots: ['node_modules', 'packages/nested/node_modules'], links: new Map() };
  fs.mkdirSync(path.join(src, file, '..'), { recursive: true });
  fs.writeFileSync(path.join(src, file), 'contents', { mode: 0o755 });
  fs.mkdirSync(path.join(src, 'packages/nested/node_modules/.bin'));
  fs.symlinkSync('../pkg/bin', path.join(src, 'packages/nested/node_modules/.bin/bin'));
  const result = inventory(src, plan);
  const dest = dir('dest');
  const cache = openCache(dir('cache'), dest);
  t.after(() => { if (fs.existsSync(cache)) closeCache(cache); });
  const key = sha('fixture');
  const backend = cloneBackend(dir('tool'));
  try { publish(cache, key, plan, src, result, backend); } catch (err) {
    if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(err.code)) return t.skip('filesystem has no reflink support');
    throw err;
  }
  const cached = path.join(cache, key, 'tree', file);
  const restored = path.join(dest, file);
  assert.equal(restore(cache, key, plan, dest, backend).digest, result.digest);
  assert.equal(fs.statSync(restored).mode & 0o777, 0o755);
  assert.equal(new Set([cached, restored, path.join(src, file)].map((p) => fs.statSync(p).ino)).size, 3);
  fs.writeFileSync(restored, 'changed');
  assert.equal(fs.readFileSync(cached, 'utf8'), 'contents');
  fs.writeFileSync(cached, 'corrupt!');
  assert.throws(() => restore(cache, key, plan, dir('another'), backend), /integrity mismatch/);
  fs.linkSync(path.join(src, file), path.join(src, file + '-hardlink'));
  assert.throws(() => inventory(src, plan), /hardlink/);
});

test('pruning enforces count, reserve budget and age without touching unrelated files', { skip: !host }, (t) => {
  const { dir } = fixture(t);
  const cache = openCache(dir('cache'), dir('target'));
  function entry(name, bytes, age) {
    const key = sha(name);
    const p = path.join(cache, key);
    fs.mkdirSync(p, { mode: 0o700 });
    writeJSON(path.join(p, 'snapshot.json'), { key, digest: sha('tree'), bytes });
    const used = (Date.now() - age * 86400e3) / 1000;
    fs.utimesSync(p, used, used);
    return p;
  }
  const newest = entry('newest', 1024 ** 3, 0);
  const older = entry('older', 1024 ** 3 / 2, 1);
  const third = entry('third', 4096, 2);
  const fourth = entry('fourth', 4096, 3);
  const expired = entry('expired', 4096, 15);
  const outsidePolicy = path.join(cache, 'unrelated');
  fs.writeFileSync(outsidePolicy, 'keep');
  prune(cache);
  assert.deepEqual([newest, older, third, fourth, expired].map(fs.existsSync), [true, true, true, false, false]);
  prune(cache, 1024 ** 3);
  assert.deepEqual([newest, older, third, outsidePolicy].map(fs.existsSync), [true, false, false, true]);
  closeCache(cache);
});
