#!/usr/bin/env node
// Fails on a new `data_dir.join(` in crates/ (decision 0078, spec/platform/profiles.md).
//
// Every file the daemon keeps is either one profile's or this computer's, and
// is reached through `ProfileScope` or `MachineDir` (crates/nekkod/src/profiles/),
// never by joining a name onto the raw data folder. A join there would land in
// the wrong place once profiles get folders of their own, and would be missed
// by the migration that moves them. So a join on `data_dir` (also
// `data_dir().join(` and `Path::new(&cfg.data_dir).join(`) is refused outside
// the profiles module and the spots below, each limited to the names it joins.
// Those names must be classified in profiles/manifest.rs at the level given.
//
// Tests (`tests/` folders, `*_tests.rs`, and a file's `#[cfg(test)] mod`) are
// not checked: they build data folders on purpose.
//
//   node scripts/check-data-dir-joins.mjs [root]

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const JOIN = /\bdata_dir(?:\(\))?\)?\.join\(\s*([^),]*)/g;

export const MANIFEST = 'crates/nekkod/src/profiles/manifest.rs';

/**
 * Where a join on `data_dir` is allowed, and which first arguments (a string
 * literal's text, or a constant's name) it may join. `joins: '*'` is the
 * profiles module itself. `level` is where profiles/manifest.rs must put the
 * literal names.
 */
export const ALLOW = [
  { path: 'crates/nekkod/src/profiles/', joins: '*', why: 'the scope module: the one place a profile or machine path is made' },
  // Machine level: what holds no profile content.
  { path: 'crates/nekkod/src/datalock.rs', level: 'machine', joins: ['LOCK_FILE'], why: 'the data folder lock, taken before any scope exists' },
  { path: 'crates/nekkod/src/layout.rs', level: 'machine', joins: ['LAYOUT_FILE'], why: 'the layout guard, checked before any scope exists' },
  { path: 'crates/nekkod/src/runner/keychain.rs', level: 'machine', joins: ['runners/secrets.json'], why: "CI runners' keys" },
  { path: 'crates/nekkod/src/runner/mod.rs', level: 'machine', joins: ['runners'], why: 'CI runners and their virtual machines' },
  { path: 'crates/nekko-machine/src/nudges.rs', level: 'machine', joins: ['FILE'], why: "this computer's model recommendations (recommendations-seen.json)" },
  { path: 'crates/nekko-machine/src/probe.rs', level: 'machine', joins: ['engine'], why: 'the installed engine' },
  { path: 'crates/nekko-remote/src/service.rs', level: 'machine', joins: ['remote.json'], why: 'remote access and paired phones' },
  // Per-profile stores in other crates: nekkod opens them with `ProfileScope::dir()`.
  { path: 'crates/nekko-context/src/gather.rs', level: 'profile', joins: ['memory'], why: "the profile's saved notes" },
  { path: 'crates/nekko-workspace/src/memory.rs', level: 'profile', joins: ['memory'], why: "the profile's saved notes" },
  { path: 'crates/nekko-workspace/src/comments.rs', level: 'profile', joins: ['comments.json'], why: "the profile's comments" },
  { path: 'crates/nekko-workspace/src/design.rs', level: 'profile', joins: ['design.json'], why: "the profile's design boards" },
  { path: 'crates/nekko-workspace/src/skills.rs', level: 'profile', joins: ['skills.json', 'skills.before-plugins.json', 'vaizer.json', 'plugins'], why: "the profile's skills, and the skills its plugins bring" },
  { path: 'crates/nekko-plugins/src/store.rs', level: 'profile', joins: ['plugins'], why: "the profile's installed plugins" },
  { path: 'crates/nekko-plugins/src/style.rs', level: 'profile', joins: ['FILE'], why: "the profile's look (customizations.json)" },
  { path: 'crates/nekko-workspace/src/benchmarks.rs', level: 'profile', joins: ['benchmarks.json'], why: "the profile's benchmark feed cache" },
];

const posix = (p) => p.split(sep).join('/');

/** The Rust files under crates/ that are not tests. */
export function listFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'crates/*.rs'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean).map(posix).filter((f) => !isTest(f));
}

export function isTest(file) {
  return /(^|\/)tests\//.test(file) || /_tests\.rs$/.test(file);
}

// Line by line (each repeat eats one blank or attribute line), so it cannot
// backtrack exponentially on a run of attributes.
const TEST_MOD = /^#\[cfg\(test\)\][ \t\r]*\n(?:[ \t]*(?:#\[[^\n]*)?\n)*[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?mod[ \t]+\w+[ \t\r\n]*\{/gm;

/** The index just past the `}` closing the `{` at `open`, skipping strings, chars and comments. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) return text.length;
    } else if (c === 'r' && /^r#*"/.test(text.slice(i, i + 8)) && !/\w/.test(text[i - 1] ?? '')) {
      const hashes = /^r(#*)"/.exec(text.slice(i))[1];
      const end = text.indexOf(`"${hashes}`, i + hashes.length + 2);
      if (end < 0) return text.length;
      i = end + hashes.length;
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    } else if (c === "'" && /^'(?:\\.|[^\\'])'/.test(text.slice(i, i + 4))) {
      i = text.indexOf("'", i + 2);
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      return i + 1;
    }
  }
  return text.length;
}

/**
 * The file with its inline test modules (`#[cfg(test)] mod x { ... }`) blanked
 * out, line breaks kept so line numbers still match. A `mod tests;`
 * declaration names another file, which `isTest` already skips.
 */
export function withoutTests(text) {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(TEST_MOD)) {
    if (m.index < from) continue;
    const end = closing(text, m.index + m[0].length - 1);
    out += text.slice(from, m.index) + text.slice(m.index, end).replace(/[^\n]/g, '');
    from = end;
  }
  return out + text.slice(from);
}

/** A join's first argument as the allowlist names it: a literal's text, else the expression. */
export function argName(raw) {
  const s = raw.trim();
  const lit = /^"([^"]*)"$/.exec(s);
  return lit ? lit[1] : s;
}

/** The names profiles/manifest.rs lists, by level. */
export function manifestLevels(text) {
  const levels = new Map();
  for (const [name, level] of [['PROFILE_ENTRIES', 'profile'], ['MACHINE_ENTRIES', 'machine']]) {
    const start = text.indexOf(`pub const ${name}`);
    if (start < 0) throw new Error(`${MANIFEST} has no ${name}`);
    const body = text.slice(text.indexOf('[', text.indexOf('=', start)), text.indexOf('];', start));
    for (const line of body.split('\n')) {
      const m = /^\s*"([^"]+)",/.exec(line);
      if (m) levels.set(m[1], level);
    }
  }
  return levels;
}

function allowFor(file) {
  return ALLOW.find((a) => (a.path.endsWith('/') ? file.startsWith(a.path) : file === a.path));
}

/** Every refused join, and every allowlisted name the manifest does not put at its level. */
export function findViolations(root, files = listFiles(root)) {
  const found = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue; // deleted in the working tree
    }
    const code = withoutTests(text);
    for (const m of code.matchAll(JOIN)) {
      const allow = allowFor(file);
      const arg = argName(m[1]);
      if (allow && (allow.joins === '*' || allow.joins.includes(arg))) continue;
      const line = code.slice(0, m.index).split('\n').length;
      found.push({
        file,
        line,
        why: allow
          ? `joins ${arg || '(nothing)'} onto the data folder; this file may join only ${allow.joins.join(', ')}`
          : 'joins onto the data folder: open it from a ProfileScope or MachineDir (crates/nekkod/src/profiles/)',
      });
    }
  }
  let levels;
  try {
    levels = manifestLevels(readFileSync(join(root, MANIFEST), 'utf8'));
  } catch (e) {
    found.push({ file: MANIFEST, line: 0, why: String(e.message ?? e) });
    return found;
  }
  for (const a of ALLOW) {
    if (a.joins === '*') continue;
    for (const name of a.joins) {
      if (/^[A-Z_]+$/.test(name)) continue; // a constant: its value is checked by the manifest's own tests
      const top = name.split('/')[0];
      if (levels.get(top) !== a.level) {
        found.push({ file: a.path, line: 0, why: `${top} is not a ${a.level}-level entry in ${MANIFEST}` });
      }
    }
  }
  return found;
}

function main() {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(import.meta.url), '..', '..'));
  const found = findViolations(root);
  if (found.length === 0) {
    console.log('Data folder joins: none outside the profiles module and its allowlist.');
    return;
  }
  console.error(`Data folder joins: ${found.length} problem(s).`);
  for (const v of found) console.error(`  ${v.file}:${v.line}  ${v.why}`);
  console.error(
    '\nA file in the data folder belongs to a profile or to this computer. Classify it in crates/nekkod/src/profiles/manifest.rs and reach it through ProfileScope::join or MachineDir::join. See scripts/check-data-dir-joins.mjs.',
  );
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
