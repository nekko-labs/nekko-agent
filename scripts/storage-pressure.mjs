#!/usr/bin/env node
import * as fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const usage = `Usage (macOS/Linux; emits JSON):
  node scripts/storage-pressure.mjs report --root NAME=PATH [--root NAME=PATH ...]
    [--budget NAME=BYTES ...] [--min-free-bytes BYTES]
  node scripts/storage-pressure.mjs compare BASE.json CURRENT.json --max-growth-bytes BYTES
  node scripts/storage-pressure-bench.mjs
Exit codes: 0 within limits, 1 threshold breached, 2 invalid input or failed measurement.`;

const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const isBytes = (value) => Number.isSafeInteger(value) && value >= 0;
function bytes(value) {
  if (!/^\d+$/.test(value) || !isBytes(Number(value))) throw new Error(`Invalid byte count: ${value}`);
  return Number(value);
}
function pairs(args = []) {
  const map = new Map();
  for (const arg of args) {
    const i = arg.indexOf('=');
    const name = arg.slice(0, i);
    if (i < 1 || !validName.test(name) || !arg.slice(i + 1) || map.has(name)) {
      throw new Error(`Expected unique NAME=VALUE: ${arg}`);
    }
    map.set(name, arg.slice(i + 1));
  }
  return map;
}

const stat = (file) => fs.lstatSync(file, { bigint: true });
const dirUnchanged = (a, b) => b.isDirectory() && a.dev === b.dev && a.ino === b.ino &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

export function measureTree(root) {
  const top = stat(root);
  if (!top.isDirectory()) throw new Error(`Expected a directory, not a link: ${root}`);
  let logical = 0n;
  let allocated = 0n;
  let files = 0;
  const skipped = { links: 0, otherDevices: 0, special: 0 };
  const hardlinks = new Set();
  function walk(dir, before) {
    // Buffer names also handle Unix paths that are not valid UTF-8.
    for (const name of fs.readdirSync(dir, { encoding: 'buffer' })) {
      const file = Buffer.concat([Buffer.from(dir), Buffer.from('/'), name]);
      const entry = stat(file);
      if (entry.isSymbolicLink()) skipped.links++;
      else if (entry.dev !== top.dev) skipped.otherDevices++;
      else if (entry.isDirectory()) walk(file, entry);
      else if (entry.isFile()) {
        files++;
        logical += entry.size;
        if (entry.nlink > 1n) {
          if (hardlinks.has(entry.ino)) continue;
          hardlinks.add(entry.ino);
        }
        allocated += entry.blocks * 512n;
      } else skipped.special++;
    }
    if (!dirUnchanged(before, stat(dir))) throw new Error(`Directory changed during scan of ${root}`);
  }
  walk(root, top);
  return { files, logicalBytes: bytes(logical), allocatedEstimateBytes: bytes(allocated), skipped };
}

function report(roots, budgets, minFreeBytes) {
  if (!roots.size) throw new Error('Pass at least one --root NAME=PATH');
  for (const [name, limit] of budgets) {
    if (!roots.has(name)) throw new Error(`No root named ${name}`);
    budgets.set(name, bytes(limit));
  }
  const canonical = new Map();
  for (const [name, dir] of roots) {
    const absolute = path.resolve(dir);
    if (!stat(absolute).isDirectory()) throw new Error(`Expected a directory, not a link: ${dir}`);
    const root = fs.realpathSync(absolute);
    const contains = (a, b) => b === a || b.startsWith(a.endsWith('/') ? a : `${a}/`);
    if ([...canonical.values()].some((other) => contains(other, root) || contains(root, other))) {
      throw new Error(`Overlapping roots: ${name}`);
    }
    canonical.set(name, root);
  }
  const rows = [...canonical].map(([name, root]) => {
    const measured = measureTree(root);
    const { bsize, bavail } = fs.statfsSync(root, { bigint: true });
    const volumeAvailableBytes = bytes(bsize * bavail);
    const logicalBudgetBytes = budgets.get(name) ?? null;
    return { name, root, ...measured, volumeAvailableBytes, logicalBudgetBytes,
      overBudget: logicalBudgetBytes !== null && measured.logicalBytes > logicalBudgetBytes,
      belowFreeFloor: minFreeBytes !== null && volumeAvailableBytes < minFreeBytes };
  });
  return { schemaVersion: 1, kind: 'storage-pressure-report', minFreeBytes, roots: rows,
    breached: rows.some((row) => row.overBudget || row.belowFreeFloor) };
}

function readSnapshot(file) {
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (snapshot?.schemaVersion !== 1 || snapshot.kind !== 'storage-pressure-report' ||
      !Array.isArray(snapshot.roots) || !snapshot.roots.length) throw new Error(`Invalid report: ${file}`);
  const rows = new Map();
  for (const row of snapshot.roots) {
    if (typeof row?.name !== 'string' || !validName.test(row.name) || rows.has(row.name) ||
        typeof row.root !== 'string' || !path.isAbsolute(row.root) ||
        !isBytes(row.logicalBytes) || !isBytes(row.allocatedEstimateBytes)) throw new Error(`Invalid root in ${file}`);
    rows.set(row.name, row);
  }
  return rows;
}

function compare([baselineFile, currentFile], maxGrowthBytes) {
  const baseline = readSnapshot(baselineFile);
  const current = readSnapshot(currentFile);
  if (baseline.size !== current.size) throw new Error('Reports must cover the same named canonical roots');
  const roots = [...current].map(([name, row]) => {
    const before = baseline.get(name);
    if (before?.root !== row.root) throw new Error('Reports must cover the same named canonical roots');
    const logicalGrowthBytes = row.logicalBytes - before.logicalBytes;
    return { name, root: row.root, beforeLogicalBytes: before.logicalBytes, afterLogicalBytes: row.logicalBytes,
      logicalGrowthBytes, allocatedEstimateDeltaBytes: row.allocatedEstimateBytes - before.allocatedEstimateBytes,
      regressed: logicalGrowthBytes > maxGrowthBytes };
  });
  return { schemaVersion: 1, kind: 'storage-pressure-comparison', maxGrowthBytes, roots,
    breached: roots.some((row) => row.regressed) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === '--help' && !args.length) console.log(usage);
    else {
      if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Supported on macOS and Linux only');
      const string = { type: 'string' };
      const multiple = { ...string, multiple: true };
      let result;
      if (command === 'report') {
        const { values } = parseArgs({ args, options: { root: multiple, budget: multiple, 'min-free-bytes': string } });
        result = report(pairs(values.root), pairs(values.budget),
          values['min-free-bytes'] === undefined ? null : bytes(values['min-free-bytes']));
      } else if (command === 'compare') {
        const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { 'max-growth-bytes': string } });
        if (positionals.length !== 2 || values['max-growth-bytes'] === undefined) throw new Error(usage);
        result = compare(positionals, bytes(values['max-growth-bytes']));
      } else throw new Error(usage);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.breached ? 1 : 0;
    }
  } catch (error) {
    console.error(`storage-pressure: ${error.message}`);
    process.exitCode = 2;
  }
}
