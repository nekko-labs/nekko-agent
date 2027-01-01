// What `gate` checks beyond ci.yml's own jobs. Two holes let #1001 merge with
// its only Swift compile still queued (#1002):
//
// - A `deploy:<platform>` label (`deploy:linux`, `deploy:windows`,
//   `deploy:macos`, `deploy:ios`, `deploy:android`) opts a PR into that
//   platform's builds in other workflows (the list below), which otherwise run
//   nightly. `gate` needed only ci.yml's jobs, so a PR merged without them.
//   On a labelled PR, `gate` now waits for those runs on the head commit and
//   fails if any of them fails, and main requires `gate`, so the PR cannot
//   merge before they are green.
//
// Draft and `hold` are handled by auto-merge.yml, which disarms auto-merge on
// either (there is no merge queue to eject from since 2026-11-06).
//
// Native iOS runs in batches (scripts/ios-batch.mjs): for any PR that touches
// iOS, with or without `deploy:ios` (#3094), a green `Native iOS (batch)` status on its head counts as much
// as a green Native iOS run on it, and with neither yet, `gate` waits for one.
//
// A draft or `hold` PR never joins a batch (batchCandidates), so `gate` does
// not wait for one there: it fails at once instead of holding a runner and the
// PR's CI concurrency slot for 170 minutes, and auto-merge.yml re-runs it when
// the PR is marked ready or `hold` comes off (ci.yml has no trigger for either).
//
// Usage (from ci.yml's gate job, with GH_TOKEN and GITHUB_REPOSITORY set):
//   node scripts/ci-label-gate.mjs pr --pr <number> --sha <head sha>

import { execFileSync } from 'node:child_process';
import { BATCH_CONTEXT, iosVerdict, touchesIos } from './ios-batch.mjs';
import { pathToFileURL } from 'node:url';

export const DEPLOY_LABELS = ['deploy:linux', 'deploy:windows', 'deploy:macos', 'deploy:ios', 'deploy:android'];
export const IOS_LABEL = 'deploy:ios';
export const HOLD_LABEL = 'hold';

/** The workflows a deploy label turns platform builds on in, besides ci.yml itself. */
export const LABEL_WORKFLOWS = [
  '.github/workflows/ios-native.yml',
  '.github/workflows/android-native.yml',
  '.github/workflows/installers.yml',
  '.github/workflows/dev-identity.yml',
  '.github/workflows/decision-models.yml',
  '.github/workflows/nekkod-npm.yml',
];

const IOS_WORKFLOW = '.github/workflows/ios-native.yml';
const PASSED = new Set(['success', 'skipped', 'neutral']);

/**
 * The newest run of each label workflow among a commit's workflow runs, sorted
 * into pending, failed and passed. A workflow with no run (its path filter
 * skipped the PR) is not waited for.
 *
 * Native iOS also passes on a green batch status (`batch`, the head's newest
 * `Native iOS (batch)` status), and `iosRequired` waits for one when there is
 * neither a run nor a status yet.
 */
export function labelRuns(runs, { batch = null, iosRequired = false } = {}) {
  const newest = new Map();
  for (const run of runs) {
    const path = run.path?.split('@')[0];
    if (!LABEL_WORKFLOWS.includes(path)) continue;
    const seen = newest.get(path);
    if (!seen || run.id > seen.id) newest.set(path, run);
  }
  const out = { pending: [], failed: [], passed: [] };
  for (const run of newest.values()) {
    if (run.status !== 'completed') out.pending.push(run);
    else if (PASSED.has(run.conclusion)) out.passed.push(run);
    else out.failed.push(run);
  }
  if (batch || iosRequired) {
    const run = newest.get(IOS_WORKFLOW);
    for (const list of Object.values(out)) if (list.includes(run)) list.splice(list.indexOf(run), 1);
    const verdict = iosVerdict({ run, status: batch, required: iosRequired });
    const entry = verdict === 'passed' && run && PASSED.has(run.conclusion) ? run
      : { name: 'Native iOS', status: verdict === 'pending' ? 'pending' : 'completed', conclusion: verdict === 'passed' ? 'success' : 'failure',
          html_url: batch?.target_url ?? run?.html_url ?? 'no batch has taken it yet',
          // Nothing but a batch can settle it: no Native iOS run on the head is still going.
          batchOnly: !(run && run.status !== 'completed') };
    if (verdict !== 'none') out[verdict].push(entry);
  }
  return out;
}


/** The head's newest `Native iOS (batch)` status, and whether the PR needs Native iOS at all: any iOS change does, label or not (#3094). */
function iosContext(repo, pr, sha) {
  const statuses = JSON.parse(gh(['api', `repos/${repo}/commits/${sha}/status`])).statuses ?? [];
  const files = gh(['api', '--paginate', `repos/${repo}/pulls/${pr}/files`, '--jq', '.[].filename']).split('\n').filter(Boolean);
  return { batch: statuses.find(s => s.context === BATCH_CONTEXT) ?? null, iosRequired: touchesIos(files) };
}

const labelsOf = pr => (pr.labels?.nodes ?? pr.labels ?? []).map(l => (typeof l === 'string' ? l : l.name));

/**
 * The runs `gate` weighs. Without a deploy label the other platform runs are opt-in,
 * but the PR's own Native iOS run still counts: it is what decides a PR the batch
 * leaves out for changing a workflow (#2030, #3094).
 */
export function gateRuns(runs, labelled, { iosBlocking = true } = {}) {
  const weighed = labelled ? runs : runs.filter(run => run.path?.split('@')[0] === IOS_WORKFLOW);
  return iosBlocking ? weighed : weighed.filter(run => run.path?.split('@')[0] !== IOS_WORKFLOW);
}

/** The NATIVE_IOS_BLOCKING repository variable: 'off' makes Native iOS advisory while its suite is repaired. */
export const iosBlocking = (value = process.env.NATIVE_IOS_BLOCKING) => String(value ?? '').trim().toLowerCase() !== 'off';

export function needsLabelRuns(pr) {
  return labelsOf(pr).some(label => DEPLOY_LABELS.includes(label));
}

/** Why no batch will take this PR (draft or `hold`, as batchCandidates skips), or null. */
export function outOfBatch(pr) {
  if (pr.draft ?? pr.isDraft) return 'it is a draft';
  if (labelsOf(pr).includes(HOLD_LABEL)) return `it is labelled \`${HOLD_LABEL}\``;
  return null;
}

/** Whether `gate` is waiting on a batch status rather than on a real run it can see. */
export const waitsOnBatch = state => state.pending.some(run => run.batchOnly);

const describe = run => `${run.name} (${run.status === 'completed' ? run.conclusion : run.status}): ${run.html_url}`;

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function runsFor(repo, sha) {
  return JSON.parse(gh(['api', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`])).workflow_runs ?? [];
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForPr(repo, pr, sha, { timeoutMin, pollSec }) {
  if (!iosBlocking()) console.log('Native iOS is advisory (NATIVE_IOS_BLOCKING=off): it still runs and reports, but gate does not wait for or fail on it.');
  const until = Date.now() + timeoutMin * 60_000;
  for (;;) {
    // Read each poll: a PR can be marked draft or held while gate waits.
    const info = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr}`]));
    const blocking = iosBlocking();
    const state = labelRuns(gateRuns(runsFor(repo, sha), needsLabelRuns(info), { iosBlocking: blocking }), blocking ? iosContext(repo, pr, sha) : {});
    if (state.failed.length) {
      console.error(`Deploy-label runs failed on ${sha}:\n${state.failed.map(describe).join('\n')}`);
      return 1;
    }
    const why = waitsOnBatch(state) && outOfBatch(info);
    if (why) {
      console.error(`Native iOS has not run on ${sha}, and no batch will take this PR while ${why}.\n`
        + 'Marking it ready or removing `hold` re-runs gate (auto-merge.yml); a batch takes it within about 30 minutes.');
      return 1;
    }
    if (!state.pending.length) {
      console.log(state.passed.length ? `Deploy-label runs passed:\n${state.passed.map(describe).join('\n')}` : `No deploy-label runs on ${sha}.`);
      return 0;
    }
    if (Date.now() > until) {
      console.error(`Still waiting after ${timeoutMin} minutes on:\n${state.pending.map(describe).join('\n')}\nRe-run this job once they finish.`);
      return 1;
    }
    console.log(`Waiting on ${state.pending.map(r => r.name).join(', ')}…`);
    await sleep(pollSec * 1000);
  }
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const mode = process.argv[2];
  let code;
  if (mode === 'pr') {
    code = await waitForPr(repo, arg('pr'), arg('sha'), {
      timeoutMin: Number(process.env.CI_LABEL_TIMEOUT_MIN ?? 170),
      pollSec: Number(process.env.CI_LABEL_POLL_SEC ?? 60),
    });
  } else {
    console.error('usage: ci-label-gate.mjs pr --pr <number> --sha <sha>');
    code = 2;
  }
  process.exit(code);
}
