import { execFileSync } from 'node:child_process';
import { hasVerdict } from './fleet-review.mjs';

// Dedicated automation accounts only. Pin both login and immutable GitHub account ID.
export function decision(pr, reviews, reviewers) {
  const sha = pr.head.sha;
  let state = 'pending';
  for (const row of reviews) {
    const login = row.user?.login?.toLowerCase();
    if (!login || !Object.hasOwn(reviewers, login) || !Number.isSafeInteger(row.user.id)
        || reviewers[login] !== row.user.id || row.user.id === pr.user.id
        || !hasVerdict([row], sha, [login])) continue;
    if (row.body.startsWith(`<!-- nekko-fleet-review:v1 ${sha} fail -->`)) return 'failure';
    state = 'success';
  }
  return state;
}

const context = 'Nekko Fleet / Code review';
const descriptions = { pending: 'Waiting for a fleet review', success: 'No blocking findings', failure: 'Blocking findings; push a fix for a new review' };
export function report(api, reviewers) {
  const heads = new Map();
  for (const pr of api('pulls?state=open&base=main')) {
    if (pr.draft) continue;
    const sha = pr.head.sha;
    if (!/^[a-f0-9]{40}$/.test(sha) || !Number.isSafeInteger(pr.number)) throw Error('Invalid PR');
    // GitHub statuses are commit-wide. Do not credit two PRs with one review.
    heads.set(sha, heads.has(sha) ? null : pr);
  }
  for (const [sha, pr] of heads) {
    const state = pr ? decision(pr, api(`pulls/${pr.number}/reviews`), reviewers) : 'pending';
    const current = api(`commits/${sha}/statuses`).find(s => s.context === context);
    if (current?.state === state && current.creator?.login === 'nekko-agent[bot]') continue;
    api(`statuses/${sha}`, { context, state, description: descriptions[state], target_url: pr?.html_url });
  }
}

if (process.argv[1] === import.meta.filename) {
  const reviewers = JSON.parse(process.env.REVIEWERS);
  if (Object.keys(reviewers).length < 2) throw Error('Configure at least two dedicated fleet reviewers');
  report((path, payload) => {
    const result = execFileSync('gh', ['api', `repos/nekko-labs/nekko-agent/${path}`,
      ...(payload ? ['--method', 'POST', '--input', '-'] : ['--paginate', '--slurp'])],
    { input: JSON.stringify(payload), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (!payload) return JSON.parse(result).flat();
  }, reviewers);
}
