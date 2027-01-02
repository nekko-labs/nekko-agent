import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newestTested, verdict } from './release-tested.mjs';

const run = (id, conclusion, more = {}) => ({ id, conclusion, status: conclusion ? 'completed' : 'in_progress', event: 'schedule', head_branch: 'main', head_sha: `sha${id}`, ...more });

test('a commit ships only when a full run passed on it', () => {
  assert.equal(verdict([]).state, 'untested');
  assert.equal(verdict([run(1, 'success', { event: 'pull_request' })]).state, 'untested', "a PR's run skips Windows and macOS");
  assert.equal(verdict([run(1, 'failure')]).state, 'failed');
  assert.equal(verdict([run(1, 'timed_out')]).state, 'failed');
  assert.equal(verdict([run(1, 'cancelled')]).state, 'untested');
  assert.equal(verdict([run(1, 'failure'), run(2, null)]).state, 'running');
  assert.equal(verdict([run(1, 'failure'), run(2, 'success', { event: 'workflow_dispatch' })]).state, 'passed', 'a later full run passed');
});

test('the nightly takes the newest commit that passed, never a newer red one', () => {
  const runs = [run(3, 'failure'), run(1, 'success'), run(2, 'success')];
  assert.deepEqual(newestTested(runs), { sha: 'sha2', running: null });
  assert.equal(newestTested([run(4, null), ...runs]).running.id, 4, 'it can wait for the one still going');
  assert.equal(newestTested([run(5, 'success', { head_branch: 'some-branch' }), ...runs]).sha, 'sha2');
  assert.equal(newestTested([run(1, 'failure')]).sha, null);
});

test('every workflow that publishes a tag waits for the tests', () => {
  const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const release = workflow('release.yml');
  assert.match(release, /\n  release:\n    needs: tested\n/);
  assert.match(release, /release-tested\.mjs check --tag "\$RELEASE_TAG" --start/);
  assert.ok(release.indexOf('run: ./.release-tools/scripts/check-windows-setup.ps1') > 0 && release.indexOf('run: ./.release-tools/scripts/check-windows-setup.ps1') < release.indexOf('\n  publish-release:'), 'Open is pressed before the draft is published');
  assert.match(workflow('docker.yml'), /\n  publish:\n(?: {4}.*\n)*? {4}needs: \[build, tested\]\n/);
  assert.match(workflow('docker.yml'), /\n  build:\n(?: {4}.*\n)*? {4}needs: tested\n/, 'the build pushes to the registry');
  assert.equal(workflow('promote-stable.yml').match(/if ! checked "\$(pick|tag)"; then/g)?.length, 2);
  assert.match(release, /\nconcurrency:\n  group: release-\$\{\{ inputs\.release_tag \|\| github\.ref_name \}\}\n/, 'one run per tag');
  const tested = release.slice(release.indexOf('\n  tested:'), release.indexOf('\n  release:'));
  assert.ok(tested.indexOf('hold-release.sh') > 0 && tested.indexOf('hold-release.sh') < tested.indexOf('release-tested.mjs'), 'held back before the tests, in case they fail');
  const build = release.slice(release.indexOf('\n  release:'), release.indexOf('\n  publish-release:'));
  assert.ok(build.indexOf('run: bash .release-tools/scripts/hold-release.sh') > 0 && build.indexOf('run: bash .release-tools/scripts/hold-release.sh') < build.indexOf('npm run release'), 'and in the job that uploads, so a re-run checks again');
  assert.match(release, /\n  nekkod-npm:\n(?: {4}.*\n)*? {4}needs: tested\n/, 'npm waits too, alone or not');
  assert.doesNotMatch(release.slice(release.indexOf('\n  tested:'), release.indexOf('\n  release:')), /^ {4}if:/m, 'no input skips the tests');
  const nightly = workflow('nightly-release.yml');
  assert.ok(nightly.indexOf('release-tested.mjs newest') < nightly.indexOf('git tag -a'), 'the commit is chosen before it is tagged');
});
