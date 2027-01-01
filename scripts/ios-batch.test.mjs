import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATCH_CONTEXT, batchCandidates, batchDecision, batchMessage, batchPassed, changesWorkflow, iosVerdict, largestCompatible, parseBatch, workflowHold } from './ios-batch.mjs';

const pr = (number, { labels = ['deploy:ios'], files = ['apps/ios/App/AppModel.swift'], ...rest } = {}) =>
  ({ number, headRefOid: String(number).padStart(40, 'a'), isDraft: false, isCrossRepository: false, baseRefName: 'main',
    labels: labels.map(name => ({ name })), files: files.map(path => ({ path })), ...rest });

test('a batch takes ready iOS PRs into main, oldest first, with or without deploy:ios', () => {
  const prs = [
    pr(1012), pr(980),
    pr(1001, { labels: [] }), // no deploy:ios: an iOS change still needs Native iOS (#3094)
    pr(1002, { labels: ['deploy:ios', 'hold'] }),
    pr(1008, { labels: ['hold'] }),
    pr(1003, { isDraft: true }),
    pr(1004, { isCrossRepository: true }), // a fork: no write token to report on
    pr(1005, { baseRefName: 'ci/ios-faster' }), // a stacked layer
    pr(1006, { files: ['docs/guide.md'] }), // nothing Native iOS tests
    pr(1007, { files: ['crates/nekkod/src/remote.rs'] }),
  ];
  assert.deepEqual(batchCandidates(prs).map(p => p.number), [980, 1001, 1007, 1012]);
});

test('a PR whose change onto main edits a workflow sits out of the batch (#2030)', () => {
  assert.equal(changesWorkflow(['apps/ios/App/AppModel.swift', '.github/workflows/native-mode-evidence.yml']), true);
  assert.equal(changesWorkflow(['.github/workflows/ios-native.yml']), true);
  assert.equal(changesWorkflow(['apps/ios/App/AppModel.swift', '.github/actions/setup/action.yml', 'docs/.github/workflows.md']), false);
  assert.equal(changesWorkflow([]), false);
});

test('a PR left out for a workflow gets one Native iOS run on its head, and says how to start one', () => {
  const held = pr(2480, { headRefName: 'feat/mode-evidence' });
  const runs = [{ headSha: 'b'.repeat(40), url: 'https://example/old' }];
  const fresh = workflowHold(held, runs);
  assert.equal(fresh.dispatch, true);
  assert.match(fresh.why, /^Changes a workflow, which the batch can't push: .*gh workflow run ios-native\.yml --ref feat\/mode-evidence/);
  assert.ok(fresh.why.length <= 140, 'fits a commit status description');
  // A run already there (a label run or an earlier dispatch, green, red or going): no second one.
  const again = workflowHold(held, [...runs, { headSha: held.headRefOid, url: 'https://example/this' }]);
  assert.equal(again.dispatch, false);
  assert.equal(again.run.url, 'https://example/this');
});

test('a head with a green batch sits out, whatever else is on it', () => {
  assert.equal(batchPassed([{ context: 'Vercel', state: 'failure' }, { context: BATCH_CONTEXT, state: 'success' }]), true);
  for (const state of ['pending', 'failure', 'error']) assert.equal(batchPassed([{ context: BATCH_CONTEXT, state }]), false);
  assert.equal(batchPassed([{ context: 'Vercel', state: 'success' }]), false);
  assert.equal(batchPassed([]), false);
});

test('the batch commit names its heads and reads back', () => {
  const included = [pr(980), pr(1012)];
  const message = batchMessage(included);
  assert.match(message, /^Native iOS batch: #980, #1012\n/);
  assert.deepEqual(parseBatch(message), included.map(({ number, headRefOid }) => ({ number, headRefOid })));
  assert.deepEqual(parseBatch('Some other commit'), []);
});

test('either a run on the PR or a batch status can pass it', () => {
  const run = (status, conclusion = null) => ({ status, conclusion });
  const status = state => ({ state });
  assert.equal(iosVerdict({ run: run('completed', 'failure'), status: status('success') }), 'passed');
  assert.equal(iosVerdict({ run: run('completed', 'success'), status: status('failure') }), 'passed');
  assert.equal(iosVerdict({ run: run('in_progress'), status: status('failure') }), 'pending');
  assert.equal(iosVerdict({ status: status('pending') }), 'pending');
  assert.equal(iosVerdict({ status: status('failure') }), 'failed');
  assert.equal(iosVerdict({ status: status('error') }), 'failed');
  // Nothing yet: wait only when the PR needs Native iOS.
  assert.equal(iosVerdict({ required: true }), 'pending');
  assert.equal(iosVerdict({ required: false }), 'none');
});

test('the batch is the largest set of PRs that merge with each other, oldest first on a tie', () => {
  // 0 clashes with everyone (the live case on 2026-10-24: #1011); 2 and 3 get along.
  const conflicts = new Set(['0,1', '0,2', '0,3', '1,2', '1,3']);
  assert.deepEqual(largestCompatible(4, conflicts), [2, 3]);
  assert.deepEqual(largestCompatible(3, new Set()), [0, 1, 2]);
  assert.deepEqual(largestCompatible(3, new Set(['0,1', '1,2', '0,2'])), [0]);
  assert.deepEqual(largestCompatible(0, new Set()), []);
});

test('main moving re-runs the same heads only when it touched what Native iOS tests', () => {
  const included = [pr(980), pr(1012)];
  const lastHeads = included.map(({ number, headRefOid }) => ({ number, headRefOid }));
  const files = list => () => list;
  const unasked = () => assert.fail('no diff needed');
  assert.equal(batchDecision({ lastHeads, lastBase: 'm1', main: 'm1', included, changed: unasked }), 'same');
  assert.equal(batchDecision({ lastHeads, lastBase: 'm1', main: 'm2', included,
    changed: files(['apps/desktop/src/App.tsx', 'docs/guide.md']) }), 'main-not-ios');
  assert.equal(batchDecision({ lastHeads, lastBase: 'm1', main: 'm2', included,
    changed: files(['apps/desktop/src/App.tsx', 'apps/relay-server/src/index.ts']) }), 'main-ios');
  // A new head, a PR more or fewer, or no last batch: run, whatever main did.
  for (const heads of [[lastHeads[0], { ...lastHeads[1], headRefOid: 'b'.repeat(40) }], lastHeads.slice(1), []]) {
    assert.equal(batchDecision({ lastHeads: heads, lastBase: 'm1', main: 'm1', included, changed: unasked }), 'run');
  }
});

test('a head with a batch verdict keeps out of later batches; a conflict with main does not count (#4673)', async () => {
  const { batchSettled } = await import('./ios-batch.mjs');
  assert.equal(batchSettled([{ context: BATCH_CONTEXT, state: 'success' }]), true);
  assert.equal(batchSettled([{ context: BATCH_CONTEXT, state: 'failure', description: 'Native iOS failed in this batch.' }]), true);
  assert.equal(batchSettled([{ context: BATCH_CONTEXT, state: 'failure', description: 'Conflicts with main: merge main to join a batch.' }]), false);
  assert.equal(batchSettled([{ context: BATCH_CONTEXT, state: 'error', description: 'Native iOS cancelled or timed out on the batch #1' }]), false);
  assert.equal(batchSettled([{ context: BATCH_CONTEXT, state: 'pending', description: 'Queued in a batch.' }]), false);
  assert.equal(batchSettled([{ context: 'Vercel', state: 'failure' }]), false);
});

test('the same heads run again when the last batch never reported on them (#4673)', async () => {
  const { batchReported } = await import('./ios-batch.mjs');
  const heads = [{ number: 1, headRefOid: 'a'.repeat(40) }];
  const same = { lastHeads: heads, lastBase: 'b', main: 'c', included: heads, changed: () => ['README.md'] };
  assert.equal(batchDecision(same), 'main-not-ios');
  assert.equal(batchDecision({ ...same, reported: false }), 'main-ios');
  assert.equal(batchDecision({ ...same, lastBase: 'c', reported: false }), 'main-ios');
  assert.equal(batchReported([[{ context: BATCH_CONTEXT, state: 'failure' }], [{ context: BATCH_CONTEXT, state: 'success' }]]), true);
  assert.equal(batchReported([[{ context: BATCH_CONTEXT, state: 'pending' }]]), false);
  assert.equal(batchReported([[]]), false);
});
