import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ciScope, codeqlLanguages, FILE_LIST_CAP } from './ci-scope.mjs';

const pr = (files, labels = []) => ciScope({ event: 'pull_request', files, labels });
const full = { build: true, daemon_os: ['ubuntu-latest', 'windows-latest', 'macos-latest'], capture_os: ['windows-latest', 'macos-latest'], perf: true, itests: true, licenses: false };
// Every PR result builds and runs the itests (which follow build), unless a test says not.
const p = (scope) => ({ build: true, licenses: false, ...scope, itests: scope.build !== false });
const none = { daemon_os: [], capture_os: [], perf: false };

test('the schedule, main pushes and manual dispatches run every job on every OS', () => {
  for (const event of ['schedule', 'push', 'workflow_dispatch']) assert.deepEqual(ciScope({ event, files: ['README.md'] }), full, event);
});

test('a docs-only change runs build and the itests, not the speed contract', () => {
  const docs = ['spec/chat/find-in-this-chat.md', 'docs/guide.md', 'apps/website/index.html'];
  assert.deepEqual(pr(docs), p(none));
});

test('a Rust change runs the Linux daemon job and the speed contract with no label; Windows needs its label', () => {
  assert.deepEqual(pr(['crates/nekkod/src/main.rs']), p({ ...none, daemon_os: ['ubuntu-latest'], perf: true }));
  assert.deepEqual(pr(['crates/nekkod/src/main.rs'], ['deploy:windows']), p({ daemon_os: ['ubuntu-latest', 'windows-latest'], capture_os: [], perf: true }));
});

test('a path the daemon job tests runs it on Linux with no label; other paths do not', () => {
  for (const file of ['crates/nekkod/tests/daemon/automation.rs', 'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rustfmt.toml', 'packages/shared/src/phone-access.ts', 'packages/profile/src/user-data.ts', 'plugins/notes/nekko.json']) {
    assert.deepEqual(pr([file]).daemon_os, ['ubuntu-latest'], file);
  }
  for (const file of ['apps/desktop/src/renderer/App.tsx', 'packages/profile/src/legacy-profiles.ts', 'apps/ios/App/AppModel.swift', 'docs/guide.md']) {
    assert.deepEqual(pr([file]).daemon_os, [], file);
  }
});

// Files the daemon job need not run for, and why.
const NOT_TESTED = new Set([
  'AGENTS.md', // Sample guidance for an ignored measurement (tests/daemon/turns.rs); no check reads it.
]);

/** The repo files outside crates/ that the crates name in a string: `include_str!`, or a path joined to the crate's folder. */
function readByCrates() {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
  const files = new Set(tracked);
  const read = new Map();

  for (const source of tracked.filter(file => /^crates\/.*\.rs$/.test(file))) {
    const text = readFileSync(posix.join(cwd, source), 'utf8');
    const crate = source.split('/').slice(0, 2).join('/');
    // A helper that joins "../.." to the crate's folder: its other strings are paths from the repo root.
    const fromRoot = /CARGO_MANIFEST_DIR[\s\S]{0,40}"\.\.\/\.\."/.test(text);

    for (const [, literal] of text.matchAll(/"([^"\\\n]+)"/g)) {
      const path = literal.replace(/^cargo:rerun-if-changed=/, '').replace(/^\//, '');
      const candidates = path.includes('../') ? [posix.join(posix.dirname(source), path), posix.join(crate, path)] : fromRoot ? [path] : [];
      for (const file of candidates) if (files.has(file) && !file.startsWith('crates/')) read.set(file, source);
    }
  }
  return read;
}

test('every file the crates read outside crates/ runs the daemon job', () => {
  const read = readByCrates();
  // One of each way a crate names a file, so a scan that stops finding them fails here.
  for (const file of ['packages/profile/src/user-data.ts', 'plugins/index.json', 'apps/ios/Protocol/Tests/NekkoProtocolTests/Fixtures/step-up.json']) {
    assert.ok(read.has(file), `the scan finds ${file}`);
  }

  const missing = [...read].filter(([file]) => !NOT_TESTED.has(file) && !pr([file]).daemon_os.length);
  assert.deepEqual(missing.map(([file, source]) => `${file} (read by ${source})`), [], 'add these to DAEMON in ci-scope.mjs');
});

test('a renderer change: capture only with deploy:windows on the PR; the speed contract runs on the PR', () => {
  assert.deepEqual(pr(['apps/desktop/src/renderer/App.tsx']), p({ ...none, perf: true }));
  assert.deepEqual(pr(['apps/desktop/src/renderer/App.tsx'], ['deploy:windows']), p({ daemon_os: [], capture_os: ['windows-latest'], perf: true }));
});

test('either the perf wall navigation helper or the Local Web UI engine selects perf on its own', () => {
  for (const file of ['apps/desktop/scripts/wall-view-navigation.cjs', 'apps/cli/src/engine.ts']) {
    assert.equal(pr([file]).perf, true, file);
  }
});

test('a desktop main-process change skips perf, which measures the Local Web UI', () => {
  assert.equal(pr(['apps/desktop/src/main/index.ts']).perf, false);
});

test('a native browser patch or build-script change runs capture, which builds it, with deploy:windows', () => {
  for (const file of ['vendor/agent-browser/stdio.patch', 'scripts/build-agent-browser.mjs']) {
    assert.deepEqual(pr([file], ['deploy:windows']), p({ daemon_os: [], capture_os: ['windows-latest'], perf: false }), file);
  }
});

test('a shared contract change runs the daemon job, capture and the speed contract', () => {
  assert.deepEqual(pr(['packages/shared/src/phone-access.ts'], ['deploy:windows']), p({ daemon_os: ['ubuntu-latest', 'windows-latest'], capture_os: ['windows-latest'], perf: true }));
});

test('a profile change runs capture; the daemon only for the file its tests read', () => {
  assert.deepEqual(pr(['packages/profile/src/legacy-profiles.ts'], ['deploy:windows']), p({ daemon_os: [], capture_os: ['windows-latest'], perf: true }));
  assert.deepEqual(pr(['packages/profile/src/user-data.ts'], ['deploy:windows']), p({ daemon_os: ['ubuntu-latest', 'windows-latest'], capture_os: ['windows-latest'], perf: true }));
});

test("an iPhone-only change to a golden copy runs the daemon job, not build or the itests", () => {
  assert.deepEqual(pr(['apps/ios/Protocol/Tests/NekkoProtocolTests/Fixtures/step-up.json']), p({ build: false, daemon_os: ['ubuntu-latest'], capture_os: [], perf: false }));
});

test('labels opt a PR into Windows and macOS; the speed contract follows its paths, or ci:perf', () => {
  assert.deepEqual(pr(['crates/nekkod/src/main.rs', 'apps/desktop/src/main/index.ts'], ['deploy:macos']),
    p({ daemon_os: ['ubuntu-latest', 'macos-latest'], capture_os: ['macos-latest'], perf: true }));
  assert.deepEqual(pr(['crates/nekkod/src/main.rs', 'apps/desktop/src/main/index.ts'], ['deploy:windows', 'deploy:macos']),
    p({ daemon_os: ['ubuntu-latest', 'windows-latest', 'macos-latest'], capture_os: ['windows-latest', 'macos-latest'], perf: true }));
  assert.equal(pr(['README.md'], ['ci:perf']).perf, true);
  assert.equal(pr(['README.md']).perf, false);
  assert.equal(pr(['scripts/perf/budgets.mjs']).perf, true);
  assert.equal(pr(['apps/local-web-ui/src/server.ts']).perf, true);
});

test('there is no merge queue tier: a merge_group event runs only what a PR would', () => {
  const files = ['crates/nekkod/src/main.rs', 'scripts/perf/budgets.mjs'];
  assert.deepEqual(ciScope({ event: 'merge_group', files }), pr(files));
});

test('CI, dependency and unknown file lists fall back to every job of the tier', () => {
  for (const files of [['.github/workflows/ci.yml'], ['package-lock.json'], ['scripts/ci-scope.mjs'], [], Array(FILE_LIST_CAP).fill('docs/x.md')]) {
    const label = JSON.stringify(files.slice(0, 1));
    assert.deepEqual(pr(files), p({ daemon_os: ['ubuntu-latest'], capture_os: [], perf: true, licenses: true }), label);
    assert.deepEqual(pr(files, ['deploy:windows']), p({ daemon_os: ['ubuntu-latest', 'windows-latest'], capture_os: ['windows-latest'], perf: true, licenses: true }), label);
  }
});

test('the loopback itests run on every PR that builds, and nightly', () => {
  for (const files of [['crates/nekkod/src/main.rs'], ['scripts/itest-relay-daemon.mjs'], ['.github/workflows/ci.yml'], ['docs/guide.md'], []]) {
    assert.equal(pr(files).itests, true, JSON.stringify(files));
  }
  assert.equal(pr(['apps/ios/App/AppModel.swift']).itests, false, 'a native-app-only change skips build and the itests');
  assert.equal(ciScope({ event: 'schedule', files: ['README.md'] }).itests, true);
});

// The workflow's wiring for them: the job follows the scope output, and `gate`
// waits for it, the speed contract and the daemon job, so any one stops a PR before main.
test('ci.yml runs the itests job from the scope, and gate waits for it, perf and the daemon', () => {
  const yml = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(yml, /^ {6}itests: \$\{\{ steps\.scope\.outputs\.itests \}\}$/m, 'scope exposes itests');
  const job = yml.match(/^ {2}itests:\n([\s\S]*?)(?=^ {2}\S)/m)?.[1];
  assert.ok(job, 'an itests job');
  assert.match(job, /^ {4}if: needs\.scope\.outputs\.run == 'true' && needs\.scope\.outputs\.itests == 'true'$/m);
  assert.match(job, /^ {4}runs-on: ubuntu-latest$/m);
  const commands = job.split(/\r?\n/).map(line => line.trim());
  for (const command of ['itest-turn-variants.mjs', 'itest-relay-daemon.mjs', 'itest-messaging-daemon.mjs', 'itest-small-services.mjs', 'itest-file-recovery.mjs', 'itest-mcp-http.mjs --spawn hypergate']) {
    assert.ok(commands.includes(`run: node scripts/${command}`), `${command} runs`);
  }
  const gate = yml.match(/^ {2}gate:\n {4}needs: \[([^\]]*)\]/m)?.[1];
  assert.ok(gate, 'a gate job');
  const needs = gate.split(',').map((s) => s.trim());
  assert.ok(needs.includes('itests'), 'gate waits for itests');
  assert.ok(needs.includes('perf'), 'gate waits for perf');
  assert.ok(needs.includes('daemon'), 'gate waits for the daemon job');
});

test('a deploy label adds its OS only to the jobs a change already needs', () => {
  // #1023: two Swift UI test files with a macOS label ran the Rust daemon and desktop capture on macOS.
  assert.deepEqual(pr(['apps/ios/UITests/ComputersTests.swift'], ['deploy:macos']), p({ build: false, daemon_os: [], capture_os: [], perf: false }));
  assert.deepEqual(pr(['README.md'], ['deploy:linux', 'deploy:macos', 'deploy:windows']), p({ daemon_os: [], capture_os: [], perf: false }));
  assert.deepEqual(pr(['crates/nekkod/src/main.rs'], ['deploy:macos']).capture_os, []);
});

test('a change only to the native phone apps skips build', () => {
  const native = ['apps/ios/App/AppModel.swift', 'apps/ios/project.yml', 'apps/android/app/src/main/java/Main.kt'];
  assert.deepEqual(pr(native), p({ build: false, daemon_os: [], capture_os: [], perf: false }));
  // Anything else alongside, even docs, builds; so does an unknown list.
  assert.equal(pr([...native, 'docs/guide.md']).build, true);
  assert.equal(pr([...native, 'packages/shared/src/phone-access.ts']).build, true);
  assert.equal(pr([]).build, true);
  assert.equal(ciScope({ event: 'schedule', files: native }).build, true);
});

test('CodeQL analyses the languages a change is in', () => {
  const langs = (files, labels = [], event = 'pull_request') => codeqlLanguages({ event, files, labels });
  assert.deepEqual(langs(['apps/ios/UITests/ComputersTests.swift']), []);
  // Swift runs nightly only (macOS runners are scarce), even with deploy:ios.
  assert.deepEqual(langs(['apps/ios/UITests/ComputersTests.swift'], ['deploy:ios']), []);
  assert.deepEqual(langs(['apps/desktop/src/renderer/App.tsx', 'scripts/x.mjs']), ['javascript-typescript']);
  assert.deepEqual(langs(['crates/nekkod/src/main.rs', 'Cargo.lock']), ['rust']);
  assert.deepEqual(langs(['scripts/perf/plot.py', '.github/workflows/android-native.yml']), ['actions', 'python']);
  assert.deepEqual(langs(['docs/guide.md', 'spec/README.md']), []);
  // Unknown or CI changes: every Linux language, never Swift on a PR.
  assert.deepEqual(langs([]), ['actions', 'javascript-typescript', 'python', 'rust']);
  assert.deepEqual(langs(['.github/workflows/codeql.yml'], ['deploy:ios']), ['actions', 'javascript-typescript', 'python', 'rust']);
  assert.deepEqual(langs(['README.md'], [], 'schedule'), ['actions', 'javascript-typescript', 'python', 'rust', 'swift']);
});

test('ci.yml skips build from the scope, and the compliance check runs in scope for every change', () => {
  const yml = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(yml, /^ {6}build: \$\{\{ steps\.scope\.outputs\.build \}\}$/m);
  const job = name => yml.match(new RegExp(`^ {2}${name}:\\n([\\s\\S]*?)(?=^ {2}\\S)`, 'm'))?.[1] ?? '';
  assert.match(job('build'), /^ {4}if: needs\.scope\.outputs\.run == 'true' && needs\.scope\.outputs\.build == 'true'$/m);
  assert.ok(job('scope').includes('node scripts/check-claude-compliance.mjs'));
  assert.ok(!job('scope').includes('sparse-checkout'), 'the compliance check scans the whole tree');
});

test('the license check runs only when dependencies or the assets list change', () => {
  for (const files of [['apps/desktop/package.json'], ['crates/nekkod/Cargo.toml'], ['Cargo.lock'], ['ASSETS.md'], ['scripts/license-policy.json']]) {
    assert.equal(pr(files).licenses, true, JSON.stringify(files));
  }
  assert.equal(pr(['README.md']).licenses, false);
  assert.equal(pr(['apps/desktop/src/renderer/App.tsx']).licenses, false);
  assert.equal(ciScope({ event: 'schedule' }).licenses, false);
});
