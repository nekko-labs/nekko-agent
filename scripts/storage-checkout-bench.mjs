#!/usr/bin/env node
// Disposable fixtures only. No users' checkouts, caches or repo-relative output.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkout, expand, localGit, virtual } from './storage-checkout.mjs';

const rounds = 5;
const dirs = 16;
const files = 48;
const size = 32 * 1024;
const root = mkdtempSync('/tmp/nekko-checkout-bench-');
const source = join(root, 'source');
const drop = (path) => rmSync(path, { force: true, recursive: true });
const git = (cwd, ...args) => localGit(cwd, args);
const dir = (n) => `dir-${n}`;
const name = (n) => `fixture-${n}.bin`;
const fixture = join(dir(12), name(0));

function treeBytes(root, skipGit = false) {
  let bytes = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (skipGit && entry.name === '.git') continue;
    const path = join(root, entry.name);
    bytes += entry.isDirectory() ? treeBytes(path) : lstatSync(path).size;
  }
  return bytes;
}

function copyFiles(source, dest) {
  mkdirSync(dest, { mode: 0o700 });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copyFiles(from, to);
    else if (entry.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL);
    else throw new Error('clone experiment only accepts plain fixture files and directories');
  }
}

const timings = {};
const footprint = {};
const median = (values) => Number([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
function time(label, fn) {
  const start = performance.now();
  const result = fn();
  (timings[label] ??= []).push(performance.now() - start);
  return result;
}
function measure(label, path) {
  footprint[label] = { workingBytes: treeBytes(path, true), privateGitBytes: treeBytes(path) - treeBytes(path, true) };
}

try {
  mkdirSync(source);
  git(source, 'init', '--template=');
  const cipher = createCipheriv('aes-256-ctr', Buffer.alloc(32), Buffer.alloc(16));
  const blank = Buffer.alloc(size);
  for (let d = 0; d < dirs; d++) {
    mkdirSync(join(source, dir(d)));
    for (let f = 0; f < files; f++) writeFileSync(join(source, dir(d), name(f)), cipher.update(blank));
  }
  git(source, 'add', '--all');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'benchmark');
  git(source, 'gc');
  const oid = git(source, 'rev-parse', 'HEAD').toString().trim();
  const expected = readFileSync(join(source, fixture));
  const eager = join(root, 'eager');
  const clone = join(root, 'clone');
  const seed = join(root, 'seed');
  copyFiles(source, seed); // Plain files only; never clone a Git directory.
  const helper = join(root, 'clonefile');
  const forceClone = (target) => spawnSync(helper, [seed, target]);
  let apfs = 'skipped: macOS only';
  if (process.platform === 'darwin') {
    const code = fileURLToPath(new URL('./storage-installs-apfs.c', import.meta.url));
    const build = spawnSync('/usr/bin/xcrun', ['clang', '-O2', code, '-o', helper]);
    if (build.status !== 0) apfs = 'unavailable: native helper failed to compile';
    else {
      const probe = forceClone(clone);
      apfs = probe.status === 0 ? 'forced clonefile' : `unavailable: ${probe.stderr?.toString().trim() || probe.error?.code}`;
      drop(clone);
    }
  }
  const methods = [
    () => {
      time('eagerWorktree', () => git(source, 'worktree', 'add', '--detach', eager, oid));
      assert.deepEqual(readFileSync(join(eager, fixture)), expected);
      measure('eagerWorktree', eager);
      footprint.eagerWorktree.privateGitBytes += treeBytes(git(eager, 'rev-parse', '--absolute-git-dir').toString().trim());
      git(source, 'worktree', 'remove', eager);
    },
    () => {
      const data = time('virtualRead', () => virtual('read', source, oid, fixture));
      assert.deepEqual(data, expected);
      footprint.virtualRead = { workingBytes: 0, privateGitBytes: 0 };
    },
    () => {
      const sparse = time('sparseCheckout', () => checkout(source, oid, [dir(0)]));
      try {
        measure('sparseCheckout', sparse.repo);
        time('addOneCone', () => expand(sparse.repo, [dir(12)]));
        assert.deepEqual(readFileSync(join(sparse.repo, fixture)), expected);
        measure('expandedCheckout', sparse.repo);
      } finally { drop(sparse.root); }
    },
    () => {
      time('warmPlainCopy', () => copyFiles(seed, clone));
      measure('warmPlainCopy', clone);
      drop(clone);
      if (apfs === 'forced clonefile') {
        const result = time('warmFileClone', () => forceClone(clone));
        assert.equal(result.status, 0, result.stderr?.toString());
        measure('warmFileClone', clone);
        const dst = join(clone, fixture);
        const src = join(seed, fixture);
        assert.deepEqual(readFileSync(dst), expected);
        assert.notEqual(lstatSync(src).ino, lstatSync(dst).ino);
        writeFileSync(dst, 'mutated');
        assert.deepEqual(readFileSync(src), expected);
        drop(clone);
      }
    },
  ];
  for (let round = 0; round < rounds; round++) {
    for (let index = 0; index < methods.length; index++) methods[(round + index) % methods.length]();
  }
  console.log(JSON.stringify({
    platform: process.platform, arch: process.arch, node: process.version, git: git(source, '--version').toString().trim(),
    fixture: { dirs, files, bytesPerFile: size }, rounds, apfs, footprint,
    ms: Object.fromEntries(Object.entries(timings).map(([key, values]) => [key, {
      median: median(values), samples: values.map((value) => Number(value.toFixed(2))),
    }])),
  }, null, 2));
} finally {
  drop(root);
}
