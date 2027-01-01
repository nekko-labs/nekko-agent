import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { localGit } from './storage-checkout.mjs';

const cli = fileURLToPath(new URL('./storage-checkout.mjs', import.meta.url));
export const git = (cwd, ...args) => localGit(cwd, args);
export const drop = (path) => rmSync(path, { recursive: true, force: true });
export function put(root, path, data) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
}
export function commit(root) {
  git(root, 'add', '--all');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  return git(root, 'rev-parse', 'HEAD').toString().trim();
}
export function fixture(t) {
  const root = mkdtempSync('/tmp/nekko-source-');
  t.after(() => drop(root));
  git(root, 'init', '--template=');
  put(root, 'README.md', 'root\n');
  put(root, '.gitignore', 'ignored\n');
  put(root, 'src/deep/a.txt', 'committed\n');
  put(root, 'docs/b b.bin', Buffer.from([0, 255, 42]));
  put(root, 'third/c.txt', 'third\n');
  symlinkSync('/does/not/exist', join(root, 'docs/link'));
  return { root, oid: commit(root) };
}
export function invoke(...args) {
  return spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, GIT_DIR: '/invalid', GIT_WORK_TREE: '/' } });
}
export function run(...args) {
  const result = invoke(...args);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

test('virtual reads pin a commit, keep byte boundaries and do not inspect mutable files', (t) => {
  const { root, oid } = fixture(t);
  assert.equal(run('pin', root, 'HEAD').toString().trim(), oid);
  put(root, 'src/deep/a.txt', 'other commit\n');
  commit(root);
  put(root, 'src/deep/a.txt', 'unpublished\n');
  put(root, 'outside.txt', 'untracked\n');
  const index = readFileSync(join(root, '.git/index'));
  const list = run('ls', root, oid).toString().split('\0');
  assert.ok(list.some((entry) => entry.endsWith('\tdocs/b b.bin')));
  assert.ok(!list.some((entry) => entry.endsWith('\toutside.txt')));
  assert.equal(run('read', root, oid, 'src/deep/a.txt').toString(), 'committed\n');
  assert.deepEqual(run('read', root, oid, 'docs/b b.bin'), Buffer.from([0, 255, 42]));
  assert.equal(run('read', root, oid, 'docs/link').toString(), '/does/not/exist');
  for (const args of [['ls', root, 'HEAD'], ['read', root, oid, '../outside.txt'], ['read', root, oid, 'outside.txt']]) {
    assert.equal(invoke(...args).status, 1);
  }
  assert.deepEqual(readFileSync(join(root, '.git/index')), index);
  assert.equal(readFileSync(join(root, 'src/deep/a.txt'), 'utf8'), 'unpublished\n');
});

test('checkout is explicit, standalone and independent of the source; expand is additive', (t) => {
  const { root, oid } = fixture(t);
  const sourceStatus = git(root, 'status', '--porcelain');
  const sourceWorktrees = git(root, 'worktree', 'list', '--porcelain');
  assert.equal(invoke('checkout', root, oid, 'src/deep').status, 1);
  const destination = run('checkout', '--disposable', root, oid, 'src/deep').toString().trim();
  t.after(() => drop(dirname(destination)));
  assert.equal(readFileSync(join(destination, 'src/deep/a.txt'), 'utf8'), 'committed\n');
  assert.ok(existsSync(join(destination, 'README.md')));
  assert.ok(!existsSync(join(destination, 'docs')));
  assert.ok(!existsSync(join(destination, '.git/objects/info/alternates')));
  assert.equal(git(destination, 'remote').length, 0);
  assert.equal(invoke('expand', root, 'docs').status, 1);
  assert.equal(invoke('expand', destination, 'third', '../docs').status, 1);
  assert.ok(!existsSync(join(destination, 'third')));
  assert.deepEqual(git(root, 'status', '--porcelain'), sourceStatus);
  assert.deepEqual(git(root, 'worktree', 'list', '--porcelain'), sourceWorktrees);
  drop(root);
  run('expand', destination, 'docs');
  assert.deepEqual(readFileSync(join(destination, 'docs/b b.bin')), Buffer.from([0, 255, 42]));
  assert.ok(existsSync(join(destination, 'src/deep/a.txt')));
  assert.ok(!existsSync(join(destination, 'third')));
  run('expand', destination, 'docs');
});

test('expansion refuses tracked edits, unpublished paths, and ignored build output', (t) => {
  const { root, oid } = fixture(t);
  const destination = run('checkout', '--disposable', root, oid, 'src').toString().trim();
  t.after(() => drop(dirname(destination)));
  for (const [file, original] of [['src/deep/a.txt', 'committed\n'], ['docs/ignored', null], ['docs/untracked', null]]) {
    put(destination, file, 'keep me');
    const result = invoke('expand', destination, 'docs');
    assert.equal(result.status, 1, result.stderr.toString());
    assert.match(result.stderr.toString(), /pristine/);
    assert.equal(readFileSync(join(destination, file), 'utf8'), 'keep me');
    if (original) put(destination, file, original);
    else drop(join(destination, file));
  }
  assert.ok(!existsSync(join(destination, 'docs/b b.bin')));
});

test('verification gets private cwd, HOME and temp, omits inherited secrets and cleans up even on failure', (t) => {
  const { root, oid } = fixture(t);
  put(root, 'src/deep/a.txt', 'preserve this source edit\n');
  const verify = fileURLToPath(new URL('./storage-checkout-verify.mjs', import.meta.url));
  for (const status of [0, 23]) {
    const result = spawnSync(process.execPath, [verify, '--disposable', root, oid, '--full', '--', process.execPath, '-e', `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.equal(process.env.FIXTURE_SECRET, undefined);
      assert.equal(fs.readFileSync('src/deep/a.txt', 'utf8'), 'committed\\n');
      fs.writeFileSync('src/deep/a.txt', 'generated');
      fs.writeFileSync(process.env.TMPDIR + '/output', 'throw away');
      fs.writeFileSync(process.env.HOME + '/config', 'throw away');
      console.log(JSON.stringify([process.cwd(), process.env.HOME, process.env.TMPDIR]));
      process.exit(${status});
    `], { env: { ...process.env, FIXTURE_SECRET: 'not for child' } });
    assert.equal(result.status, status, result.stderr.toString());
    const paths = JSON.parse(result.stdout);
    assert.equal(paths.length, 3);
    assert.ok(paths.every((path) => path.includes('/nekko-checkout-') && !existsSync(path)));
    assert.ok(!existsSync(dirname(paths[0])));
  }
  assert.equal(readFileSync(join(root, 'src/deep/a.txt'), 'utf8'), 'preserve this source edit\n');
});

test('a partially cloned source is never filled by a virtual read', (t) => {
  const { root, oid } = fixture(t);
  git(root, 'config', 'uploadpack.allowFilter', 'true');
  const temp = mkdtempSync('/tmp/nekko-promisor-');
  t.after(() => drop(temp));
  const partial = join(temp, 'partial');
  git(temp, 'clone', '--no-checkout', '--filter=blob:none', `file://${root}`, partial);
  const packs = git(partial, 'count-objects', '-v');
  assert.ok(run('ls', partial, oid).toString().includes('src/deep/a.txt'));
  assert.equal(invoke('read', partial, oid, 'src/deep/a.txt').status, 1);
  assert.deepEqual(git(partial, 'count-objects', '-v'), packs);
});

test('a linked source can materialize its pinned commit without registering another worktree', (t) => {
  const { root, oid } = fixture(t);
  const temp = mkdtempSync('/tmp/nekko-linked-');
  t.after(() => drop(temp));
  const linked = join(temp, 'linked');
  git(root, 'worktree', 'add', '--detach', linked, oid);
  const before = git(root, 'worktree', 'list', '--porcelain');
  const destination = run('checkout', '--disposable', linked, oid, '--full').toString().trim();
  t.after(() => drop(dirname(destination)));
  assert.equal(readFileSync(join(destination, 'src/deep/a.txt'), 'utf8'), 'committed\n');
  assert.deepEqual(git(root, 'worktree', 'list', '--porcelain'), before);
  assert.equal(invoke('expand', destination, 'src').status, 1);
});
