import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchSecurity, plan, readableName, testArgs } from './ios-evidence-local.mjs';

test('exported attachments get readable, unique names', () => {
  const taken = new Set();
  assert.equal(readableName('card-details-menu_0_DEADDC03-9A36-4CF6-A006-E3F85B7C6CF2.png', taken), 'card-details-menu.png');
  assert.equal(readableName('card-details-menu_1_0A7E37B8-E186-4B9D-9710-EBB69548520F.png', taken), 'card-details-menu-2.png');
  assert.equal(readableName('tree_0_EA8B8712-8FA5-4DC8-B836-30A14FC471ED.txt', taken), 'tree.txt');
  assert.equal(readableName('Screen Shot.png', taken), 'Screen-Shot.png');
});

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

test('mode preset overlays the test file and its fixtures from the harness', () => {
  const opts = plan(['--baseline', A, '--source', B, '--test-file', 'apps/ios/UITests/SecurityComparisonTests.swift', '--only-testing', 'NekkoNativeUITests/SecurityComparisonTests']);
  assert.equal(opts.preset, 'mode');
  assert.equal(opts.harness, B, 'the harness defaults to the source commit, as in the workflow');
  assert.equal(opts.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-27-2');
  assert.deepEqual(opts.overlays, ['apps/ios/UITests/SecurityComparisonTests.swift', 'apps/ios/App/Views/SecurityEvidenceFixture.swift']);
  assert.equal(opts.patchSecurity, true);
  assert.equal(opts.baselineEnv, 'TEST_RUNNER_NEKKO_EVIDENCE_BASELINE');
  assert.deepEqual(opts.revisions, ['before', 'after']);
  const quiet = plan(['--baseline', A, '--source', B, '--harness', C, '--test-file', 'apps/ios/UITests/QuietTranscriptTests.swift', '--only-testing', 'X/Y']);
  assert.equal(quiet.video, 'quiet-transcript.mp4');
  assert.equal(quiet.harness, C);
});

test('an explicit CI runtime overrides the local pin', () => {
  const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0';
  const opts = plan(['--preset', 'groups', '--baseline', A, '--source', B, '--runtime', runtime]);
  assert.equal(opts.runtime, runtime);
});

test('groups and computer-settings presets match their workflows', () => {
  const groups = plan(['--preset', 'groups', '--baseline', A, '--source', B]);
  assert.deepEqual(testArgs(groups, 'before'), ['-only-testing:NekkoNativeUITests/GroupEvidenceTests', '-only-testing:NekkoNativeUITests/PurposeGroupsTests']);
  assert.deepEqual(testArgs(groups, 'after').at(-1), '-only-testing:NekkoNativeTests/ChatGroupPrefsTests');
  assert.equal(groups.prepare.args('before')[0], '--before');
  assert.equal(groups.video, 'groups.mp4');
  const computer = plan(['--preset', 'computer-settings', '--baseline', A, '--source', B, '--only', 'after']);
  assert.deepEqual(computer.revisions, ['after']);
  assert.equal(computer.prepare.only, 'before', 'only the baseline gets the launch route inserted');
  assert.deepEqual(testArgs(computer, 'after'), ['-only-testing:NekkoNativeUITests/ComputerSettingsEvidenceUITests', '-parallel-testing-enabled', 'NO']);
});

test('refuses moving refs, paths outside apps/ios and unknown flags', () => {
  assert.throws(() => plan(['--baseline', 'main', '--source', B, '--preset', 'groups']), /full 40-character/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--harness', 'HEAD', '--preset', 'groups']), /full commit SHA/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--preset', 'custom', '--only-testing', 'X', '--overlay', '../secrets']), /outside apps\/ios/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--preset', 'custom', '--only-testing', 'X', '--overlay', 'apps/ios/../../x']), /outside apps\/ios/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--test-file', 'apps/ios/UITests/X.swift']), /--only-testing/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--preset', 'groups', '--label', 'a/b']), /--label/);
  assert.throws(() => plan(['--baseline', A, '--source', B, '--bogus']), /unknown flag/);
  assert.throws(() => plan(['--baseline']), /needs a value/);
});

test('security patch adds the fixture route once and fails on moved anchors', () => {
  const app = 'let flags = ["-uiTestChatRefresh", "-x"]\n        if ProcessInfo.processInfo.arguments.contains("-uiTestVoiceConversation") { V() }';
  const once = patchSecurity(app);
  assert.match(once, /"-uiTestSecurityEvidence", "-uiTestChatRefresh"/);
  assert.match(once, /SecurityEvidenceFixture\(\) \} else\n {8}if/);
  assert.equal(patchSecurity(once), once);
  assert.throws(() => patchSecurity('nothing here'), /anchors/);
});

/**
 * Runs the real script in a throwaway repo against stand-ins for Apple's tools, so its cleanup is
 * tested without a Mac. The stand-in simulator is a file; `testStep` is what the test run does.
 */
async function runScript(t, testStep, { flags = [], signal } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-evidence-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  const devices = path.join(root, 'devices');
  for (const dir of [path.join(repo, 'scripts'), path.join(repo, 'apps/ios'), bin, devices]) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(fileURLToPath(new URL('./ios-evidence-local.mjs', import.meta.url)), path.join(repo, 'scripts/ios-evidence-local.mjs'));
  fs.writeFileSync(path.join(repo, 'apps/ios/App.swift'), '');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'app');
  const sha = git('rev-parse', 'HEAD');
  const runtimes = JSON.stringify({ runtimes: [{ isAvailable: true, identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', supportedDeviceTypes: [{ identifier: 'x.iPhone-17-Pro' }] }] });
  const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  tool('xcodegen', 'exit 0');
  tool('avconvert', 'while [ "$1" != --output ]; do shift; done; printf small > "$2"');
  tool('xcodebuild', `case "$*" in
  *build-for-testing) mkdir -p DerivedData && echo pcm > DerivedData/cache ;;
  *test-without-building*) while [ "$1" != -resultBundlePath ]; do shift; done; mkdir -p "$2"; ${testStep} ;;
esac`);
  tool('xcrun', `case "$*" in
  "simctl list"*) echo '${runtimes}' ;;
  "simctl create"*) touch '${devices}/SIM'; echo SIM ;;
  "simctl delete SIM") rm '${devices}/SIM' ;;
  *recordVideo*) printf 'a full resolution recording' > "\${@: -1}"; trap 'exit 0' INT; while :; do sleep 0.05; done ;;
  "xcresulttool"*) mkdir -p "\${@: -1}"; touch "\${@: -1}/shot.png" ;;
esac`);
  const child = spawn(process.execPath, [
    '--import', "data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})",
    'scripts/ios-evidence-local.mjs', '--preset', 'custom', '--baseline', sha, '--source', sha, '--only-testing', 'X/Y', '--video', 'run.mp4', ...flags,
  ], { cwd: repo, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => {
      output += chunk;
      if (signal && output.includes('before: testing')) {
        child.kill(signal);
        signal = undefined;
      }
    });
  }
  const code = await new Promise(resolve => child.on('close', resolve));
  const evidence = path.join(repo, '.shots/ios-evidence/custom');
  return {
    code,
    output,
    has: file => fs.existsSync(path.join(evidence, file)),
    read: file => fs.readFileSync(path.join(evidence, file), 'utf8'),
    simulators: fs.readdirSync(devices),
    worktrees: git('worktree', 'list').split('\n').length - 1,
  };
}

const posix = { skip: process.platform === 'win32' && 'the stand-in tools are shell scripts' };

test('a passing run leaves only the screenshots and a compressed recording', posix, async t => {
  const run = await runScript(t, 'exit 0');
  assert.equal(run.code, 0, run.output);
  for (const revision of ['before', 'after']) {
    assert.ok(run.has(`${revision}/shots/shot.png`));
    assert.equal(run.read(`${revision}/run.mp4`), 'small');
    assert.ok(!run.has(`${revision}/evidence.xcresult`));
  }
  assert.deepEqual([run.simulators, run.worktrees], [[], 0]);
});

test('a failing run keeps its result bundle for diagnosis', posix, async t => {
  const run = await runScript(t, 'exit 65');
  assert.equal(run.code, 1, run.output);
  assert.ok(run.has('before/evidence.xcresult'));
  assert.deepEqual([run.simulators, run.worktrees], [[], 0]);
});

test('--keep leaves the source and result bundle but not the build', posix, async t => {
  const run = await runScript(t, 'exit 0', { flags: ['--keep', '--only', 'after'] });
  assert.equal(run.code, 0, run.output);
  assert.ok(run.has('after-src/apps/ios/App.swift'));
  assert.ok(run.has('after/evidence.xcresult'));
  assert.ok(!run.has('after-src/apps/ios/DerivedData'));
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`${signal} deletes the simulator and worktree and skips the other revision`, posix, async t => {
    const run = await runScript(t, 'exec sleep 30', { signal });
    assert.equal(run.code, code, run.output);
    assert.deepEqual([run.simulators, run.worktrees], [[], 0]);
    assert.doesNotMatch(run.output, /after:/);
  });
}
