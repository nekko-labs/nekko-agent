// Native iOS in batches: one simulator run covers every open iOS PR (label or not, #3094)
// that merges cleanly onto main, instead of one 30-minute run per PR per push
// (60 runs on 18 branches in one day, 2026-10-24).
//
// ios-batch.yml runs this on every push to such a PR and every 30 minutes. It
// drops candidates that conflict with main, picks the largest set of the rest
// that merge with each other (oldest first on a tie), merges them onto main,
// squashes the result into one commit on main (so ios-native.yml's appearance scope sees every PR's
// changes as HEAD^1..HEAD), force-pushes it to `ci/ios-batch` and dispatches
// Native iOS there with the batch's PRs and heads. Native iOS posts its result
// to each head as the `Native iOS (batch)` commit status, which `gate`
// (ci-label-gate.mjs) accepts in place of a run on the PR itself.
//
// A batch with the same heads as the last one is not run again unless main has
// since changed a file Native iOS tests (IOS_PATHS): a desktop-only merge leaves
// the last batch's result standing. When main did change one, the new batch
// cancels the last one's run, whose result nobody would read any more.
// A head that already passed is left out: a new batch would run it again whenever main
// moved, and its pending status would hold the PR's `gate`.
// A red batch marks every PR in it red: dispatch Native iOS on one branch
// (`gh workflow run ios-native.yml --ref <branch>`) to see whether it is yours.
//
// A PR that changes a file under .github/workflows/ sits out (#2030): the
// workflow token may not push workflow changes, so GitHub refused the whole
// batch's push and no PR in it got a status. Such a PR gets Native iOS on its own
// branch instead (dispatched here once per head), and a red batch status saying
// so; `gate` passes it on that run (iosVerdict: a green run beats a red status).
//
// Usage (ios-batch.yml: a full clone, GH_TOKEN and GITHUB_REPOSITORY set):
//   node scripts/ios-batch.mjs [--dry-run]
// --dry-run composes the batch locally and says what it would run, posting nothing.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const BATCH_BRANCH = 'ci/ios-batch';
export const BATCH_CONTEXT = 'Native iOS (batch)';
export const MAX_BATCH = 8;
// Candidates weighed for one batch (2^n subsets); later ones wait for the next.
const MAX_WEIGHED = 12;

/** What Native iOS builds or its live tests drive (ios-native.yml's PR paths). */
export const IOS_PATHS = [/^apps\/ios\//, /^apps\/relay-server\/src\//, /^crates\/nekko-remote\//, /^crates\/nekkod\/src\/remote\.rs$/,
  /^packages\/shared\/src\/(phone-access|pairing-link)\.ts$/, /^\.github\/workflows\/ios-native\.yml$/];

export const touchesIos = files => files.some(f => IOS_PATHS.some(p => p.test(f)));

/** Whether a PR's change onto main edits a workflow, which the batch's token may not push. */
export const changesWorkflow = files => files.some(f => /^\.github\/workflows\//.test(f));

/**
 * What to do with a PR left out for changing a workflow, given the ios-native.yml
 * runs on its branch: start one on its head unless one is there already.
 */
export function workflowHold(pr, runs) {
  const run = runs.find(r => r.headSha === pr.headRefOid);
  return {
    dispatch: !run,
    run,
    why: `Changes a workflow, which the batch can't push: Native iOS runs on the PR itself (gh workflow run ios-native.yml --ref ${pr.headRefName}).`,
  };
}

const labelsOf = pr => (pr.labels ?? []).map(l => (typeof l === 'string' ? l : l.name));

/** The PRs a batch may take, oldest first: ready, same-repo, into main, not `hold`, touching iOS (with or without `deploy:ios`, #3094). */
export function batchCandidates(prs) {
  return prs
    .filter(pr => !pr.isDraft && !pr.isCrossRepository && pr.baseRefName === 'main')
    .filter(pr => !labelsOf(pr).includes('hold'))
    .filter(pr => touchesIos((pr.files ?? []).map(f => f.path ?? f)))
    .sort((a, b) => a.number - b.number);
}

/** Whether a head's commit statuses already hold a green batch. */
export const batchPassed = statuses => statuses.some(s => s.context === BATCH_CONTEXT && s.state === 'success');

/**
 * Whether a head already has its batch verdict and should not take a batch slot again:
 * a green batch, or a red one from a batch run (a new push re-enters). A head left out
 * for conflicting with main may join once main moves, so that red does not count (#4673).
 * An `error` (the run was cancelled or timed out) never tested the head, so it is not settled.
 */
export const batchSettled = statuses => statuses.some(s => s.context === BATCH_CONTEXT
  && (s.state === 'success' || (s.state === 'failure' && !/^Conflicts with main/.test(s.description ?? ''))));

/** Whether every head has a final batch status. A batch whose run never reported leaves them pending (#4673). */
export const batchReported = statusesOf => statusesOf.every(statuses => statuses.some(s => s.context === BATCH_CONTEXT && s.state !== 'pending'));

/** The batch commit's message; its trailers say which heads it holds. */
export function batchMessage(included) {
  return `Native iOS batch: ${included.map(pr => `#${pr.number}`).join(', ')}\n\n${included.map(pr => `Batch-PR: ${pr.number} ${pr.headRefOid}`).join('\n')}\n`;
}

export function parseBatch(message) {
  return [...message.matchAll(/^Batch-PR: (\d+) ([0-9a-f]{40})$/gm)].map(m => ({ number: Number(m[1]), headRefOid: m[2] }));
}

/**
 * The largest set of candidates (indexes, ascending) with no pair in `conflicts`
 * (a Set of "i,j", i < j); on a tie, the one with the oldest PRs.
 */
export function largestCompatible(count, conflicts) {
  let best = [];
  let bestScore = -1;
  for (let mask = 0; mask < 1 << count; mask++) {
    const set = [...Array(count).keys()].filter(i => mask & (1 << i));
    if (set.some((i, a) => set.slice(a + 1).some(j => conflicts.has(`${i},${j}`)))) continue;
    const score = set.length * count * count - set.reduce((sum, i) => sum + i, 0);
    if (score > bestScore) { best = set; bestScore = score; }
  }
  return best;
}

export const sameBatch = (a, b) => a.length === b.length && a.every((pr, i) => pr.number === b[i].number && pr.headRefOid === b[i].headRefOid);

/**
 * Whether `included` needs a new batch, given the last one's heads and main and
 * the files main changed since (`changed`, asked for only when main moved).
 * Returns 'run' | 'same' (same main and heads) | 'main-not-ios' (same heads,
 * main moved without touching iOS) | 'main-ios' (same heads, main touched iOS:
 * run, and cancel the last batch's run).
 */
export function batchDecision({ lastHeads, lastBase, main, included, changed, reported = true }) {
  if (!sameBatch(lastHeads, included)) return 'run';
  // The last batch never reported on these heads (cancelled, or never started): run it again
  // rather than letting a result nobody got stand (#4673).
  if (!reported) return 'main-ios';
  if (lastBase === main) return 'same';
  return touchesIos(changed()) ? 'main-ios' : 'main-not-ios';
}

/**
 * Native iOS's verdict on a PR head, from the newest run of ios-native.yml on it
 * and the newest `Native iOS (batch)` status: either one green passes it.
 * `required`: the PR needs Native iOS, so having neither yet means waiting.
 * Returns 'passed' | 'pending' | 'failed' | 'none'.
 */
export function iosVerdict({ run, status, required }) {
  const states = [];
  if (run) states.push(run.status !== 'completed' ? 'pending' : ['success', 'skipped', 'neutral'].includes(run.conclusion) ? 'passed' : 'failed');
  if (status) states.push(status.state === 'success' ? 'passed' : status.state === 'pending' ? 'pending' : 'failed');
  if (states.includes('passed')) return 'passed';
  if (states.includes('pending')) return 'pending';
  if (states.includes('failed')) return 'failed';
  return required ? 'pending' : 'none';
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts }).trim();
}
// The runner has no git identity; commit-tree and commit need one.
const IDENTITY = { GIT_AUTHOR_NAME: 'nekko-ci', GIT_AUTHOR_EMAIL: 'ci@nekkolabs.dev', GIT_COMMITTER_NAME: 'nekko-ci', GIT_COMMITTER_EMAIL: 'ci@nekkolabs.dev' };
const git = (...args) => sh('git', args, { env: { ...process.env, ...IDENTITY } });
const tryGit = (...args) => { try { git(...args); return true; } catch { return false; } };
// A run that finished in the meantime can't be cancelled; that's fine.
const tryGh = (...args) => { try { sh('gh', args); return true; } catch { return false; } };

function setStatus(repo, sha, state, description, url) {
  sh('gh', ['api', '-X', 'POST', `repos/${repo}/statuses/${sha}`, '-f', `state=${state}`, '-f', `context=${BATCH_CONTEXT}`,
    '-f', `description=${description.slice(0, 140)}`, ...(url ? ['-f', `target_url=${url}`] : [])]);
}

/** ios-native.yml's recent runs on a branch (PR-level label runs and dispatches alike). */
function branchRuns(repo, branch) {
  return JSON.parse(sh('gh', ['run', 'list', '-R', repo, '-w', 'ios-native.yml', '-b', branch, '--limit', '20', '--json', 'databaseId,headSha,status,url']));
}

/** Starts Native iOS on a PR's branch and returns the new run's URL once it is listed (undefined if it never shows). */
function dispatchOnBranch(repo, pr) {
  const args = ['workflow', 'run', 'ios-native.yml', '-R', repo, '--ref', pr.headRefName];
  let out;
  // A branch from before the must-pass suite refuses the input: it runs what its own workflow has.
  try { out = sh('gh', [...args, '-f', 'suite=must-pass']); } catch { out = sh('gh', args); }
  const printed = out.match(/https:\/\/\S+\/actions\/runs\/\d+/)?.[0];
  if (printed) return printed;
  for (let tries = 0; tries < 10; tries++) {
    const run = branchRuns(repo, pr.headRefName).find(r => r.headSha === pr.headRefOid);
    if (run) return run.url;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  }
  return undefined;
}

function main({ dryRun }) {
  const repo = process.env.GITHUB_REPOSITORY;
  const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;
  const open = JSON.parse(sh('gh', ['pr', 'list', '-R', repo, '--state', 'open', '--limit', '100',
    '--json', 'number,headRefName,headRefOid,isDraft,isCrossRepository,baseRefName,labels,files']));
  const statusesOf = new Map(batchCandidates(open).map(pr => [pr.number, JSON.parse(sh('gh', ['api', `repos/${repo}/commits/${pr.headRefOid}/status`])).statuses]));
  const candidates = batchCandidates(open).filter(pr => !batchSettled(statusesOf.get(pr.number)));
  console.log(`Candidates: ${candidates.map(pr => `#${pr.number}`).join(', ') || 'none'}`);
  if (!candidates.length) return;

  git('fetch', '--quiet', 'origin', 'main', ...candidates.map(pr => `+refs/pull/${pr.number}/head:refs/batch/${pr.number}`));
  const main = git('rev-parse', 'origin/main');
  const skipped = [];
  // PRs that change a workflow: tested on their own branch, never pushed in a batch.
  const held = [];
  // Each PR merged onto main alone (in-memory merges: nothing is checked out yet).
  const clean = [];
  for (const pr of candidates) {
    const ref = `refs/batch/${pr.number}`;
    let tree;
    try { tree = git('merge-tree', '--write-tree', main, ref).split('\n')[0]; } catch {
      skipped.push({ pr, why: 'Conflicts with main: merge main to join a batch.', state: 'failure' });
      continue;
    }
    // What the batch commit would change for this PR is what its push must be allowed to write.
    if (changesWorkflow(git('diff', '--name-only', main, tree).split('\n').filter(Boolean))) { held.push(pr); continue; }
    if (clean.length >= MAX_WEIGHED) { skipped.push({ pr, why: 'Waits for the next batch (this one is full).', state: 'pending' }); continue; }
    clean.push({ pr, ref, merged: git('commit-tree', tree, '-p', main, '-p', ref, '-m', `#${pr.number} on main`) });
  }
  const conflicts = new Set();
  clean.forEach((a, i) => clean.slice(i + 1).forEach((b, k) => {
    if (!tryGit('merge-tree', '--write-tree', a.merged, b.ref)) conflicts.add(`${i},${i + 1 + k}`);
  }));
  const chosen = largestCompatible(clean.length, conflicts).slice(0, MAX_BATCH);
  git('checkout', '--quiet', '--detach', main);
  const included = [];
  for (const [i, { pr, ref }] of clean.entries()) {
    const clash = () => clean.filter((_, j) => conflicts.has(`${Math.min(i, j)},${Math.max(i, j)}`) && chosen.includes(j)).map(c => `#${c.pr.number}`);
    if (!chosen.includes(i)) {
      skipped.push({ pr, why: clash().length ? `Conflicts with ${clash().join(', ')}: waits for a later batch.` : 'Waits for the next batch (this one is full).', state: 'pending' });
    } else if (tryGit('merge', '--quiet', '--no-edit', ref)) {
      included.push(pr);
    } else {
      // Clean with each one alone but not with all of them together.
      git('merge', '--abort');
      skipped.push({ pr, why: `Conflicts with ${included.map(p => `#${p.number}`).join(', ')} together: waits for a later batch.`, state: 'pending' });
    }
  }
  for (const { pr, why } of skipped) console.log(`#${pr.number} left out: ${why}`);
  const holds = held.map(pr => ({ pr, ...workflowHold(pr, branchRuns(repo, pr.headRefName)) }));
  for (const { pr, dispatch, run } of holds) {
    console.log(`#${pr.number} left out: changes a workflow. ${dispatch ? 'Native iOS to run on its branch.' : `Native iOS already ran or runs on its head: ${run.url}`}`);
  }
  if (dryRun) {
    console.log(`Would run Native iOS once on: ${included.map(pr => `#${pr.number}`).join(', ') || 'nothing'}`);
    return;
  }
  for (const { pr, dispatch, run, why } of holds) {
    // Dispatch first and post after: the red status alone would fail `gate`, which
    // waits instead while the run on the head is going (iosVerdict).
    const url = dispatch ? dispatchOnBranch(repo, pr) : run.url;
    setStatus(repo, pr.headRefOid, 'failure', why, url ?? runUrl);
  }
  for (const { pr, why, state } of skipped) setStatus(repo, pr.headRefOid, state, why, runUrl);
  if (!included.length) return;

  const last = tryGit('fetch', '--quiet', 'origin', BATCH_BRANCH) ? git('log', '-1', '--format=%B', 'FETCH_HEAD') : '';
  const lastSha = last ? git('rev-parse', 'FETCH_HEAD') : '';
  const lastBase = last ? git('rev-parse', 'FETCH_HEAD^') : '';
  // Pending is fine while the last batch's run is still going; only a run that ended without reporting reruns.
  const lastRunning = () => JSON.parse(sh('gh', ['run', 'list', '-R', repo, '-w', 'ios-native.yml', '-b', BATCH_BRANCH, '--limit', '20',
    '--json', 'headSha,status'])).some(r => r.headSha === lastSha && r.status !== 'completed');
  const reported = !lastSha || batchReported(included.map(pr => statusesOf.get(pr.number) ?? [])) || lastRunning();
  const decision = batchDecision({ lastHeads: parseBatch(last), lastBase, main, included, reported,
    changed: () => git('diff', '--name-only', lastBase, main).split('\n').filter(Boolean) });
  if (decision === 'same') {
    console.log('Same main and heads as the last batch: nothing to run.');
    return;
  }
  if (decision === 'main-not-ios') {
    console.log(`Same heads as the last batch and main changed nothing Native iOS tests since ${lastBase.slice(0, 8)}: its result stands.`);
    return;
  }
  // One commit on main: HEAD^1..HEAD is every PR in the batch.
  git('reset', '--quiet', '--soft', main);
  git('commit', '--quiet', '--allow-empty', '-m', batchMessage(included));
  git('push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${BATCH_BRANCH}`);
  if (decision === 'main-ios') {
    // The same heads on an older main: this batch supersedes that run. Pushed first, so
    // the cancelled run sees the branch moved and leaves its heads' statuses alone.
    const runs = JSON.parse(sh('gh', ['run', 'list', '-R', repo, '-w', 'ios-native.yml', '-b', BATCH_BRANCH, '--limit', '20',
      '--json', 'databaseId,headSha,status']));
    for (const run of runs.filter(r => r.headSha === lastSha && r.status !== 'completed')) {
      console.log(`Cancelling Native iOS run ${run.databaseId}: the same heads on an older main.`);
      tryGh('run', 'cancel', String(run.databaseId), '-R', repo);
    }
  }
  const batch = JSON.stringify(included.map(pr => ({ number: pr.number, sha: pr.headRefOid })));
  sh('gh', ['workflow', 'run', 'ios-native.yml', '-R', repo, '--ref', BATCH_BRANCH, '-f', `batch=${batch}`]);
  const others = pr => included.filter(p => p !== pr).map(p => `#${p.number}`).join(', ');
  for (const pr of included) setStatus(repo, pr.headRefOid, 'pending', `Queued in a batch${others(pr) ? ` with ${others(pr)}` : ''}.`, runUrl);
  console.log(`Dispatched Native iOS on ${BATCH_BRANCH}: ${batch}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main({ dryRun: process.argv.includes('--dry-run') });
