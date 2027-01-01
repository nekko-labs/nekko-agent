import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { release } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cloneBackend, closeCache, inventory, openCache, prune, publish, remove, restore, sha, stat } from './storage-installs-cache.mjs';

const ci = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--install-strategy=hoisted',
  '--include=dev', '--include=optional', '--include=peer', '--global=false', '--registry=https://registry.npmjs.org/'];
const scratchName = '.storage-installs.lock';
const component = /^[a-zA-Z0-9_@][a-zA-Z0-9_.@-]*$/;
const safePath = (p) => typeof p === 'string' && p.split('/').every((part) => component.test(part));
const registrySpec = /^(?:npm:(?:@[\w.-]+\/)?[\w.-]+@)?[\w.*^~<>=| +\-]+$/;

function requireSafeSpecs(pkg) {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides']) {
    function check(fields) {
      for (const spec of Object.values(fields ?? {})) {
        if (typeof spec === 'string' && (registrySpec.test(spec) || (field === 'overrides' && /^\$[\w@/.-]+$/.test(spec)))) continue;
        if (field === 'overrides' && spec && typeof spec === 'object' && !Array.isArray(spec)) check(spec);
        else throw new Error(`unsupported dependency source in ${field}`);
      }
    }
    check(pkg[field]);
  }
}

function inspectTarget(root) {
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    if (stat(path.join(dir, 'node_modules'))) throw new Error('ancestor has a node_modules tree; use a separate disposable directory');
    if (path.dirname(dir) === dir) break;
  }
  function walk(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.git' || (dir === root && item.name === scratchName)) continue;
      if (/^node_modules$/i.test(item.name) || /^\.npmrc$/i.test(item.name) || /^npm-shrinkwrap\.json$/i.test(item.name)) {
        throw new Error(`refusing existing ${item.name} at ${path.relative(root, dir) || '.'}`);
      }
      if (item.isSymbolicLink()) throw new Error('use a disposable checkout without source symlinks');
      if (item.isDirectory()) walk(path.join(dir, item.name));
    }
  }
  walk(root);
}

function inputPlan(root) {
  const files = new Map();
  function json(file) {
    const full = path.join(root, file);
    if (!stat(full)?.isFile()) throw new Error(`missing regular ${file}`);
    const content = fs.readFileSync(full);
    files.set(file, content);
    return JSON.parse(content);
  }
  const pkg = json('package.json');
  const lock = json('package-lock.json');
  const workspaces = pkg.workspaces ?? [];
  if (lock.lockfileVersion !== 3 || !lock.packages?.[''] || !Array.isArray(workspaces) ||
      workspaces.some((p) => !safePath(p) || p.split('/').includes('node_modules')) ||
      new Set(workspaces).size !== workspaces.length) throw new Error('requires lockfile v3 and literal workspace paths');
  const links = new Map();
  const projects = new Set(['', ...workspaces]);
  const registry = [];
  requireSafeSpecs(pkg);
  for (const ws of workspaces) {
    if (!Object.hasOwn(lock.packages, ws) || !stat(path.join(root, ws))?.isDirectory()) throw new Error('unlocked or missing workspace');
    const member = json(`${ws}/package.json`);
    requireSafeSpecs(member);
    const bins = typeof member.bin === 'string' ? [member.bin] : Object.values(member.bin ?? {});
    if (member.directories?.bin || bins.some((bin) => {
      const p = typeof bin === 'string' ? bin.replace(/^\.\//, '') : bin;
      return !safePath(p) || stat(path.join(root, ws, p));
    })) throw new Error('verification installs require unbuilt workspace bins at safe relative paths');
  }
  for (const [file, dep] of Object.entries(lock.packages)) {
    requireSafeSpecs(dep);
    if (projects.has(file)) continue;
    if (!safePath(file) || !file.split('/').includes('node_modules') ||
        ![...projects].some((p) => file.startsWith(p ? `${p}/node_modules/` : 'node_modules/'))) {
      throw new Error('unsupported lockfile path');
    }
    if (dep.link && workspaces.includes(dep.resolved) && file === `node_modules/${JSON.parse(files.get(`${dep.resolved}/package.json`)).name}`) {
      links.set(file, dep.resolved);
    } else if (!dep.link && typeof dep.resolved === 'string' &&
        /^https:\/\/registry\.npmjs\.org\/[^?#]+$/.test(dep.resolved) &&
        /^sha(?:512|384|256|1)-[A-Za-z0-9+/]+={0,2}$/.test(dep.integrity ?? '')) {
      registry.push([file, dep]);
    } else throw new Error('requires integrity-pinned public npm packages and local workspace links only');
  }
  if (new Set(links.values()).size !== workspaces.length) throw new Error('missing lockfile workspace links');
  return { files, links, registry, roots: ['node_modules', ...[...workspaces].sort().map((p) => `${p}/node_modules`)] };
}

function npmCli() {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(dir, 'npm');
    if (!stat(file)) continue;
    const real = fs.realpathSync(file);
    if (path.basename(real) === 'npm-cli.js') return real;
  }
  throw new Error('put a standard Node npm CLI (npm-cli.js) on PATH');
}

function install(root, scratch, location) {
  inspectTarget(root);
  const plan = inputPlan(root);
  const npm = npmCli();
  const home = path.join(scratch, 'home');
  fs.mkdirSync(home);
  // Do not pass credentials, NODE_OPTIONS, NODE_ENV, npm config, proxies, or
  // per-user paths. Run npm on manifests only, never inside the checkout.
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home,
    LC_ALL: 'C', TMPDIR: home, npm_config_cache: path.join(home, 'cache'),
    npm_config_userconfig: path.join(home, 'user.npmrc'), npm_config_globalconfig: path.join(home, 'global.npmrc') };
  const run = (args, cwd = home) => {
    const r = spawnSync(process.execPath, [npm, ...args], { cwd, env, encoding: 'utf8' });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`npm failed (${r.status ?? r.signal}): ${r.stderr.trim()}`);
    return r.stdout.trim();
  };
  const runtime = process.report.getReport().header;
  const npmVersion = run(['--version']);
  if (!/^11\./.test(npmVersion)) throw new Error(`requires npm 11 (found ${npmVersion})`);
  const builtin = path.resolve(npm, '../../npmrc');
  const identity = [1, ci, process.platform, process.arch, release(), process.versions, runtime.glibcVersionRuntime,
    fs.statSync(root).dev, stat(root).mode & 0o777, process.umask(), fs.realpathSync(process.execPath), npm, npmVersion,
    stat(builtin) ? sha(fs.readFileSync(builtin)) : null];
  const fileKeys = (p) => Array.from(p.files, ([file, data]) => [file, sha(data)]);
  const key = sha(JSON.stringify([identity, fileKeys(plan)]));
  const stage = path.join(scratch, 'tree');
  const reset = () => { remove(stage); fs.mkdirSync(stage, { mode: 0o700 }); };
  reset();
  const nativeClone = cloneBackend(scratch);
  let cache;
  let result;
  const warn = (err) => console.error(`storage-installs: snapshot unavailable: ${err.message}`);
  try {
    if (location) {
      try {
        cache = openCache(location, root);
        prune(cache);
        result = restore(cache, key, plan, stage, nativeClone);
      } catch (err) {
        warn(err);
        // Drop the bad key, not the rest of the store. In particular, another
        // process's lock is never ours to remove.
        if (cache) {
          try { remove(path.join(cache, key)); } catch (cleanupError) { warn(cleanupError); }
        }
        reset();
      }
    }
    const hit = Boolean(result);
    if (!hit) {
      for (const [file, contents] of plan.files) {
        const full = path.join(stage, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, contents);
      }
      const output = run(ci, stage);
      if (output) console.error(output);
      // npm may consider a failed optional dependency a successful install.
      // Do not persist one missing a compatible locked package.
      result = inventory(stage, plan, { bounded: false });
      const allows = (list, value) => !list || (!list.includes(`!${value}`) &&
        (list.every((v) => v.startsWith('!')) || list.includes(value) || list.includes('any')));
      const libc = process.platform === 'linux' ? (runtime.glibcVersionRuntime ? 'glibc' : 'musl') : undefined;
      const complete = plan.registry.every(([file, dep]) => stat(path.join(stage, file))?.isDirectory() ||
        (dep.optional && (!allows(dep.os, process.platform) || !allows(dep.cpu, process.arch) || !allows(dep.libc, libc))));
      if (cache && complete) {
        try { publish(cache, key, plan, stage, result, nativeClone); } catch (err) { warn(err); }
      } else if (cache) warn(new Error('a compatible locked package is missing'));
    }
    inspectTarget(root);
    if (JSON.stringify(fileKeys(inputPlan(root))) !== JSON.stringify(fileKeys(plan))) throw new Error('install inputs changed during verification');
    const moved = [];
    try {
      for (const dir of result.roots) {
        fs.renameSync(path.join(stage, dir), path.join(root, dir));
        moved.push(dir);
      }
    } catch (err) {
      for (const dir of moved.reverse()) fs.renameSync(path.join(root, dir), path.join(stage, dir));
      throw err;
    }
    return { mode: hit ? 'snapshot-hit' : 'isolated-install', key, logicalBytesWithOverhead: result.bytes };
  } finally {
    if (cache) closeCache(cache);
  }
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { disposable: { type: 'boolean' }, cache: { type: 'string' } } });
  if (positionals.length !== 1 || !values.disposable) throw new Error('usage: node scripts/storage-installs.mjs <disposable-checkout> --disposable [--cache <private-directory>]');
  if (!['darwin', 'linux'].includes(process.platform)) throw new Error('supported on macOS and Linux only');
  const root = fs.realpathSync.native(positionals[0]);
  if (!stat(root)?.isDirectory() || root === path.parse(root).root) throw new Error('expected a disposable checkout directory');
  const scratch = path.join(root, scratchName);
  fs.mkdirSync(scratch, { mode: 0o700 });
  try { console.log(JSON.stringify(install(root, scratch, values.cache))); }
  finally { remove(scratch); }
} catch (err) {
  console.error(`storage-installs: ${err.message}`);
  process.exitCode = 1;
}
