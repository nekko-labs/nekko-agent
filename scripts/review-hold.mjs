#!/usr/bin/env node
/**
 * Holds a PR's merge for its review (docs/runbooks/review-every-pr.md).
 *
 * auto-merge.yml runs this before it arms auto-merge. It turns off what an
 * earlier push armed, then waits until nekko-agent[bot] has passed the PR's
 * changes, or HOLD_MS after the head was pushed or the PR was marked ready. A
 * review with blocking findings keeps the hold for the rest of that time: the
 * fix is a push, which starts a new hold. No review ever means no more than
 * HOLD_MS, so a worker that is off delays a merge and never blocks one.
 *
 * Env: GH_TOKEN, GITHUB_REPOSITORY, PR. Runs in a checkout of main.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { botReviews } from './nekko-review-publish.mjs';

export const HOLD_MS = 30 * 60_000;
const POLL_MS = 60_000;

/** Why the PR may merge now, or null to keep holding. Pure. */
export function released({ reviews, head, patch, since, now = Date.now() }) {
  const mine = reviews.filter((r) => r.head === head || r.patch === patch);
  if (mine.at(-1)?.verdict === 'pass') return 'the review passed';
  if (now - since >= HOLD_MS) return mine.length ? 'the findings were not fixed within 30 minutes' : 'no review came within 30 minutes';
  return null;
}

/** When the hold began: the first run for this head, or when the PR left draft if that was later. */
export function heldSince({ runs, readyAt }) {
  return Math.max(Math.min(...runs.map(Date.parse), Date.now()), readyAt ? Date.parse(readyAt) : 0);
}

const { PR, GITHUB_REPOSITORY: REPO = 'nekko-labs/nekko-agent' } = process.env;
const run = (cmd, args, input) => execFileSync(cmd, args, { input, encoding: 'utf8', maxBuffer: 512 << 20 }).trim();

function read() {
  const [owner, name] = REPO.split('/');
  const query = `query($owner:String!,$name:String!,$pr:Int!){repository(owner:$owner,name:$name){pullRequest(number:$pr){
    state headRefOid autoMergeRequest{enabledAt}
    reviews(last:100){nodes{body author{__typename login}}}
    timelineItems(last:1,itemTypes:[READY_FOR_REVIEW_EVENT]){nodes{... on ReadyForReviewEvent{createdAt}}}
  }}}`;
  const pr = JSON.parse(run('gh', ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `pr=${PR}`, '-f', `query=${query}`])).data.repository.pullRequest;
  return {
    state: pr.state,
    head: pr.headRefOid,
    armed: pr.autoMergeRequest !== null,
    readyAt: pr.timelineItems.nodes[0]?.createdAt,
    // GraphQL leaves the `[bot]` off an App's login.
    reviews: botReviews(pr.reviews.nodes.map((r) => ({ body: r.body, user: { type: r.author?.__typename, login: `${r.author?.login}[bot]` } }))),
  };
}

/** The same id nekko-review-pr.mjs puts in its review, so a merge of main keeps a review. */
function patchOf(head) {
  run('git', ['fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main', head]);
  const diff = execFileSync('git', ['diff', '--binary', run('git', ['merge-base', 'origin/main', head]), head], { maxBuffer: 512 << 20 });
  return diff.length ? run('git', ['patch-id', '--stable'], diff).split(' ')[0] : null;
}

async function main() {
  const { head, readyAt, ...first } = read();
  const runs = run('gh', ['api', `repos/${REPO}/actions/workflows/auto-merge.yml/runs?head_sha=${head}&per_page=100`, '--jq', '.workflow_runs[].created_at']).split('\n').filter(Boolean);
  const at = { head, patch: patchOf(head), since: heldSince({ runs, readyAt }) };
  let pr = { head, ...first };
  let why = released({ ...at, reviews: pr.reviews });
  if (!why) {
    console.log(`Waiting for the review of ${head.slice(0, 8)}, until ${new Date(at.since + HOLD_MS).toISOString()} at the latest.`);
  }
  while (!why) {
    // On every look: an agent often arms its own PR just after opening it.
    if (pr.armed) try { run('gh', ['pr', 'merge', '--disable-auto', PR, '--repo', REPO]); } catch (e) { console.log(`::warning::Could not turn auto-merge off: ${e.message.slice(0, 200)}`); }
    await new Promise((r) => setTimeout(r, POLL_MS));
    // One failed read is not a reason to let it merge early; the time limit still ends the wait.
    try { pr = read(); } catch (e) { console.log(`::warning::Could not read the PR: ${e.message.slice(0, 200)}`); }
    if (pr.state !== 'OPEN') why = `the PR is ${pr.state.toLowerCase()}`;
    else if (pr.head !== head) why = 'the branch moved, and that push has its own hold';
    else why = released({ ...at, reviews: pr.reviews });
  }
  console.log(`Not holding #${PR}: ${why}.`);
  // Arming now would let the new head merge before its review.
  if (pr.head !== head) process.exitCode = 75;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
