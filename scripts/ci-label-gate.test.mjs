import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LABEL_WORKFLOWS, gateRuns, labelRuns, needsLabelRuns, outOfBatch, waitsOnBatch } from './ci-label-gate.mjs';

const run = (id, path, status, conclusion = null) => ({ id, name: path.split('/').pop(), path, status, conclusion, html_url: `https://example/${id}` });
const ios = '.github/workflows/ios-native.yml';
const devIdentity = '.github/workflows/dev-identity.yml';

test('waits on the newest run of each label workflow, ignoring others', () => {
  const state = labelRuns([
    run(1, ios, 'completed', 'skipped'), // opened, before the label
    run(2, ios, 'queued'), // labelled: the real run
    run(3, devIdentity, 'completed', 'success'),
    run(4, '.github/workflows/ci.yml', 'in_progress'), // gate's own workflow
    run(5, '.github/workflows/auto-merge.yml', 'in_progress'), // waits on gate
  ]);
  assert.deepEqual(state.pending.map(r => r.id), [2]);
  assert.deepEqual(state.passed.map(r => r.id), [3]);
  assert.deepEqual(state.failed, []);
});

test('a failed or cancelled run fails; skipped and neutral pass', () => {
  const state = labelRuns([
    run(1, ios, 'completed', 'failure'),
    run(2, '.github/workflows/nekkod-npm.yml', 'completed', 'cancelled'),
    run(3, '.github/workflows/decision-models.yml', 'completed', 'neutral'),
    run(4, '.github/workflows/dev-identity.yml', 'completed', 'skipped'),
  ]);
  assert.deepEqual(state.failed.map(r => r.id), [1, 2]);
  assert.deepEqual(state.passed.map(r => r.id), [3, 4]);
});

test('a re-run that passed replaces the failed one', () => {
  assert.deepEqual(labelRuns([run(1, ios, 'completed', 'failure'), run(7, ios, 'completed', 'success')]).failed, []);
});

test('deploy labels are read from either label shape', () => {
  const prs = [
    { number: 1, isDraft: true, labels: { nodes: [] } },
    { number: 2, isDraft: false, labels: { nodes: [{ name: 'hold' }] } },
    { number: 3, isDraft: false, labels: [{ name: 'deploy:macos' }] },
    { number: 4, isDraft: false, labels: { nodes: [{ name: 'deploy:android' }] } },
    { number: 5, isDraft: false, labels: ['ci:perf'] },
  ];
  assert.deepEqual(prs.filter(needsLabelRuns).map(pr => pr.number), [3, 4]);
});

test('every listed workflow exists, and is switched on by a deploy label', () => {
  for (const path of LABEL_WORKFLOWS) {
    const yml = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.match(yml, /deploy:(linux|windows|macos|ios|android)/, path);
    assert.doesNotMatch(yml, /ci:macos/, path);
  }
});

test('gate runs the check on PRs, and CI re-runs when a label is added', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /types: \[opened, synchronize, reopened, labeled\]/);
  assert.match(ci, /ci-label-gate\.mjs pr /);
  assert.doesNotMatch(ci, /merge_group/);
});

test('Native iOS passes on a green batch status, a green run, or neither when the PR needs no iOS', () => {
  const status = state => ({ state, target_url: 'https://example/batch' });
  const failedRun = run(1, ios, 'completed', 'failure');
  assert.deepEqual(labelRuns([failedRun], { batch: status('success'), iosRequired: true }).failed, []);
  assert.equal(labelRuns([], { batch: status('success'), iosRequired: true }).passed.length, 1);
  assert.equal(labelRuns([], { batch: status('pending'), iosRequired: true }).pending.length, 1);
  assert.equal(labelRuns([], { batch: status('failure'), iosRequired: true }).failed[0].html_url, 'https://example/batch');
  // A pushed head no batch has taken yet: wait.
  assert.equal(labelRuns([run(2, devIdentity, 'completed', 'success')], { iosRequired: true }).pending[0].name, 'Native iOS');
  // A green run on the PR (a dispatch to tell which PR broke a batch) beats a red batch.
  assert.deepEqual(labelRuns([run(3, ios, 'completed', 'success')], { batch: status('failure'), iosRequired: true }).passed.map(r => r.id), [3]);
  assert.deepEqual(labelRuns([], { iosRequired: false }), { pending: [], failed: [], passed: [] });
});

test('a PR the batch leaves out for changing a workflow is decided by its own Native iOS run (#2030)', () => {
  // ios-batch.mjs starts the run on the branch, then marks the head red: the run decides.
  const held = { iosRequired: true, batch: { state: 'failure', target_url: 'https://example/held' } };
  assert.equal(labelRuns([run(4, ios, 'in_progress')], held).pending[0].name, 'Native iOS');
  assert.deepEqual(labelRuns([run(4, ios, 'in_progress')], held).failed, []);
  assert.deepEqual(labelRuns([run(4, ios, 'completed', 'success')], held).passed.map(r => r.id), [4]);
  assert.equal(labelRuns([run(4, ios, 'completed', 'failure')], held).failed.length, 1);
});

test('an unlabelled iOS PR is still decided by its own Native iOS run, and waits for no other platform (#3094)', () => {
  const held = { iosRequired: true, batch: { state: 'failure', target_url: 'https://example/held' } };
  const android = run(5, LABEL_WORKFLOWS.find(w => w.includes('android')), 'in_progress');
  assert.equal(labelRuns(gateRuns([run(4, ios, 'in_progress'), android], false), held).pending.map(r => r.name).join(), 'Native iOS');
  assert.deepEqual(labelRuns(gateRuns([run(4, ios, 'completed', 'success'), android], false), held).pending, []);
  assert.deepEqual(labelRuns(gateRuns([run(4, ios, 'completed', 'success')], false), held).passed.map(r => r.id), [4]);
  assert.equal(gateRuns([run(4, ios, 'in_progress'), android], true).length, 2);
});

test('Automatic evidence dispatch still runs the full required Native iOS suite', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ios-native.yml', import.meta.url), 'utf8');
  const protocolJob = workflow.split('  protocol-and-build:')[1];
  const condition = protocolJob.split('\n').find(line => line.trimStart().startsWith('if:'));
  assert.match(workflow, /uses: \.\/\.github\/workflows\/native-machine-evidence\.yml/);
  assert.doesNotMatch(condition, /automatic_baseline_ref/, 'Evidence must not stand in for the full native suite');
  const evidence = readFileSync(new URL('../.github/workflows/native-machine-evidence.yml', import.meta.url), 'utf8');
  assert.match(evidence, /revision: \[before, after\]/);
  assert.match(evidence, /RUNTIME=com\.apple\.CoreSimulator\.SimRuntime\.iOS-27-0\n/);
  assert.match(evidence, /TYPE=com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-18-Pro\n/);
  assert.doesNotMatch(evidence, /reverse_each|\.max_by/, 'Both revisions need an identical simulator, not each runner\'s newest OS');
  assert.doesNotMatch(evidence, /cp .*NewChatView\.swift/, 'The base app implementation must stay unchanged');
});

test('retired Expo runs cannot block native workflows or gate', () => {
  const retired = '.github/workflows/mobile.yml';
  assert.ok(!LABEL_WORKFLOWS.includes(retired));
  for (const status of ['queued', 'in_progress', 'completed']) {
    assert.deepEqual(labelRuns([run(99, retired, status, 'failure')]), { pending: [], failed: [], passed: [] });
  }
  const state = labelRuns([run(99, retired, 'completed', 'failure'), run(1, ios, 'queued')]);
  assert.deepEqual(state.pending.map(r => r.id), [1]);
  assert.deepEqual(state.failed, []);
});

test('desktop icon generation does not recreate the retired phone app', () => {
  const icons = readFileSync(new URL('../apps/desktop/scripts/make-icons.cjs', import.meta.url), 'utf8');
  assert.doesNotMatch(icons, /MOBILE|join\(.*'mobile'/);
  for (const artifact of ['icon.svg', 'icon.png', 'icon.ico', 'installerSidebar.bmp']) assert.ok(icons.includes(artifact));
});

test('a draft or held PR fails gate at once instead of waiting for a batch that will never take it', () => {
  assert.equal(outOfBatch({ draft: true, labels: [] }), 'it is a draft');
  assert.equal(outOfBatch({ isDraft: false, labels: { nodes: [{ name: 'hold' }] } }), 'it is labelled `hold`');
  assert.equal(outOfBatch({ draft: false, labels: [{ name: 'deploy:ios' }] }), null);
  // No batch status and no Native iOS run on the head: only a batch can settle it.
  assert.equal(waitsOnBatch(labelRuns([], { iosRequired: true })), true);
  // A Native iOS run dispatched on the branch is real: wait for it, held or not.
  assert.equal(waitsOnBatch(labelRuns([run(4, ios, 'in_progress')], { iosRequired: true })), false);
  assert.equal(waitsOnBatch(labelRuns([run(5, devIdentity, 'queued')])), false);
});

test('leaving draft or hold re-runs a red gate, since ci.yml has no trigger for either', () => {
  const yml = readFileSync(new URL('../.github/workflows/auto-merge.yml', import.meta.url), 'utf8');
  assert.match(yml, /rerun-gate:/);
  assert.match(yml, /ready_for_review/);
  assert.match(yml, /github\.event\.label\.name == 'hold'/);
});

test('NATIVE_IOS_BLOCKING=off makes Native iOS advisory: gate neither waits for nor fails on it', async () => {
  const { gateRuns, iosBlocking } = await import('./ci-label-gate.mjs');
  assert.equal(iosBlocking(undefined), true);
  assert.equal(iosBlocking(''), true);
  assert.equal(iosBlocking('on'), true);
  assert.equal(iosBlocking('off'), false);
  assert.equal(iosBlocking(' OFF '), false);
  const ios = { id: 1, path: '.github/workflows/ios-native.yml@refs/heads/x', status: 'completed', conclusion: 'failure' };
  const other = { id: 2, path: '.github/workflows/android.yml@refs/heads/x', status: 'completed', conclusion: 'success' };
  assert.deepEqual(gateRuns([ios, other], false), [ios]);
  assert.deepEqual(gateRuns([ios, other], false, { iosBlocking: false }), []);
  assert.deepEqual(gateRuns([ios, other], true, { iosBlocking: false }), [other]);
  assert.equal(labelRuns(gateRuns([ios], false, { iosBlocking: false }), {}).failed.length, 0);
});
