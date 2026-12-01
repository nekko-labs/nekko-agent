// Explains npm's EBADENGINE warnings during `npm run dev`: reads every package's
// `engines.node` from package-lock.json and, when the running Node is too old for
// any of them, prints a banner naming the version to update to. Never fails the
// build: a check that cannot run stays quiet.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ORDER = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// '22', '22.x', 'v22.1', '6.*' → [major, minor|null, patch|null]; null when not a version.
export function parseVersion(text) {
  const m = /^v?(\d+|[x*])(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?(?:[-+].*)?$/i.exec(text.trim());
  if (!m) return null;
  const part = s => (s === undefined || /^[x*]$/i.test(s) ? null : Number(s));
  const [maj, min, pat] = [part(m[1]), part(m[2]), part(m[3])];
  if (maj === null) return [null, null, null];
  return [maj, min === null ? null : min, min === null ? null : pat];
}

// One space-separated comparator set → [{ op, v }] with full versions, or null if unknown syntax.
function comparators(set) {
  const out = [];
  const tokens = set.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    const [, op = '', rest] = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(token);
    const v = parseVersion(rest);
    if (!v) return null;
    const [maj, min, pat] = v;
    if (maj === null) continue; // '*' matches everything
    const lo = [maj, min ?? 0, pat ?? 0];
    const nextUp = min === null ? [maj + 1, 0, 0] : pat === null ? [maj, min + 1, 0] : null;
    if (op === '' || op === '=') {
      if (nextUp) out.push({ op: '>=', v: lo }, { op: '<', v: nextUp });
      else out.push({ op: '=', v: lo });
    } else if (op === '^') {
      const hi = maj > 0 || min === null ? [maj + 1, 0, 0] : min > 0 || pat === null ? [0, min + 1, 0] : [0, 0, pat + 1];
      out.push({ op: '>=', v: lo }, { op: '<', v: hi });
    } else if (op === '~') {
      out.push({ op: '>=', v: lo }, { op: '<', v: min === null ? [maj + 1, 0, 0] : [maj, min + 1, 0] });
    } else if (op === '>') {
      out.push(nextUp ? { op: '>=', v: nextUp } : { op: '>', v: lo });
    } else if (op === '<=') {
      out.push(nextUp ? { op: '<', v: nextUp } : { op: '<=', v: lo });
    } else {
      out.push({ op, v: lo });
    }
  }
  return out;
}

const test = (version, { op, v }) => {
  const c = ORDER(version, v);
  return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : op === '<=' ? c <= 0 : c === 0;
};

// node-semver's subset that package engines use: ||, ^, ~, comparators, x-ranges, hyphen ranges.
// Returns null for syntax it does not understand, so the caller can skip it.
export function parseRange(range) {
  const sets = [];
  for (const raw of String(range).split('||')) {
    const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(raw);
    const set = hyphen ? comparators(`>=${hyphen[1]} <=${hyphen[2]}`) : comparators(raw);
    if (!set) return null;
    sets.push(set);
  }
  return sets;
}

export const satisfies = (version, sets) => sets.some(set => set.every(c => test(version, c)));

// engines.node of every package npm would install on this platform, one entry per name@version.
export function engineRanges(lock, { platform = process.platform, arch = process.arch } = {}) {
  const fits = (list, value) => !Array.isArray(list) || list.length === 0 || list.includes(value) ||
    (list.every(x => x.startsWith('!')) && !list.includes(`!${value}`));
  const found = new Map();
  for (const [path, pkg] of Object.entries(lock.packages ?? {})) {
    const range = pkg.engines?.node;
    if (!path || typeof range !== 'string' || !fits(pkg.os, platform) || !fits(pkg.cpu, arch)) continue;
    const sets = parseRange(range);
    if (!sets) continue;
    const at = path.lastIndexOf('node_modules/');
    const name = `${pkg.name ?? (at < 0 ? path : path.slice(at + 'node_modules/'.length))}@${pkg.version}`;
    found.set(name, { name, range, sets });
  }
  return [...found.values()];
}

// The lowest version at or above `version` that every range accepts, preferring the
// current major line (a patch/minor update) over jumping majors. Null if none exists.
export function recommend(version, allSets) {
  const candidates = [version];
  for (const sets of allSets) for (const set of sets) for (const c of set) {
    if (c.op === '>=' || c.op === '=') candidates.push(c.v);
    if (c.op === '>') candidates.push([c.v[0], c.v[1], c.v[2] + 1]);
  }
  const ok = candidates
    .filter(v => ORDER(v, version) >= 0 && allSets.every(sets => satisfies(v, sets)))
    .sort(ORDER);
  return ok.find(v => v[0] === version[0]) ?? ok[0] ?? null;
}

export function banner(version, offenders, target, { color = false } = {}) {
  const v = x => x.join('.');
  const lines = [
    `Node ${v(version)} is older than some dependencies support.`,
    ...offenders.map(o => `  ${o.name} needs ${o.range}`),
    '',
    target
      ? `Update Node to ${v(target)} or newer${target[0] === version[0] ? ` (the latest ${target[0]}.x is fine)` : ''}.`
      : 'No single Node version satisfies every dependency; check the ranges above.',
    'Get it from https://nodejs.org or your version manager, then reopen the terminal.',
    'The npm EBADENGINE warnings above are this; the build carries on.',
  ];
  const width = Math.max(...lines.map(l => l.length));
  const paint = s => (color ? `\x1b[33m${s}\x1b[0m` : s);
  return [
    paint(`┌${'─'.repeat(width + 2)}┐`),
    ...lines.map(l => paint('│ ') + l.padEnd(width) + paint(' │')),
    paint(`└${'─'.repeat(width + 2)}┘`),
  ].join('\n');
}

export function check(lock, version = process.versions.node.split('.').map(Number), opts) {
  const all = engineRanges(lock, opts);
  const offenders = all.filter(o => !satisfies(version, o.sets));
  if (!offenders.length) return null;
  return { offenders, target: recommend(version, all.map(o => o.sets)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    const version = process.versions.node.split('.').map(Number);
    const result = check(lock, version);
    if (result) console.warn(`\n${banner(version, result.offenders, result.target, { color: process.stderr.isTTY })}\n`);
  } catch {
    // A preflight hint must never stop the dev build.
  }
}
