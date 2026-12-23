import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST, findViolations, isTest, manifestLevels, withoutTests } from './check-data-dir-joins.mjs';

const MANIFEST_TEXT = `
pub const PROFILE_ENTRIES: &[&str] = &[
    "memory",
    "comments.json",
    "skills.json",
    "skills.before-plugins.json",
    "vaizer.json",
    "design.json",
    "benchmarks.json",
    "plugins",
];
pub const MACHINE_ENTRIES: &[&str] = &[
    "runners",
    "engine",
    "remote.json",
];
`;

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'data-dir-joins-'));
  for (const [path, text] of Object.entries({ [MANIFEST]: MANIFEST_TEXT, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, files: Object.keys(files), done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a join on the data folder outside the profiles module is refused', () => {
  const r = repo({
    'crates/nekkod/src/new_store.rs': 'fn f(data_dir: &Path) {\n    let p = data_dir.join("new.json");\n}\n',
    'crates/nekkod/src/other.rs': 'fn g(ctx: &Ctx) { ctx.workspace.data_dir().join("x"); }\nfn h(cfg: &Cfg) { Path::new(&cfg.data_dir).join("logs"); }\n',
  });
  try {
    const found = findViolations(r.root, r.files);
    assert.deepEqual(found.map((v) => `${v.file}:${v.line}`), [
      'crates/nekkod/src/new_store.rs:2',
      'crates/nekkod/src/other.rs:1',
      'crates/nekkod/src/other.rs:2',
    ]);
  } finally {
    r.done();
  }
});

test('the profiles module and the allowlisted names pass', () => {
  const r = repo({
    'crates/nekkod/src/profiles/scope.rs': 'fn f(data_dir: &Path) { data_dir.join(entry); }\n',
    'crates/nekko-workspace/src/comments.rs': 'fn file(data_dir: &Path) { data_dir.join("comments.json"); }\n',
  });
  try {
    assert.deepEqual(findViolations(r.root, r.files), []);
  } finally {
    r.done();
  }
});

test('an allowlisted file may join only its own names', () => {
  const r = repo({ 'crates/nekko-workspace/src/comments.rs': 'fn file(data_dir: &Path) { data_dir.join("other.json"); }\n' });
  try {
    const found = findViolations(r.root, r.files);
    assert.equal(found.length, 1);
    assert.match(found[0].why, /joins other\.json .* only comments\.json/);
  } finally {
    r.done();
  }
});

test('an allowlisted name has to be classified at its level', () => {
  const r = repo({});
  writeFileSync(join(r.root, MANIFEST), MANIFEST_TEXT.replace('    "remote.json",\n', ''));
  try {
    const found = findViolations(r.root, []);
    assert.deepEqual(found.map((v) => v.why), [`remote.json is not a machine-level entry in ${MANIFEST}`]);
  } finally {
    r.done();
  }
});

test('test modules are skipped, but code after them and after a `mod x;` is not', () => {
  const text = [
    'fn a() {}',
    '#[cfg(test)]',
    'mod tests;',
    '#[cfg(test)]',
    'mod inline_tests {',
    '    fn t() { let s = "}"; let c = \'{\'; data_dir.join("x"); }',
    '}',
    'fn b(data_dir: &Path) { data_dir.join("y"); }',
  ].join('\n');
  const kept = withoutTests(text);
  assert.equal(kept.split('\n').length, text.split('\n').length);
  assert.doesNotMatch(kept, /join\("x"\)/);
  assert.match(kept, /join\("y"\)/);
  assert.ok(isTest('crates/nekkod/tests/daemon/engine.rs'));
  assert.ok(isTest('crates/nekkod/src/voice_tests.rs'));
  assert.ok(!isTest('crates/nekkod/src/turns.rs'));
});

test('the manifest parser reads both lists', () => {
  const levels = manifestLevels(MANIFEST_TEXT);
  assert.equal(levels.get('memory'), 'profile');
  assert.equal(levels.get('runners'), 'machine');
  assert.equal(levels.size, 11);
});

test('this repository passes', () => {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  assert.deepEqual(findViolations(root), []);
});
