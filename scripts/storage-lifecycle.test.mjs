import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./storage-lifecycle.mjs', import.meta.url));
const testMac = (title, fn) => test(title, { skip: process.platform !== 'darwin' }, fn);
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'storage lifecycle-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const source = path.join(dir, 'published');
  const root = path.join(dir, 'experiment');
  const checkout = path.join(root, 'checkout');
  const tracked = path.join(checkout, 'tracked.txt');
  const git = (where, ...args) => {
    const r = spawnSync('git', ['-C', where, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  fs.mkdirSync(source);
  git(source, 'init', '-b', 'topic', '--object-format=sha1', '--template=');
  git(source, 'config', 'user.name', 'Fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(source, 'tracked.txt'), 'keep this\n');
  fs.writeFileSync(path.join(source, '.gitignore'), '*.ignored\n');
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'Published');
  const cliEnv = { ...env };
  const call = (command, ...args) => spawnSync(process.execPath, [script, command, root, ...args],
    { cwd: dir, encoding: 'utf8', env: cliEnv });
  const ok = (command, ...args) => {
    const r = call(command, ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout && JSON.parse(r.stdout);
  };
  const refuse = (pattern, ...args) => {
    const r = call(...args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, pattern);
  };
  ok('init', source, 'topic');
  const confirm = (plan = ok('preview')) => ok('hibernate', '--confirm', plan.ticket);
  return { root, source, checkout, tracked, git, ok, refuse, confirm, dir, cliEnv };
}

testMac('review, preserve both branches, restore exact bytes offline and repeat', (t) => {
  const { root, source, checkout, tracked, git, ok, refuse, confirm } = fixture(t);
  const oid = git(source, 'rev-parse', 'HEAD');
  const plan = ok('preview');
  assert.equal(plan.oid, oid);
  assert.equal(plan.checkout, checkout);
  assert.ok(plan.bytes >= Buffer.byteLength('keep this\n'));
  refuse(/wrong or expired/, 'hibernate', '--confirm', 'not-the-ticket');
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'keep this\n');
  assert.equal(confirm(plan).status, 'hibernated');
  assert.ok(!fs.existsSync(checkout));
  assert.equal(git(path.join(root, 'repo.git'), 'rev-parse', 'refs/heads/topic'), oid);
  assert.equal(git(source, 'rev-parse', 'HEAD'), oid);
  fs.renameSync(source, `${source}-offline`);
  assert.equal(ok('restore').oid, oid);
  assert.equal(git(checkout, 'symbolic-ref', 'HEAD'), 'refs/heads/topic');
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'keep this\n');
  assert.equal(git(checkout, 'status', '--porcelain'), '');
  fs.renameSync(`${source}-offline`, source);
  assert.equal(confirm().oid, oid);
});

testMac('pin, dirty, staged, ignored, empty and assumed-unchanged data are kept', (t) => {
  const { checkout, tracked, git, ok, refuse } = fixture(t);
  git(checkout, 'worktree', 'lock', '--reason', 'pinned', checkout);
  refuse(/pinned/, 'preview');
  git(checkout, 'worktree', 'unlock', checkout);
  const plan = ok('preview');
  const ignored = path.join(checkout, 'keep.ignored');
  fs.writeFileSync(ignored, 'private');
  refuse(/ignored/, 'hibernate', '--confirm', plan.ticket);
  assert.equal(fs.readFileSync(ignored, 'utf8'), 'private');
  fs.unlinkSync(ignored);
  refuse(/fresh preview/, 'hibernate', '--confirm', plan.ticket);
  fs.mkdirSync(path.join(checkout, 'empty'));
  refuse(/Unexpected checkout entry/, 'preview');
  fs.rmdirSync(path.join(checkout, 'empty'));
  git(checkout, 'update-index', '--assume-unchanged', 'tracked.txt');
  fs.writeFileSync(tracked, 'different\n');
  refuse(/bytes differ/, 'preview');
  git(checkout, 'update-index', '--no-assume-unchanged', 'tracked.txt');
  git(checkout, 'add', 'tracked.txt');
  refuse(/staged/, 'preview');
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'different\n');
});

testMac('unavailable and changed publication invalidate approval without removing anything', (t) => {
  const { source, tracked, git, ok, refuse } = fixture(t);
  const first = ok('preview');
  fs.renameSync(source, `${source}-offline`);
  refuse(/Git ls-remote/, 'hibernate', '--confirm', first.ticket);
  fs.renameSync(`${source}-offline`, source);
  const next = ok('preview');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Moved tip');
  refuse(/not exactly published/, 'hibernate', '--confirm', next.ticket);
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'keep this\n');
});

testMac('restore refuses a destination collision, moved branch and corrupt bundle', (t) => {
  const { checkout, root, git, refuse, confirm } = fixture(t);
  const { oid, checkpoint } = confirm();
  fs.symlinkSync(root, checkout);
  refuse(/destination already exists/, 'restore');
  assert.equal(fs.readlinkSync(checkout), root);
  fs.unlinkSync(checkout);
  const repo = path.join(root, 'repo.git');
  git(repo, 'update-ref', '-d', 'refs/heads/topic');
  refuse(/rev-parse/, 'restore');
  git(repo, 'update-ref', 'refs/heads/topic', oid);
  // Truncate the actual pack, not just the advertised ref header.
  fs.truncateSync(checkpoint, Math.floor(fs.statSync(checkpoint).size / 2));
  refuse(/Git (bundle|fetch)/, 'restore');
  assert.ok(!fs.existsSync(checkout));
});

testMac('an active foreground lease and an external process cwd both prevent preview', async (t) => {
  const { root, checkout, refuse, ok } = fixture(t);
  async function whileActive(command, args, cwd, pattern) {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'inherit'], env });
    const close = once(child, 'close');
    try {
      await once(child.stdout, 'data');
      refuse(pattern, 'preview');
    } finally { child.stdin.end(); await close; }
  }
  const command = ['-e', 'process.stdin.resume(); console.log("ready");'];
  await whileActive(process.execPath, [script, 'use', root, process.execPath, ...command], root, /active/);
  await whileActive(process.execPath, command, checkout, /active or open-file/);
  assert.equal(ok('preview').action, 'hibernate');
});

testMac('does not adopt an external checkout or an existing destination', (t) => {
  const { dir, source } = fixture(t);
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env });
  const existing = invoke('init', source, source, 'topic');
  assert.equal(existing.status, 1);
  const nested = invoke('init', path.join(source, 'experiment'), source, 'topic');
  assert.match(nested.stderr, /outside existing worktrees/);
  const unmanaged = invoke('preview', source);
  assert.match(unmanaged.stderr, /not a private/i);
});

testMac('unpublished local commits, foreign metadata and expired tickets are refused', (t) => {
  const { root, checkout, tracked, git, ok, refuse } = fixture(t);
  const plan = ok('preview');
  fs.writeFileSync(path.join(root, 'preview.json'), JSON.stringify({ ...plan, expires: 0 }));
  refuse(/wrong or expired/, 'hibernate', '--confirm', plan.ticket);
  const attr = (...args) => assert.equal(spawnSync('/usr/bin/xattr', [...args, tracked]).status, 0);
  attr('-w', 'example.keep', 'private');
  refuse(/Extended attributes present/, 'preview');
  attr('-d', 'example.keep');
  git(checkout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Local only');
  refuse(/not exactly published/, 'preview');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'Local only');
});

testMac('an ignored writer racing the quarantine move is preserved, and restore stops', (t) => {
  const { root, checkout, cliEnv, dir, ok, refuse } = fixture(t);
  const plan = ok('preview');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  cliEnv.REAL_GIT = spawnSync('/usr/bin/which', ['git'], { encoding: 'utf8', env }).stdout.trim();
  cliEnv.PATH = `${bin}:${env.PATH}`;
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$7" = worktree ] && [ "$8" = move ]; then
  "$REAL_GIT" "$@" || exit $?
  printf raced > "\${11}/late.ignored"
else
  exec "$REAL_GIT" "$@"
fi
`, { mode: 0o700 });
  refuse(/ignored/, 'hibernate', '--confirm', plan.ticket);
  assert.ok(!fs.existsSync(checkout));
  const quarantine = fs.readdirSync(root).find((name) => name.startsWith('quarantine-'));
  assert.equal(fs.readFileSync(path.join(root, quarantine, 'checkout', 'late.ignored'), 'utf8'), 'raced');
  assert.ok(fs.existsSync(path.join(root, 'checkpoint.bundle')));
  refuse(/Quarantine exists/, 'restore');
});
