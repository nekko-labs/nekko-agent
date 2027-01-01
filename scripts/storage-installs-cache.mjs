import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
export const remove = (file) => fs.rmSync(file, { recursive: true, force: true });
export const inside = (root, file) => file === root || file.startsWith(root + path.sep);
export const sha = (data) => createHash('sha256').update(data).digest('hex');
const maxBytes = 2 * 1024 ** 3;
const maxEntries = 3;
const maxAge = 14 * 24 * 60 * 60 * 1000;
const entryName = /^[a-f0-9]{64}$/;
const marker = 'nekko-storage-installs-v1\n';
const cloneFlags = fs.constants.COPYFILE_FICLONE_FORCE | fs.constants.COPYFILE_EXCL;

function safeDirectory(file) {
  const s = stat(file);
  return s?.isDirectory() && s.uid === process.getuid() && (s.mode & 0o077) === 0;
}

// Digest the actual hierarchy, not just package-lock or npm's hidden lockfile.
// Relative workspace links are intentionally dangling in a sealed snapshot.
export function inventory(root, plan, { bounded = true } = {}) {
  const digest = createHash('sha256');
  let bytes = 4096; // Include a conservative metadata allowance per entry.
  const linkPaths = new Set();
  const buffer = Buffer.allocUnsafe(128 * 1024);
  function visit(relative) {
    const file = path.join(root, relative);
    const s = fs.lstatSync(file);
    const mode = s.mode & 0o777;
    bytes += 4096 + (s.isFile() ? s.size : 0);
    if (bounded && bytes > maxBytes) throw new Error('snapshot exceeds storage budget');
    const record = (type, extra) => digest.update(JSON.stringify([relative, type, mode, extra]) + '\n');
    if (s.isDirectory()) {
      record('directory');
      for (const name of fs.readdirSync(file).sort()) visit(`${relative}/${name}`);
    } else if (s.isFile() && s.nlink === 1 && !(s.mode & 0o7000)) {
      const hash = createHash('sha256');
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        let count;
        while ((count = fs.readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count));
      } finally { fs.closeSync(fd); }
      record('file', hash.digest('hex'));
    } else if (s.isSymbolicLink()) {
      const target = fs.readlinkSync(file);
      const resolved = path.normalize(path.join(path.dirname(relative), target));
      if (path.isAbsolute(target) || target.includes('\\')) throw new Error('unsafe absolute install link');
      if (plan.links.has(relative) && target === path.relative(path.dirname(relative), plan.links.get(relative))) {
        linkPaths.add(relative);
      } else {
        // Only npm bins into dependency files. Resolve the entire chain, not
        // just the lexical path, so a .bin link through a workspace is rejected.
        const real = fs.realpathSync(file);
        if (path.basename(path.dirname(relative)) !== '.bin' ||
            !plan.roots.some((p) => inside(p, resolved)) ||
            !plan.roots.some((p) => inside(path.join(root, p), real)) || !stat(real)?.isFile()) {
          throw new Error('unsafe install link');
        }
      }
      record('link', target);
    } else {
      throw new Error('unsupported file or hardlink in install');
    }
  }
  const roots = plan.roots.filter((p) => stat(path.join(root, p)));
  for (const p of roots) {
    // Workspace parents in cached payloads must not redirect traversal.
    let dir = root;
    for (const part of p.split('/')) {
      dir = path.join(dir, part);
      if (!stat(dir)?.isDirectory()) throw new Error('redirected install directory');
    }
    visit(p);
  }
  if (linkPaths.size !== plan.links.size) throw new Error('missing workspace link');
  return { digest: digest.digest('hex'), bytes, roots };
}

export function cloneBackend(scratch) {
  if (process.platform !== 'darwin') return null;
  let ready = false;
  const binary = path.join(scratch, 'clone-apfs');
  function run(file, args) {
    const r = spawnSync(file, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', TMPDIR: scratch } });
    if (r.error || r.status !== 0) throw new Error(r.error?.message ?? (r.stderr.trim() || 'APFS clone failed'));
  }
  return (src, dest) => {
    if (!ready) {
      const source = fileURLToPath(new URL('./storage-installs-apfs.c', import.meta.url));
      run('/usr/bin/xcrun', ['clang', '-O2', source, '-o', binary]);
      ready = true;
    }
    run(binary, [src, dest]);
  };
}

function clone(from, to, roots, nativeClone) {
  function entry(src, dst) {
    const s = fs.lstatSync(src);
    if (s.isDirectory()) {
      fs.mkdirSync(dst);
      for (const name of fs.readdirSync(src)) entry(path.join(src, name), path.join(dst, name));
      fs.chmodSync(dst, s.mode & 0o777);
    } else if (s.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dst);
    } else if (s.isFile() && s.nlink === 1) {
      fs.copyFileSync(src, dst, cloneFlags);
      fs.chmodSync(dst, s.mode & 0o777);
    } else {
      throw new Error('not an independent regular file');
    }
  }
  for (const p of roots) {
    const dest = path.join(to, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    (nativeClone ?? entry)(path.join(from, p), dest);
  }
}

export function openCache(location, target) {
  const parent = fs.realpathSync.native(location);
  if (!safeDirectory(parent) || inside(parent, target) || inside(target, parent)) {
    throw new Error('cache must be a separate private directory (mode 0700)');
  }
  const root = path.join(parent, 'storage-installs-v1');
  try { fs.mkdirSync(root, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!safeDirectory(root)) throw new Error('unsafe snapshot cache directory');
  const lock = path.join(root, '.lock');
  fs.mkdirSync(lock, { mode: 0o700 }); // Skip reuse rather than wait or steal a lock.
  try {
    const owner = path.join(root, 'format');
    if (fs.readdirSync(root).length === 1) fs.writeFileSync(owner, marker, { flag: 'wx', mode: 0o600 });
    if (!stat(owner)?.isFile() || fs.readFileSync(owner, 'utf8') !== marker) throw new Error('unrecognized cache');
    return root;
  } catch (e) {
    remove(lock);
    throw e;
  }
}

export function closeCache(root) { remove(path.join(root, '.lock')); }

function metadata(entry) {
  if (!safeDirectory(entry)) throw new Error('invalid snapshot directory');
  const file = path.join(entry, 'snapshot.json');
  const s = stat(file);
  if (!s?.isFile() || s.nlink !== 1 || s.size > 4096) throw new Error('invalid snapshot metadata');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!entryName.test(data.key) || !entryName.test(data.digest) ||
      !Number.isSafeInteger(data.bytes) || data.bytes < 4096 || data.bytes > maxBytes) {
    throw new Error('invalid snapshot metadata');
  }
  return data;
}

export function prune(root, reserve = 0) {
  const now = Date.now();
  const entries = [];
  for (const name of fs.readdirSync(root).filter((name) => entryName.test(name))) {
    const entry = path.join(root, name);
    try {
      const data = metadata(entry);
      const used = stat(entry).mtimeMs;
      if (data.key !== name || used > now + 1000 || now - used >= maxAge) throw new Error('stale snapshot');
      entries.push({ entry, used, bytes: data.bytes });
    } catch { remove(entry); }
  }
  let bytes = reserve;
  let count = reserve ? 1 : 0;
  for (const entry of entries.sort((a, b) => b.used - a.used)) {
    if (count >= maxEntries || bytes + entry.bytes > maxBytes) remove(entry.entry);
    else { bytes += entry.bytes; count++; }
  }
}

export function restore(root, key, plan, dest, nativeClone) {
  const entry = path.join(root, key);
  if (!stat(entry)) return null;
  const payload = path.join(entry, 'tree');
  const data = metadata(entry);
  if (!safeDirectory(payload) || data.key !== key) throw new Error('invalid snapshot layout');
  const source = inventory(payload, plan);
  if (source.digest !== data.digest || source.bytes !== data.bytes) throw new Error('snapshot integrity mismatch');
  clone(payload, dest, source.roots, nativeClone);
  const copy = inventory(dest, plan);
  if (copy.digest !== source.digest) throw new Error('restored tree integrity mismatch');
  const now = new Date();
  fs.utimesSync(entry, now, now);
  return copy;
}

export function publish(root, key, plan, from, source, nativeClone) {
  if (source.bytes > maxBytes) throw new Error('snapshot exceeds storage budget');
  const entry = path.join(root, key);
  // An existing entry can be valid but on a volume we could not clone from.
  if (stat(entry)) return;
  prune(root, source.bytes);
  const tmp = path.join(root, '.lock', 'publish');
  const payload = path.join(tmp, 'tree');
  fs.mkdirSync(tmp, { mode: 0o700 });
  fs.mkdirSync(payload, { mode: 0o700 });
  clone(from, payload, source.roots, nativeClone);
  if (inventory(payload, plan).digest !== source.digest) throw new Error('published tree integrity mismatch');
  fs.writeFileSync(path.join(tmp, 'snapshot.json'), JSON.stringify({ key, digest: source.digest, bytes: source.bytes }), { mode: 0o600 });
  fs.renameSync(tmp, entry);
}
