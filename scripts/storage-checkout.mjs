#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const usage = `Usage:
  storage-checkout.mjs pin SOURCE REV
  storage-checkout.mjs ls SOURCE COMMIT
  storage-checkout.mjs read SOURCE COMMIT PATH
  storage-checkout.mjs checkout --disposable SOURCE COMMIT [DIR ... | --full]
  storage-checkout.mjs expand MANAGED_CHECKOUT DIR [DIR ...]`;

export function localGit(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  });
  const result = spawnSync('git', [
    '--no-lazy-fetch',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args,
  ], { cwd, env, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || `Git failed (${result.signal ?? result.status})`);
  return result.stdout;
}

const text = (cwd, ...args) => localGit(cwd, args).toString().trimEnd();
const gitDir = (cwd) => text(cwd, 'rev-parse', '--absolute-git-dir');
export const pin = (source, rev) => text(realpathSync(source), 'rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`);

function checkCommit(source, oid) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid) || pin(source, oid) !== oid) {
    throw new Error('expected an exact commit ID; run pin first');
  }
}

function checkPath(path) {
  if (/[\\\x00-\x1f\x7f]/.test(path) || path.split('/').some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase()))) {
    throw new Error('expected a literal repository-relative path without traversal');
  }
  return path;
}

function checkDirs(repo, oid, dirs) {
  for (const dir of dirs) {
    checkPath(dir);
    if (text(repo, 'cat-file', '-t', `${oid}:${dir}`) !== 'tree') throw new Error(`not a committed directory: ${dir}`);
  }
}

export function virtual(command, source, oid, path) {
  source = realpathSync(source);
  checkCommit(source, oid);
  if (command === 'ls') return localGit(source, ['ls-tree', '-rz', '--full-tree', oid]);
  // Read raw blob bytes, including a symlink's text instead of its target.
  return localGit(source, ['cat-file', 'blob', `${oid}:${checkPath(path)}`]);
}

const temp = () => realpathSync('/tmp');
const marker = 'storage-checkout-v1.json';
const prefix = 'nekko-checkout-';
export function checkout(source, oid, dirs, { full = false } = {}) {
  source = realpathSync(source);
  checkCommit(source, oid);
  checkDirs(source, oid, dirs);
  const sourceGitDir = gitDir(source);
  const root = mkdtempSync(join(temp(), prefix));
  const repo = join(root, 'checkout');
  try {
    const format = text(source, 'rev-parse', '--show-object-format');
    localGit(root, ['init', '--template=', `--object-format=${format}`, repo]);
    // Fetch into our own object store. No linked worktree, alternates, hardlinks,
    // remote config, or implicit fetch of missing objects from a promisor remote.
    localGit(repo, ['fetch', '--depth=1', '--no-tags', '--no-write-fetch-head', '--', pathToFileURL(sourceGitDir).href, oid]);
    if (!full) localGit(repo, ['sparse-checkout', 'set', '--cone', '--sparse-index', '--', ...dirs]);
    localGit(repo, ['checkout', '--detach', '--no-recurse-submodules', oid]);
    writeFileSync(join(root, marker), JSON.stringify({ oid, full }), { flag: 'wx', mode: 0o600 });
    return { root, repo, oid };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export function expand(path, dirs) {
  const repo = realpathSync(path);
  const root = dirname(repo);
  if (basename(repo) !== 'checkout' || dirname(root) !== temp() || !new RegExp(`^${prefix}[A-Za-z0-9]{6}$`).test(basename(root))) {
    throw new Error('expand only accepts a checkout created by this tool');
  }
  const record = join(root, marker);
  if (!lstatSync(record).isFile() || !lstatSync(join(repo, '.git')).isDirectory() ||
      gitDir(repo) !== join(repo, '.git') || text(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir') !== join(repo, '.git')) {
    throw new Error('expected a standalone managed checkout');
  }
  const { oid, full } = JSON.parse(readFileSync(record, 'utf8'));
  checkCommit(repo, oid);
  if (full || text(repo, 'rev-parse', 'HEAD') !== oid || text(repo, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'HEAD' ||
      text(repo, 'config', '--get', 'core.sparseCheckoutCone') !== 'true' ||
      text(repo, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored', '--ignore-submodules=none')) {
    throw new Error('expand requires a pristine, detached sparse checkout at its original commit');
  }
  checkDirs(repo, oid, dirs);
  localGit(repo, ['sparse-checkout', 'add', '--', ...dirs]);
}

function main([command, ...args]) {
  if (command === 'pin' && args.length === 2) console.log(pin(...args));
  else if (command === 'ls' && args.length === 2 || command === 'read' && args.length === 3) {
    process.stdout.write(virtual(command, ...args));
  } else if (command === 'checkout' && args[0] === '--disposable' && args.length >= 3) {
    const [, source, oid, ...dirs] = args;
    const full = dirs.length === 1 && dirs[0] === '--full';
    console.log(checkout(source, oid, full ? [] : dirs, { full }).repo);
  } else if (command === 'expand' && args.length >= 2) expand(args[0], args.slice(1));
  else if (command === '--help' && !args.length) console.log(usage);
  else throw new Error(usage);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`storage-checkout: ${error.message}`);
    process.exitCode = 1;
  }
}
