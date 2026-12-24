import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SUITE_SHARDS, batchState, reportBatch, validateShard } from './ios-suite-shards.mjs';

const workflow = readFileSync(new URL('../.github/workflows/ios-native.yml', import.meta.url), 'utf8');
const suiteJob = workflow.split('  protocol-and-build:\n')[1].split('  report-batch:\n')[0];
const reportJob = workflow.split('  report-batch:\n')[1];
const shardBody = name => {
  const match = suiteJob.match(new RegExp(`^          if \\[ "\\$SHARD" = ${name} \\]; then\\n([\\s\\S]*?)^          fi$`, 'm'));
  assert.ok(match, `Missing guarded ${name} suite`);
  return match[1];
};
// Literal selectors only: the HEAVY and EVIDENCE loops' `.../$c` are checked on their own below.
const selectors = body => body.match(/-(?:only|skip)-testing:[\w/]+(?![\w/$])/g) ?? [];
const live = 'NekkoNativeUITests/LiveRelayTests';
// The pre-shard workflow's exact selection. Keep the fixture suite open-ended:
// listing today's fixture classes would silently omit the next added suite.
const warmUp = '-only-testing:NekkoNativeUITests/NotificationWarmUpTests';
const originalSelectors = [
  `-skip-testing:${live}`,
  // The pairing leg's notification warm-up before its journeys (#3696).
  warmUp,
  ...['testPairStreamAndApproveFromThePhone', 'testSendWithTheRelayDownAndSeeItDelivered',
    'testQueueForkAutomationsAndUsageFromThePhone', 'testSimpleAndExpertModes',
    'testPlanSheetBehindTheComposer',
    'testChatsOnTheComputerAndOnThisIPhoneInOneList', 'testPairFromADeepLink'].map(name => `-only-testing:${live}/${name}`),
];

const heavy = suiteJob.match(/^          HEAVY=\(([^)]+)\)$/m)[1].split(' ');
// The evidence classes are found by name in the sources: run the workflow's own two lines to list them.
const evidenceLines = suiteJob.match(/^          (?:HEAVY|EVIDENCE)=\(.*\)$/gm).join('\n');
const evidence = spawnSync('bash', ['-c', `set -euo pipefail\n${evidenceLines}\nprintf '%s\\n' "\${EVIDENCE[@]}"`],
  { cwd: fileURLToPath(new URL('../apps/ios', import.meta.url)), encoding: 'utf8' }).stdout.trim().split('\n');
const fixtureRun = suiteJob.match(/^          if \[\[ "\$SHARD" = fixtures\* \]\]; then\n([\s\S]*?)^          fi$/m)[1];

test('shard selector union equals the original selection without duplicates or stray invocations', () => {
  const assigned = SUITE_SHARDS.flatMap(name => selectors(shardBody(name)));
  assert.deepEqual(assigned, originalSelectors);
  assert.deepEqual(selectors(suiteJob), assigned, 'No selector may run outside a shard guard');
  assert.equal(new Set(assigned).size, assigned.length);
  assert.deepEqual(selectors(shardBody('pairing')), [warmUp, originalSelectors[2]]);
  assert.deepEqual(selectors(shardBody('journeys')), originalSelectors.slice(3));
});

test('the three fixture legs split every non-live suite between them, and future suites need no CI edit', () => {
  const fixtureLeg = shardBody('fixtures');
  const heavyLeg = shardBody('fixtures-heavy');
  const evidenceLeg = shardBody('fixtures-evidence');
  assert.deepEqual(selectors(fixtureLeg), [`-skip-testing:${live}`]);
  assert.match(fixtureLeg, /for c in "\$\{HEAVY\[@\]\}" "\$\{EVIDENCE\[@\]\}"; do SELECT\+=\("-skip-testing:NekkoNativeUITests\/\$c"\); done/);
  assert.match(heavyLeg, /SELECT=\(\)\n\s+for c in "\$\{HEAVY\[@\]\}"; do SELECT\+=\("-only-testing:NekkoNativeUITests\/\$c"\); done/);
  assert.match(evidenceLeg, /SELECT=\(\)\n\s+for c in "\$\{EVIDENCE\[@\]\}"; do SELECT\+=\("-only-testing:NekkoNativeUITests\/\$c"\); done/);
  const listed = [...heavy, ...evidence];
  assert.ok(heavy.length > 0 && evidence.length > 0 && new Set(listed).size === listed.length, 'no class in two legs');
  // A renamed or deleted class would silently drop from its leg: each must still exist.
  for (const name of listed) {
    assert.match(readFileSync(new URL(`../apps/ios/UITests/${name}.swift`, import.meta.url), 'utf8'), new RegExp(`class ${name}\\b`));
  }
  const named = readdirSync(new URL('../apps/ios/UITests', import.meta.url))
    .map(f => f.match(/^(\w+Evidence(?:UI)?Tests)\.swift$/)?.[1]).filter(name => name && !heavy.includes(name)).sort();
  assert.deepEqual([...evidence].sort(), named, 'every evidence suite outside HEAVY, and nothing else');
  // XCTest's target/class prefix semantics: each non-live test runs in exactly one leg, with no CI edit for new suites.
  const inside = (names, test) => names.some(c => test.startsWith(`NekkoNativeUITests/${c}/`));
  const legs = test => [!test.startsWith(`${live}/`) && !inside(listed, test), inside(heavy, test), inside(evidence, test)];
  for (const name of ['NekkoNativeTests/NewUnitTests/testFuture', 'NekkoNativeUITests/NewFixtureTests/testFuture', 'FutureTestTarget/FutureSuite/testFuture']) {
    assert.deepEqual(legs(name), [true, false, false], name);
  }
  for (const name of heavy) assert.deepEqual(legs(`NekkoNativeUITests/${name}/testAnything`), [false, true, false], name);
  for (const name of evidence) assert.deepEqual(legs(`NekkoNativeUITests/${name}/testAnything`), [false, false, true], name);
  assert.deepEqual(legs(`${live}/testFutureLiveJourney`), [false, false, false]);
  assert.match(fixtureRun, /test-without-building "\$\{SELECT\[@\]\}"/);
  const fixture = fixtureRun;
  assert.match(fixture, /TEST_RUNNER_NEKKO_UI_THEMES="\$THEMES"/);
  assert.match(fixture, /-retry-tests-on-failure -test-iterations 2 \|\| failed=1/);
  assert.match(fixture, /-parallel-testing-worker-count "\$WORKERS"/);
  assert.match(fixture, /\[ "\$WORKERS" -gt 4 \] && WORKERS=4/);
});

test('pairing retains every scoped theme and both fresh-stack attempts; other journeys remain serial', () => {
  const pairing = shardBody('pairing');
  assert.match(pairing, /for THEME in \$THEMES; do/);
  assert.match(pairing, /for try in 1 2; do/);
  assert.match(pairing, /TEST_RUNNER_NEKKO_ITEST_THEME="\$THEME"/);
  assert.match(pairing, /journey=1; continue/);
  assert.match(pairing, /failed=\$\(\(failed \| journey\)\)/);
  assert.equal((pairing.match(/itest-stack\.sh/g) ?? []).length, 1);
  assert.equal((shardBody('journeys').match(/itest-stack\.sh/g) ?? []).length, 6);
  assert.doesNotMatch(shardBody('journeys'), /&\s*$/m, 'Live stacks must not run in parallel');
  assert.match(shardBody('journeys'), /appearance light/);
  assert.match(suiteJob, /exit \$failed/);
  assert.match(suiteJob, /stack_logs\(\).*tail -n 120/);
});

test('unknown shard and command inputs are refused, never treated as an empty successful shard', () => {
  for (const shard of SUITE_SHARDS) assert.equal(validateShard(shard), shard);
  for (const shard of ['', 'all', 'fixture', 'Fixtures', undefined, null]) assert.throws(() => validateShard(shard), /Unknown/);
  const script = fileURLToPath(new URL('./ios-suite-shards.mjs', import.meta.url));
  for (const args of [['shard', 'all'], ['shard'], ['shard', 'fixtures', 'extra'], ['unknown']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(result.stdout, '');
  }
  assert.equal(spawnSync(process.execPath, [script, 'shard', 'fixtures']).status, 0);
});

const batch = JSON.stringify([{ number: 2035, sha: 'a'.repeat(40) }, { number: 2036, sha: 'b'.repeat(40) }]);
const inputs = { batch, repository: 'owner/repo', sha: 'c'.repeat(40), url: 'https://example.test/run/1' };
const states = calls => calls.filter(args => args.includes('POST')).map(args => args.find(arg => arg.startsWith('state=')));

test('aggregate report is fail-closed for failure, cancellation, skipped, missing and unknown results', () => {
  for (const [result, expected] of [
    ['success', 'success'], ['failure', 'failure'], ['cancelled', 'error'], ['skipped', 'failure'],
    ['pending', 'failure'], ['in_progress', 'failure'], ['timed_out', 'failure'], ['neutral', 'failure'],
    ['', 'failure'], [undefined, 'failure'], [null, 'failure'], [{ fixtures: 'success' }, 'failure'],
  ]) {
    const calls = [];
    const outcome = reportBatch({ ...inputs, result }, args => { calls.push(args); return inputs.sha; });
    assert.equal(batchState(result), expected);
    assert.deepEqual(outcome, { state: expected, reported: 2, superseded: false });
    assert.deepEqual(states(calls), [`state=${expected}`, `state=${expected}`]);
    for (const args of calls.filter(args => args.includes('POST'))) {
      assert.ok(args.includes('context=Native iOS (batch)'));
      assert.ok(args.includes(`target_url=${inputs.url}`));
      assert.ok(args.some(arg => arg.endsWith('on the batch #2035, #2036')));
    }
  }
});

test('a superseded cancelled batch leaves newer statuses alone; API failures never become success', () => {
  const calls = [];
  assert.deepEqual(reportBatch({ ...inputs, result: 'cancelled' }, args => { calls.push(args); return 'd'.repeat(40); }),
    { state: 'error', reported: 0, superseded: true });
  assert.deepEqual(calls, [['api', 'repos/owner/repo/git/ref/heads/ci/ios-batch', '--jq', '.object.sha']]);
  for (const result of ['success', 'failure', 'cancelled']) {
    assert.throws(() => reportBatch({ ...inputs, result }, () => { throw new Error('API unavailable'); }), /API unavailable/);
  }
});

test('an old failing re-run never overwrites a newer success, but still posts elsewhere', () => {
  const calls = [];
  const request = args => {
    calls.push(args);
    if (args[1].includes('git/ref')) return 'd'.repeat(40);
    if (args[1].includes(`commits/${'a'.repeat(40)}/statuses`)) return 'success https://example.test/run/2';
    return 'null null';
  };
  assert.deepEqual(reportBatch({ ...inputs, result: 'failure' }, request), { state: 'failure', reported: 1, superseded: false });
  const posts = calls.filter(args => args.includes('POST'));
  assert.equal(posts.length, 1);
  assert.ok(posts[0][3].includes('b'.repeat(40)));
  // Only a newer success is protected, and never from the same run's own url.
  const own = args => args[1].includes('git/ref') ? 'd'.repeat(40) : `success ${inputs.url}`;
  assert.equal(reportBatch({ ...inputs, result: 'failure' }, own).reported, 2);
  const old = args => args[1].includes('git/ref') ? 'd'.repeat(40) : 'failure https://example.test/run/2';
  assert.equal(reportBatch({ ...inputs, result: 'failure' }, old).reported, 2);
  const all = args => args[1].includes('git/ref') ? 'd'.repeat(40) : 'success https://example.test/run/2';
  assert.deepEqual(reportBatch({ ...inputs, result: 'failure' }, all), { state: 'failure', reported: 0, superseded: true });
});

test('the current batch still posts red even over an earlier success', () => {
  const calls = [];
  const request = args => { calls.push(args); return args[1].includes('git/ref') ? inputs.sha : 'success https://example.test/run/0'; };
  assert.deepEqual(reportBatch({ ...inputs, result: 'failure' }, request), { state: 'failure', reported: 2, superseded: false });
  assert.deepEqual(states(calls), ['state=failure', 'state=failure']);
});

test('invalid batch input is rejected in full before any status write', () => {
  const uncalled = () => assert.fail('No requests for invalid input');
  for (const value of ['', 'not JSON', '{}', '[]', '[null]', JSON.stringify([{ number: 0, sha: 'a'.repeat(40) }]),
    JSON.stringify([{ number: 1, sha: 'a'.repeat(40) }, { number: 2, sha: 'bad' }])]) {
    assert.throws(() => reportBatch({ ...inputs, batch: value, result: 'success' }, uncalled));
  }
});

test('workflow requires the complete non-fail-fast matrix before the sole batch reporter', () => {
  const matrix = suiteJob.match(/shard: \[([^\]]+)\]/)[1].split(', ');
  assert.deepEqual(matrix, SUITE_SHARDS);
  assert.match(suiteJob, /fail-fast: false/);
  assert.doesNotMatch(suiteJob, /continue-on-error:|exclude:|include:/);
  assert.match(suiteJob, /timeout-minutes: 85/);
  assert.match(suiteJob, /SHARD: \$\{\{ matrix.shard \}\}/);
  assert.match(suiteJob, /run: node scripts\/ios-suite-shards.mjs shard "\$SHARD"/);
  assert.ok(suiteJob.indexOf('Validate suite shard') < suiteJob.indexOf('Protocol and app-state tests'));
  assert.match(suiteJob, /needs: pick/);
  assert.match(suiteJob, /!cancelled\(\)/, 'A skipped picker must not skip the matrix');
  assert.match(reportJob, /needs: protocol-and-build/);
  assert.match(reportJob, /if: always\(\) && inputs.batch/);
  assert.match(reportJob, /RESULT: \$\{\{ needs.protocol-and-build.result \}\}/);
  assert.doesNotMatch(reportJob, /job.status|continue-on-error:/);
  assert.doesNotMatch(suiteJob, /ios-suite-shards.mjs report|statuses\/|Report the batch/);
  assert.equal((workflow.match(/run: node scripts\/ios-suite-shards.mjs report/g) ?? []).length, 1);
});

test('theme scope, audits, screenshot export and distinct per-shard artifacts remain wired', () => {
  assert.match(suiteJob, /github.event_name == 'schedule'.*workflow_dispatch.*!inputs.batch.*ci:theme/);
  assert.match(suiteJob, /git diff HEAD\^1 HEAD -- apps\/ios \| node scripts\/ios-theme-scope.mjs/);
  for (const audit of ['run: swift test', 'node scripts/vendor-mermaid.mjs --check', 'cargo build -p nekkod --locked',
    'run: apps/ios/scripts/itest.sh', 'plutil -lint', 'build-for-testing', 'Verify bundle']) {
    assert.ok(suiteJob.includes(audit), audit);
  }
  assert.match(suiteJob, /Export screenshots from the test results\n        if: always\(\)/);
  assert.match(suiteJob, /xcresulttool export attachments/);
  assert.match(suiteJob, /uses: actions\/upload-artifact@v7\n        if: always\(\)/);
  assert.match(suiteJob, /name: native-ios-evidence-\$\{\{ matrix.shard \}\}/);
  assert.match(suiteJob, /apps\/ios\/evidence\/shots\/\*\*/);
  assert.match(suiteJob, /trap 'xcrun simctl shutdown.*simctl delete.*kill/);
});

test('every quarantined UI test exists and names the issue that tracks it (#3094)', () => {
  const read = path => readFileSync(new URL(`../apps/ios/UITests/${path}`, import.meta.url), 'utf8');
  const lines = read('quarantine.txt').split('\n').filter(l => l.trim() && !l.trim().startsWith('#'));
  assert.ok(lines.length > 0);
  for (const line of lines) {
    const [entry, issue] = line.trim().split(/\s+/);
    assert.match(issue ?? '', /^#\d+$/, `${entry} names its issue`);
    const [cls, method] = entry.split('/');
    assert.match(read(`${cls}.swift`), new RegExp(`func ${method}\\(`), `${entry} is a real test`);
  }
});
