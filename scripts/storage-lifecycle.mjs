#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';

const usage = `Usage: node scripts/storage-lifecycle.mjs COMMAND ROOT [arguments]
  init ROOT SOURCE BRANCH       Create a new private experiment (no adoption)
  use ROOT COMMAND [arguments]  Run a foreground command under the activity lock
  preview ROOT                 Review an idle, published checkout; creates a 10-minute ticket
  hibernate ROOT --confirm TICKET
  restore ROOT                 Recreate the original checkout without overwriting anything`;
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file:https:ssh', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
};
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-C', cwd, ...args], { env, encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 ** 2 });
  requireThat(!r.error && r.status === 0, `Git ${args.slice(0, 2).join(' ')} failed or timed out`);
  return r.stdout;
}
function safeFile(s) {
  return s?.isFile() && s.uid === process.getuid() && s.nlink === 1 && !(s.mode & 0o7000);
}
const identity = (s) => `${s.dev}:${s.ino}:${s.birthtimeMs}`;
function sync(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
const oidPattern = /^[a-f0-9]{40}$/;

function inspect(repo, checkout, ref) {
  const root = stat(checkout);
  requireThat(root?.isDirectory() && root.uid === process.getuid(), 'Checkout is missing or redirected');
  const control = path.join(checkout, '.git');
  requireThat(safeFile(stat(control)), 'Expected a linked Git checkout');
  const gitdir = git(checkout, 'rev-parse', '--absolute-git-dir').trim();
  requireThat(path.dirname(gitdir) === path.join(repo, 'worktrees') && fs.realpathSync(gitdir) === gitdir &&
    git(checkout, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim() === repo,
    'Checkout does not belong to the experimental repository');
  const records = git(repo, 'worktree', 'list', '--porcelain', '-z').split('\0\0');
  const record = records.find((item) => item.startsWith(`worktree ${checkout}\0`))?.split('\0');
  const oid = git(repo, 'rev-parse', '--verify', ref).trim();
  requireThat(oidPattern.test(oid) && record?.length === 3 && record[1] === `HEAD ${oid}` &&
    record[2] === `branch ${ref}`, 'Checkout is pinned, detached or no longer on its managed branch');
  const inProgress = /^(?:index\.lock|HEAD\.lock|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|BISECT_.*|rebase-.*|sequencer)$/;
  requireThat(!fs.readdirSync(gitdir).some((name) => inProgress.test(name)), 'Git operation in progress');
  requireThat(!git(checkout, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored',
    '--ignore-submodules=none'), 'Checkout has staged, modified, untracked or ignored files');

  // Do not trust Git stat caches, ignore rules or assume-unchanged flags for deletion.
  const expected = new Map();
  for (const entry of git(repo, 'ls-tree', '-rz', oid).split('\0').filter(Boolean)) {
    const row = /^(100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(entry);
    requireThat(row && !row[3].includes('\uFFFD'), 'Unsupported Git tree (symlinks, submodules or non-UTF-8 paths)');
    const [, mode, hash, name] = row;
    expected.set(name, { mode, hash });
    for (let dir = path.posix.dirname(name); dir !== '.'; dir = path.posix.dirname(dir)) expected.set(dir, null);
  }
  let bytes = 0;
  function walk(dir, prefix = '') {
    for (const name of fs.readdirSync(dir)) {
      if (!prefix && name === '.git') continue;
      const rel = `${prefix}${name}`;
      const file = path.join(dir, name);
      const s = stat(file);
      requireThat(s?.dev === root.dev && expected.has(rel), `Unexpected checkout entry: ${JSON.stringify(rel)}`);
      const entry = expected.get(rel);
      expected.delete(rel);
      if (s.isDirectory() && entry === null) walk(file, `${rel}/`);
      else {
        requireThat(entry && safeFile(s) && s.size <= 64 * 1024 ** 2 &&
          Boolean(s.mode & 0o100) === (entry.mode === '100755'), 'Unsupported file type, mode or size');
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
          const open = fs.fstatSync(fd);
          requireThat(safeFile(open) && identity(open) === identity(s) && open.size === s.size, 'File changed during inspection');
          const blob = fs.readFileSync(fd);
          const hash = createHash('sha1').update(`blob ${blob.length}\0`).update(blob).digest('hex');
          requireThat(hash === entry.hash, `Checkout bytes differ from Git: ${JSON.stringify(rel)}`);
          bytes += blob.length;
        } finally { fs.closeSync(fd); }
      }
    }
  }
  walk(checkout);
  requireThat(!expected.size, 'Tracked files are missing');
  return { ref, oid, inode: identity(root), gitdir, bytes };
}

function assertIdle(checkout) {
  const options = { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 ** 2 };
  const attrs = spawnSync('/usr/bin/xattr', ['-rs', checkout], options);
  // macOS automatically attaches provenance to freshly created Git files.
  const onlyProvenance = attrs.stdout?.trimEnd().split('\n').every((line) => !line || line.endsWith(': com.apple.provenance'));
  requireThat(!attrs.error && attrs.status === 0 && onlyProvenance && !attrs.stderr,
    'Extended attributes present or could not be checked');
  const acl = spawnSync('/usr/bin/find', ['-x', checkout, '-acl', '-print'], options);
  requireThat(!acl.error && acl.status === 0 && !acl.stdout && !acl.stderr, 'ACLs present or could not be checked');
  const open = spawnSync('/usr/sbin/lsof', ['-nP', '+D', checkout], options);
  requireThat(!open.error && open.status === 1 && !open.stdout && !open.stderr,
    'Checkout is active or open-file inspection failed');
}

function verifyBundle(root, bundle, ref) {
  requireThat(safeFile(stat(bundle)), 'Checkpoint bundle is missing or unsafe');
  const proof = fs.mkdtempSync(path.join(root, 'verify-'));
  try {
    git(proof, 'init', '--bare', '--object-format=sha1', '--template=');
    git(proof, 'bundle', 'verify', bundle);
    const head = git(proof, 'bundle', 'list-heads', bundle).trim().split(' ');
    requireThat(head.length === 2 && oidPattern.test(head[0]) && head[1] === ref, 'Checkpoint ref does not match');
    git(proof, 'fetch', '--no-tags', bundle, `${ref}:${ref}`);
    git(proof, 'fsck', '--full', '--no-reflogs');
    requireThat(git(proof, 'rev-parse', '--verify', `${ref}^{commit}`).trim() === head[0], 'Checkpoint commit mismatch');
    return head[0];
  } finally {
    // Only the fresh verifier directory created by this invocation, never a checkout.
    fs.rmSync(proof, { recursive: true });
  }
}

function run([command, input, ...args]) {
  if (command === '--help' || !command) return console.log(usage);
  requireThat(process.platform === 'darwin', 'This experimental CLI currently requires macOS');
  requireThat(input && ({ init: args.length === 2, use: !!args.length, preview: !args.length,
    hibernate: args.length === 2 && args[0] === '--confirm', restore: !args.length })[command] === true, usage);
  const absolute = path.resolve(input);
  requireThat(!/[\r\n]/.test(absolute), 'Use a root path without line breaks');
  const root = path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  const repo = path.join(root, 'repo.git');
  const checkout = path.join(root, 'checkout');
  const checkpoint = path.join(root, 'checkpoint.bundle');
  const receipt = path.join(root, 'preview.json');
  const marker = path.join(root, 'experiment.json');
  if (command === 'init') {
    const [source, branch] = args;
    requireThat(path.isAbsolute(source) || /^(?:https|ssh):\/\/[^\s]+$/.test(source), 'Use an absolute local source or trusted HTTPS/SSH URL');
    if (!path.isAbsolute(source)) {
      const url = new URL(source);
      requireThat(!url.password && !(url.protocol === 'https:' && url.username) && !url.search && !url.hash,
        'Do not put credentials or query parameters in the source URL');
    }
    requireThat(branch && !branch.startsWith('-'), 'Pass a published branch name');
    git(path.dirname(root), 'check-ref-format', `refs/heads/${branch}`);
    for (let dir = path.dirname(root); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      requireThat(!stat(path.join(dir, '.git')), 'Create the experiment outside existing worktrees');
    }
    fs.mkdirSync(root, { mode: 0o700 });
    git(root, 'clone', '--bare', '--no-local', '--template=', '--single-branch', '--branch', branch, '--', source, repo);
    git(repo, 'worktree', 'add', '--', checkout, branch);
    fs.writeFileSync(marker, JSON.stringify({ version: 1, source, branch, repoId: identity(stat(repo)) }), { flag: 'wx', mode: 0o600 });
    return console.log(JSON.stringify({ checkout, branch }));
  }
  const dir = stat(root);
  requireThat(dir?.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077) &&
    safeFile(stat(marker)) && stat(repo)?.isDirectory(), 'Not a private, CLI-created experiment');
  const { version, source, branch, repoId } = JSON.parse(fs.readFileSync(marker, 'utf8'));
  requireThat(version === 1 && repoId === identity(stat(repo)), 'Experiment repository identity changed');
  const ref = `refs/heads/${branch}`;
  const lease = path.join(root, 'activity.lock');
  requireThat(!stat(lease), 'Experiment is active or has an interrupted operation; leaving it untouched');
  fs.mkdirSync(lease); // Atomic across CLI invocations. Do not auto-break a stale lock.
  try {
    requireThat(!fs.readdirSync(root).some((name) => name.startsWith('quarantine-')),
      'Quarantine exists; recover it before continuing');
    const publishProof = (oid) => requireThat(git(repo, 'ls-remote', '--refs', '--exit-code', '--', source, ref) === `${oid}\t${ref}\n`,
      'Branch tip is not exactly published at the original source');
    if (command === 'use') {
      requireThat(stat(checkout)?.isDirectory() && git(checkout, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim() === repo,
        'Managed checkout not available; restore it first');
      if (stat(receipt)) fs.unlinkSync(receipt);
      const child = spawnSync(args[0], args.slice(1), { cwd: checkout, stdio: 'inherit' });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 1;
    } else if (command === 'preview') {
      const snapshot = inspect(repo, checkout, ref);
      publishProof(snapshot.oid);
      assertIdle(checkout);
      const request = { snapshot, ticket: randomUUID(), expires: Date.now() + 600_000 };
      if (stat(receipt)) fs.unlinkSync(receipt);
      fs.writeFileSync(receipt, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify({ action: 'hibernate', checkout, checkpoint, ...snapshot, ticket: request.ticket, expires: request.expires }));
    } else if (command === 'hibernate') {
      requireThat(safeFile(stat(receipt)), 'A fresh preview is required');
      const { snapshot, ticket, expires } = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      requireThat(ticket === args[1] && expires > Date.now(), 'Confirmation ticket is wrong or expired');
      fs.unlinkSync(receipt);
      const check = (where) => requireThat(JSON.stringify(inspect(repo, where, ref)) === JSON.stringify(snapshot),
        'Checkout changed after preview');
      check(checkout);
      publishProof(snapshot.oid);
      assertIdle(checkout);
      const pending = path.join(root, `pending-${randomUUID()}.bundle`);
      git(repo, 'bundle', 'create', pending, ref);
      requireThat(verifyBundle(root, pending, ref) === snapshot.oid, 'Checkpoint is not the reviewed commit');
      if (stat(checkpoint)) requireThat(safeFile(stat(checkpoint)), 'Existing checkpoint is unsafe');
      sync(pending);
      fs.renameSync(pending, checkpoint);
      sync(root);
      check(checkout);
      assertIdle(checkout);
      // Move first: a writer using the original path cannot land inside the removal target.
      // Never roll a failed move/validation back over an occupied original path.
      const quarantine = fs.mkdtempSync(path.join(root, 'quarantine-'));
      const parked = path.join(quarantine, 'checkout');
      git(repo, 'worktree', 'move', '--', checkout, parked);
      publishProof(snapshot.oid);
      check(parked);
      assertIdle(parked);
      requireThat(!stat(checkout), 'Original path was recreated during hibernation');
      git(repo, 'worktree', 'remove', '--', parked); // Never force or remove the branch.
      requireThat(!stat(parked) && git(repo, 'rev-parse', '--verify', ref).trim() === snapshot.oid, 'Unexpected state after hibernation');
      fs.rmdirSync(quarantine);
      console.log(JSON.stringify({ status: 'hibernated', checkout, checkpoint, ref, oid: snapshot.oid }));
    } else {
      requireThat(!stat(checkout), 'Restore destination already exists; leaving it untouched');
      const oid = verifyBundle(root, checkpoint, ref);
      requireThat(git(repo, 'rev-parse', '--verify', ref).trim() === oid, 'Branch changed since checkpoint; not rewinding it');
      git(repo, 'worktree', 'add', '--', checkout, branch);
      requireThat(inspect(repo, checkout, ref).oid === oid, 'Restored checkout differs from checkpoint; preserved for inspection');
      console.log(JSON.stringify({ status: 'restored', checkout, checkpoint, ref, oid }));
    }
  } finally { fs.rmdirSync(lease); }
}

try { run(process.argv.slice(2)); }
catch (err) {
  console.error(`storage-lifecycle: ${err.message}`);
  process.exitCode = 1;
}
