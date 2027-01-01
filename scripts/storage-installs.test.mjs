import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./storage-installs.mjs', import.meta.url));
const host = ['darwin', 'linux'].includes(process.platform);
const writeJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-installs-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = (name) => { const p = path.join(base, name); fs.mkdirSync(p, { mode: 0o700 }); return p; };
  return { dir, base };
}

function workspace(root, version = '1.0.0') {
  const pkg = { name: 'example', version: '1.0.0', workspaces: ['packages/example'],
    scripts: { preinstall: 'exit 9', install: 'exit 9', postinstall: 'exit 9', prepare: 'exit 9' } };
  const member = { name: '@example/member', version };
  fs.mkdirSync(path.join(root, 'packages/example'), { recursive: true });
  writeJSON(path.join(root, 'package.json'), pkg);
  writeJSON(path.join(root, 'packages/example/package.json'), { ...member, scripts: pkg.scripts });
  writeJSON(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages: {
    '': { name: pkg.name, version: pkg.version, workspaces: pkg.workspaces },
    'packages/example': member,
    'node_modules/@example/member': { resolved: 'packages/example', link: true },
  } });
  return root;
}

function run(root, ...args) {
  // Explicit include policy and a clean npm environment must win over these.
  return spawnSync(process.execPath, [cli, root, ...args], { encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', npm_config_ignore_scripts: 'false', npm_config_global: 'true' } });
}

function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function npmAvailable() {
  const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
  return npm.status === 0 && npm.stdout.startsWith('11.');
}

test('real offline npm: explicit opt-in, lifecycle suppression, relative workspace links, miss/hit and busy fallback', { skip: !host }, (t) => {
  if (!npmAvailable()) return t.skip('standard npm 11 required');
  const { dir } = fixture(t);
  const cache = dir('cache');
  const a = workspace(dir('a'));
  assert.match(run(a).stderr, /--disposable/);
  const aRun = run(a, '--disposable', '--cache', cache);
  const first = success(aRun);
  assert.doesNotMatch(aRun.stderr, /snapshot unavailable/);
  assert.equal(first.mode, 'isolated-install');
  const b = workspace(dir('b'));
  const bRun = run(b, '--disposable', '--cache', cache);
  const second = success(bRun);
  assert.equal(second.mode, 'snapshot-hit', bRun.stderr);
  assert.equal(second.key, first.key);
  for (const root of [a, b]) {
    assert.equal(fs.realpathSync(path.join(root, 'node_modules/@example/member')), fs.realpathSync(path.join(root, 'packages/example')));
    assert.equal(fs.existsSync(path.join(root, '.storage-installs.lock')), false);
  }
  assert.match(run(a, '--disposable', '--cache', cache).stderr, /refusing existing node_modules/);
  const changed = workspace(dir('changed'), '1.0.1');
  assert.notEqual(success(run(changed, '--disposable', '--cache', cache)).key, first.key);
  const cacheRoot = path.join(cache, 'storage-installs-v1');
  fs.mkdirSync(path.join(cacheRoot, '.lock'));
  const fallback = run(workspace(dir('busy')), '--disposable', '--cache', cache);
  assert.match(fallback.stderr, /snapshot unavailable/);
  assert.equal(success(fallback).mode, 'isolated-install');
  assert.ok(fs.existsSync(path.join(cacheRoot, '.lock')));
});

test('unsafe inputs cannot redirect npm or replace an existing tree', { skip: !host }, (t) => {
  const { dir } = fixture(t);
  const outside = dir('outside');
  const sentinel = path.join(outside, 'keep');
  fs.writeFileSync(sentinel, 'keep');
  const root = workspace(dir('a'));
  const modules = path.join(root, 'packages/example/node_modules');
  fs.symlinkSync(outside, modules);
  assert.match(run(root, '--disposable').stderr, /refusing existing node_modules/);
  fs.unlinkSync(modules);
  const rc = path.join(root, '.npmrc');
  fs.writeFileSync(rc, 'ignore-scripts=false');
  assert.match(run(root, '--disposable').stderr, /refusing existing .npmrc/);
  fs.unlinkSync(rc);
  const project = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(project));
  writeJSON(project, { ...pkg, dependencies: { local: 'file:../outside' } });
  assert.match(run(root, '--disposable').stderr, /unsupported dependency source/);
  writeJSON(project, { ...pkg, workspaces: ['packages/*'] });
  assert.match(run(root, '--disposable').stderr, /literal workspace paths/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep');
});
