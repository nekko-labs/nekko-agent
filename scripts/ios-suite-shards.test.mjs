import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURE_LEGS, FULL_SHARDS, MUST_PASS, PR_SHARDS, SUITE_SHARDS, IOS_PATHS, batchState, dueOnMain, failedTests, fixtureSelectors, reportBatch, reportNightly, validateShard } from './ios-suite-shards.mjs';

const workflow = readFileSync(new URL('../.github/workflows/ios-native.yml', import.meta.url), 'utf8');
const suiteJob = workflow.split('  protocol-and-build:\n')[1].split('  report-batch:\n')[0];
const reportJob = workflow.split('  report-batch:\n')[1];
const shardBody = name => {
  const match = suiteJob.match(new RegExp(`^          if \\[ "\\$SHARD" = ${name} \\]; then\\n([\\s\\S]*?)^          fi$`, 'm'));
  assert.ok(match, `Missing guarded ${name} suite`);
  return match[1];
};
// Literal selectors only: the fixture legs' come from the script, checked on their own below.
const selectors = body => body.match(/-(?:only|skip)-testing:[\w/]+(?![\w/$])/g) ?? [];
const live = 'NekkoNativeUITests/LiveRelayTests';
// The live legs' exact selection.
const warmUp = '-only-testing:NekkoNativeUITests/NotificationWarmUpTests';
const originalSelectors = [
  // The pairing leg's notification warm-up before its journeys (#3696).
  warmUp,
  ...['testPairStreamAndApproveFromThePhone', 'testSendWithTheRelayDownAndSeeItDelivered',
    'testQueueForkAutomationsAndUsageFromThePhone', 'testSimpleAndExpertModes',
    'testPlanSheetBehindTheComposer',
    'testChatsOnTheComputerAndOnThisIPhoneInOneList', 'testPairFromADeepLink'].map(name => `-only-testing:${live}/${name}`),
];

const fixtureRun = suiteJob.match(/^          if \[\[ "\$SHARD" = fixtures\* \|\| "\$SHARD" = must-pass \]\]; then\n            # The first-run([\s\S]*?)^          fi$/m)[1];

test('live selectors equal the original selection without duplicates or stray invocations', () => {
  const assigned = ['pairing', 'journeys'].flatMap(name => selectors(shardBody(name)));
  assert.deepEqual(assigned, originalSelectors);
  assert.deepEqual(selectors(suiteJob), assigned, 'No selector may run outside a shard guard');
  assert.equal(new Set(assigned).size, assigned.length);
  assert.deepEqual(selectors(shardBody('pairing')), originalSelectors.slice(0, 2));
  assert.deepEqual(selectors(shardBody('journeys')), originalSelectors.slice(2));
});

test('every UI test class runs in exactly one fixture leg, and future suites land in fixtures', () => {
  const legs = ['fixtures', ...Object.keys(FIXTURE_LEGS)];
  // xcodebuild's target/class prefix semantics.
  const runsIn = name => legs.filter(leg => {
    const chosen = fixtureSelectors(leg);
    const named = kind => chosen.some(s => s.startsWith(kind) && `${name}/`.startsWith(`${s.slice(kind.length)}/`));
    return !named('-skip-testing:') && (chosen.every(s => s.startsWith('-skip')) || named('-only-testing:'));
  });
  const dir = new URL('../apps/ios/UITests/', import.meta.url);
  const classes = readdirSync(dir).filter(f => f.endsWith('.swift'))
    .flatMap(f => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/class (\w+)\s*:\s*XCTestCase/g)].map(m => m[1]));
  assert.ok(classes.length > 70, 'the scan finds the UI test classes');
  for (const name of classes) assert.equal(runsIn(`NekkoNativeUITests/${name}`).length, name === 'LiveRelayTests' ? 0 : 1, name);
  // A renamed or deleted class would silently drop out of its leg.
  for (const name of Object.values(FIXTURE_LEGS).flat()) assert.ok(classes.includes(name), `${name} still exists`);
  for (const name of ['NekkoNativeTests/NewUnitTests', 'NekkoNativeUITests/NewFixtureTests', 'FutureTestTarget/FutureSuite']) {
    assert.deepEqual(runsIn(name), ['fixtures'], name);
  }
  assert.throws(() => fixtureSelectors('pairing'));
});

test('full fixtures skip exactly the named capture methods without changing sibling routing', () => {
  const captureOnly = [
    'AccountMenuEvidenceUITests/testSignedOutMenuEvidence',
    'ArtifactCardsEvidenceTests/testArtifactReplyEvidence',
    'ChatStartEvidenceTests/testTheNewestTextRestsPastTheMiddle',
    'ComposerChipEvidenceTests/testChipEvidence',
    'ComposerModeLineEvidenceTests/testModeLineEvidence',
    'DuskTokensEvidenceTests/testDarkChatStatusEvidence',
    'GlowAndEffortEvidenceTests/testGlowBesideTheBox',
    'GlowAndEffortEvidenceTests/testTheGlowMoves',
    'IconThemeEvidenceTests/testStatusGlyphsEvidence',
    'IconThemeEvidenceTests/testTintAndRowIconsEvidence',
    'PlanLineEvidenceTests/testPlanFoldedOpenedAndWithTheKeyboard',
    'TranscriptPolishEvidenceTests/testSuggestedFollowUpAcceptance',
    'UsageEvidenceUITests/testMonthlyLimit100Evidence',
    'UsageEvidenceUITests/testMonthlyLimit80Evidence',
    'UsageEvidenceUITests/testPopulatedUsageEvidence',
    'VoiceMicEvidenceTests/testVoiceMicEvidence',
  ];
  const legs = Object.entries(FIXTURE_LEGS);
  const skipMethod = /^-skip-testing:NekkoNativeUITests\/(\w+\/test\w+)$/;
  const skipped = new Set();
  for (const leg of ['fixtures', ...Object.keys(FIXTURE_LEGS)]) {
    const chosen = fixtureSelectors(leg);
    const original = leg === 'fixtures'
      ? [`-skip-testing:${live}`, ...Object.values(FIXTURE_LEGS).flat().map(name => `-skip-testing:NekkoNativeUITests/${name}`)]
      : FIXTURE_LEGS[leg].map(name => `-only-testing:NekkoNativeUITests/${name}`);
    // Except for these method skips, both the target and class selectors must stay intact.
    assert.deepEqual(chosen.filter(selector => !skipMethod.test(selector)), original, leg);
    for (const selector of chosen) {
      const name = selector.match(skipMethod)?.[1];
      if (!name) continue;
      assert.ok(!skipped.has(name), `Duplicate capture-only exclusion: ${name}`);
      assert.ok(!Object.hasOwn(MUST_PASS, name), `${name} is also must-pass`);
      const [suite, method] = name.split('/');
      const swift = readFileSync(new URL(`../apps/ios/UITests/${suite}.swift`, import.meta.url), 'utf8');
      assert.match(swift, new RegExp(`^ +func ${method}\\(`, 'm'), `${name} still exists`);
      const owner = legs.find(([, suites]) => suites.includes(suite))?.[0] ?? 'fixtures';
      assert.equal(leg, owner, name);
      skipped.add(name);
    }
  }
  assert.deepEqual([...skipped].sort(), captureOnly);
});

test('the fixture legs run what the script selects, serially or on clones, with one retry', () => {
  assert.match(suiteJob, /SELECTORS=\$\(node \.\.\/\.\.\/scripts\/ios-suite-shards\.mjs select "\$SHARD"\)\n\s+read -r -a SELECT <<<"\$SELECTORS"/);
  assert.match(fixtureRun, /test-without-building "\$\{SELECT\[@\]\}"/);
  assert.match(fixtureRun, /TEST_RUNNER_NEKKO_UI_THEMES="\$THEMES"/);
  assert.match(fixtureRun, /-retry-tests-on-failure -test-iterations 2 \|\| failed=1/);
  assert.match(fixtureRun, /-parallel-testing-worker-count "\$WORKERS"/);
  assert.match(fixtureRun, /\[ "\$WORKERS" -gt 4 \] && WORKERS=4/);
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

test('the unit and relay tests run once, and only the live legs build a computer to talk to', () => {
  const step = text => suiteJob.split(/^      - /m).find(s => s.includes(text));
  // Once in each suite: `must-pass` on a PR and `journeys` at night; `pairing` is in both.
  assert.match(step('run: swift test'), /if: contains\(fromJSON\('\["must-pass","journeys"\]'\), matrix\.shard\)\n/);
  assert.match(step('run: apps/ios/scripts/itest.sh'), /if: matrix\.shard == 'pairing'\n/);
  for (const text of ['npm run build:core', 'rust-toolchain@', 'rust-cache@', 'cargo build -p nekkod']) {
    assert.match(step(text), /if: contains\(fromJSON\('\["pairing","journeys"\]'\), matrix\.shard\)\n/, text);
  }
  assert.doesNotMatch(fixtureRun, /itest-stack|NEKKO_ITEST/, 'a fixture leg has no stack to start');
});

test('the must-pass tests exist, are never quarantined, stay small and also run at night', () => {
  const dir = new URL('../apps/ios/UITests/', import.meta.url);
  const source = readdirSync(dir).filter(f => f.endsWith('.swift')).map(f => readFileSync(new URL(f, dir), 'utf8'));
  const quarantine = readFileSync(new URL('quarantine.txt', dir), 'utf8');
  for (const name of Object.keys(MUST_PASS)) {
    const [suite, method] = name.split('/');
    // A renamed test would silently select nothing.
    const file = source.find(s => new RegExp(`class ${suite}\\s*:\\s*XCTestCase`).test(s));
    assert.ok(file?.includes(`func ${method}(`), name);
    assert.ok(!quarantine.includes(name), `${name} is quarantined`);
  }
  const minutes = Object.values(MUST_PASS).reduce((a, b) => a + b, 0) / 60;
  assert.ok(minutes < 12, `${minutes.toFixed(1)} minutes of screen tests: a PR waits for these, so keep them under 12`);
  assert.deepEqual(fixtureSelectors('must-pass'), ['-only-testing:NekkoNativeTests',
    ...Object.keys(MUST_PASS).map(name => `-only-testing:NekkoNativeUITests/${name}`)]);
});

test('a red nightly names the failing tests in one issue, and a green one says nothing', () => {
  const line = (name, verdict) => `2026-12-24T10:00:00Z Test Case '-[NekkoNativeUITests.${name}]' ${verdict} (3.1 seconds).\n`;
  const log = line('ATests testOne', 'failed') + line('ATests testOne', 'passed') + line('BTests testTwo', 'failed') + line('BTests testTwo', 'failed') + line('CTests testThree', 'passed');
  assert.deepEqual(failedTests(log), ['BTests/testTwo'], 'a pass on the retry is not a failure');
  const run = { result: 'failure', repository: 'owner/repo', sha: 'c'.repeat(40), url: 'https://example.test/run/1', runId: '1' };
  const night = (open, logs) => {
    const calls = [];
    const outcome = reportNightly(run, args => {
      calls.push(args);
      const path = args.at(-1);
      if (path.includes('/runs/1/jobs')) return JSON.stringify({ jobs: [
        { id: 7, name: 'protocol-and-build (fixtures)', conclusion: 'failure' }, { id: 8, name: 'protocol-and-build (pairing)', conclusion: 'success' }, { id: 9, name: 'pick', conclusion: 'skipped' }] });
      if (path.endsWith('/jobs/7/logs')) return logs(args);
      return args[1] === 'list' ? open : '';
    });
    return { outcome, writes: calls.filter(a => ['create', 'comment'].includes(a[1])), body: calls.at(-1).at(-1) };
  };
  const first = night('', () => log);
  assert.deepEqual(first.writes.map(a => a.slice(0, 2).join(' ')), ['label create', 'issue create']);
  assert.match(first.body, /\*\*fixtures\*\* \(failure\): `BTests\/testTwo`/);
  assert.doesNotMatch(first.body, /pairing\*\*/);
  const second = night('42', args => { if (args.includes('--allow-escape-sequences')) throw new Error('unknown flag'); return log; });
  assert.deepEqual(second.writes.map(a => a.slice(0, 3).join(' ')), ['issue comment 42']);
  assert.match(second.body, /BTests\/testTwo/, 'an older gh still reads the log');
  assert.match(night('42', () => '').body, /its log could not be read/);
  assert.deepEqual(reportNightly({ ...run, result: 'success' }, () => assert.fail('No requests for a green night')), { reported: false });
  const job = workflow.split('  report-nightly:\n')[1];
  assert.match(job, /github.event_name == 'schedule' && !contains\(fromJSON\('\["success","skipped"\]'\), needs.protocol-and-build.result\)/);
  assert.match(job, /issues: write/);
});

test('a daytime run on main tests only what landed since the last scheduled run', () => {
  const run = { repository: 'owner/repo', sha: 'c'.repeat(40) };
  const leg = (name, tests) => ({ name: `protocol-and-build (${name})`, steps: [{ name: 'Simulator tests and live screenshots (light)', conclusion: tests }] });
  const jobs = {
    1: [leg('must-pass', 'skipped'), leg('pairing', 'success')],
    2: [leg('must-pass', 'failure'), leg('pairing', 'success')],
    3: [leg('fixtures', 'cancelled'), leg('pairing', 'success')],
  };
  const scheduled = [{ id: 0, conclusion: 'cancelled', head_sha: 'stopped' }, { id: 1, conclusion: 'failure', head_sha: 'broke-in-setup' },
    { id: 2, conclusion: 'failure', head_sha: 'base' }, { id: 3, conclusion: 'failure', head_sha: 'last-night' }];
  const due = (files, over = {}, runs = scheduled) => dueOnMain({ ...run, ...over }, args => {
    if (args[1].includes('/runs?')) return JSON.stringify({ workflow_runs: runs });
    const [, id] = args[1].match(/runs\/(\d+)\/jobs/) ?? [];
    if (id) return JSON.stringify({ jobs: jobs[id] });
    assert.equal(args[1], `repos/owner/repo/compare/base...${run.sha}`);
    return JSON.stringify({ files: files.map(filename => ({ filename })) });
  });
  assert.deepEqual(due(['docs/a.md', 'apps/android/b.kt']), { skip: true, base: 'base' });
  assert.equal(due(['docs/a.md', 'apps/ios/App/B.swift']).skip, false);
  assert.equal(due(Array.from({ length: 300 }, (_, i) => `docs/${i}.md`)).skip, false, 'a cut-off list cannot prove nothing changed');
  assert.deepEqual(due([], { nightly: true }), { skip: false, base: 'last-night' });
  assert.equal(due([], { attempt: 2 }).skip, false, 'a re-run is tested, not skipped green');
  assert.match(workflow, /== '37 18 \* \* \*' && 'nightly' \|\| github.event_name == 'schedule' && 'main'/);
  assert.equal(due([], {}, []).skip, false);
  // The same paths as the pull_request trigger, and the nightly run is known by its exact cron line.
  const paths = [...workflow.split('  schedule:\n')[0].matchAll(/^ {6}- '(.+)'$/gm)].map(([, p]) => p.replace(/\*\*$/, ''));
  assert.deepEqual(paths, IOS_PATHS);
  const crons = [...workflow.matchAll(/- cron: '(.+)'/g)].map(([, c]) => c);
  for (const [, used] of workflow.matchAll(/github\.event\.schedule == '(.+?)'/g)) assert.equal(used, crons[0]);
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
  const [, when, full, pr] = suiteJob.match(/shard: \$\{\{ fromJSON\(\((.+)\) && '(\[.+?\])' \|\| '(\[.+?\])'\) \}\}/);
  // Everything at night and on a branch dispatch; a PR, a batch and a daytime run on main run the must-pass suite.
  assert.equal(when, "github.event.schedule == '37 18 * * *' || (github.event_name == 'workflow_dispatch' && !inputs.batch && inputs.suite != 'must-pass')");
  assert.deepEqual(JSON.parse(full), FULL_SHARDS);
  assert.deepEqual(JSON.parse(pr), PR_SHARDS);
  assert.match(suiteJob, /fail-fast: false/);
  assert.doesNotMatch(suiteJob, /continue-on-error:|exclude:|include:/);
  assert.match(suiteJob, /timeout-minutes: 85/);
  assert.match(suiteJob, /SHARD: \$\{\{ matrix.shard \}\}/);
  assert.match(suiteJob, /run: node scripts\/ios-suite-shards.mjs shard "\$SHARD"/);
  assert.ok(suiteJob.indexOf('Validate suite shard') < suiteJob.indexOf('Protocol and app-state tests'));
  assert.match(suiteJob, /needs: \[pick, due\]/);
  assert.match(suiteJob, /!cancelled\(\)/, 'A skipped picker must not skip the matrix');
  assert.match(reportJob, /needs: protocol-and-build/);
  assert.match(reportJob, /if: always\(\) && inputs.batch/);
  assert.match(reportJob, /RESULT: \$\{\{ needs.protocol-and-build.result \}\}/);
  assert.doesNotMatch(reportJob, /job.status|continue-on-error:/);
  assert.doesNotMatch(suiteJob, /ios-suite-shards.mjs report|statuses\/|Report the batch/);
  assert.equal((workflow.match(/run: node scripts\/ios-suite-shards.mjs report/g) ?? []).length, 1);
});

test('theme scope, audits, screenshot export and distinct per-shard artifacts remain wired', () => {
  assert.match(suiteJob, /FORCE: .*github.event_name == 'schedule'.*workflow_dispatch.*!inputs.batch.*ci:theme/);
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
