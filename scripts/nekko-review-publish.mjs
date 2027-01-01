#!/usr/bin/env node
/**
 * Publishes what a review worker decided, as nekko-agent[bot] (#6262).
 *
 * scripts/nekko-review-pr.mjs runs on a team computer, which never holds the
 * App's key. It starts nekko-review.yml on main with one JSON payload, and this
 * checks the payload against GitHub and does one thing:
 *
 *   review     post the review of a commit
 *   started    say a fix is under way
 *   push       move the PR's branch to the worker's staged commit
 *   follow-up  open a PR with a fix for one that had already merged
 *   stuck      hand the PR to a person
 *
 * A payload is data from another computer: text is capped and defused, a commit
 * must descend from the PR's current head and may not change a workflow, and
 * nothing from the PR is ever run here.
 *
 * Env: PAYLOAD, GITHUB_REPOSITORY, GH_TOKEN (the App's token), LABEL_TOKEN
 * (GITHUB_TOKEN, for labels).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHA = /^[0-9a-f]{40}$/;
export const KINDS = ['ci', 'conflict', 'review'];
export const MAX_FINDINGS = 10;
/** GitHub caps all workflow inputs together at 65,535 characters. */
export const MAX_PAYLOAD = 60_000;
export const stagingRef = (pr) => `refs/nekko-fix/${pr}`;
/** A fix for a follow-up is the last round: LAST_FOLLOW_UP gets no follow-up of its own. */
export const LAST_FOLLOW_UP = 'nekko-agent/review-again-';
export const followUpBranch = (pr, from = '') => `${from.startsWith('nekko-agent/review-') ? LAST_FOLLOW_UP : 'nekko-agent/review-'}${pr}`;
export const reviewMarker = ({ head, patch, verdict }) => `<!-- nekko-review:v1 ${head} ${patch} ${verdict} -->`;
export const startedMarker = (sha) => `<!-- nekko-fix:started:${sha} -->`;
const NEEDS_HUMAN = 'needs-human';
const REVIEW_MARKER = /<!-- nekko-review:v1 ([0-9a-f]{40}) ([0-9a-f]{40}) (pass|fail) -->\s*$/;
const SECRET = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/** The reviews this App posted, oldest first. Anyone else's copy of the marker counts for nothing. */
export function botReviews(reviews, slug = 'nekko-agent') {
  return reviews
    .filter((r) => r.user?.type === 'Bot' && r.user.login === `${slug}[bot]`)
    .map((r) => (r.body ?? '').match(REVIEW_MARKER))
    .filter(Boolean)
    .map(([, head, patch, verdict]) => ({ head, patch, verdict }));
}

/** Model text as inert Markdown: no mentions, tags, images or home folder names. */
export function plain(value, max) {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? c : ' ')).trim()
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)[^\\/\s`'"]+/g, '~')
    .replace(/@(?=[\w-])/g, '@\u200b')
    .replace(/<(?=[!/a-z])/gi, '<\u200b')
    .replace(/!\[/g, '!\u200b[')
    .replace(/\]\(/g, ']\u200b(');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
const line = (value, max) => plain(value, max).replace(/\s+/g, ' ');

/** Throws unless the payload is one this workflow understands. */
export function parsePayload(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_PAYLOAD) throw new Error('Payload is missing or too large');
  if (SECRET.test(raw)) throw new Error('Payload looks like it holds a credential; nothing was published');
  const p = JSON.parse(raw);
  const bad = (why) => { throw new Error(`Invalid payload: ${why}`); };
  if (!Number.isSafeInteger(p?.pr) || p.pr < 1) bad('pr');
  if (!SHA.test(p.head ?? '')) bad('head');
  if (p.action === 'review') {
    if (!SHA.test(p.patch ?? '')) bad('patch');
    if (!Array.isArray(p.findings) || p.findings.length > MAX_FINDINGS) bad('findings');
    if (p.findings.some((f) => !['blocking', 'minor'].includes(f?.severity) || typeof f.title !== 'string' || typeof f.detail !== 'string')) bad('a finding');
    if (typeof p.summary !== 'string') bad('summary');
  } else if (['started', 'stuck'].includes(p.action)) {
    if (!KINDS.includes(p.kind)) bad('kind');
  } else if (['push', 'follow-up'].includes(p.action)) {
    if (!KINDS.includes(p.kind)) bad('kind');
    if (!SHA.test(p.sha ?? '') || p.sha === p.head) bad('sha');
  } else bad('action');
  return p;
}

/** The verdict follows from the findings, so the two can never disagree. */
export const verdictOf = (findings) => (findings.some((f) => f.severity === 'blocking') ? 'fail' : 'pass');

export function reviewBody({ head, patch, summary, findings, merged = false }) {
  const verdict = verdictOf(findings);
  const blocking = findings.filter((f) => f.severity === 'blocking');
  const minor = findings.filter((f) => f.severity === 'minor');
  const item = (f) => {
    const at = f.file ? ` (\`${line(f.file, 200).replace(/`/g, '')}${Number.isSafeInteger(f.line) && f.line > 0 ? `:${f.line}` : ''}\`)` : '';
    return `- **${line(f.title, 160)}**${at}\n  ${plain(f.detail, 1200).replace(/\n+/g, '\n  ')}`;
  };
  const headline = verdict === 'pass'
    ? 'Nothing here should stop this from merging.'
    : `${blocking.length} ${blocking.length === 1 ? 'thing needs' : 'things need'} fixing${merged ? ', and this has already merged' : ''}.`;
  return [
    `**${headline}** ${plain(summary, 1200)}`,
    ...(blocking.length ? ['', '### Needs fixing', '', ...blocking.map(item)] : []),
    ...(minor.length ? ['', '### Smaller things', '', ...minor.map(item)] : []),
    '',
    `Reviewed at ${head.slice(0, 8)}. ${merged ? '' : verdict === 'pass' ? 'It merges once its checks pass.' : 'The merge waits up to 30 minutes for a fix.'}`.trimEnd(),
    '',
    reviewMarker({ head, patch, verdict }),
  ].join('\n');
}

const WHAT = {
  ci: 'the failing checks',
  conflict: 'the conflict with main',
  review: 'what the review found',
};
export const startedBody = ({ kind, head }) => `Fixing ${WHAT[kind]} at ${head.slice(0, 8)}.\n\n${startedMarker(head)}`;
export const pushedBody = ({ kind, sha }) => `Pushed ${sha.slice(0, 8)} to fix ${WHAT[kind]}. The checks run again on it.`;
export const stuckBody = ({ kind, head }) => `Could not fix ${WHAT[kind]} at ${head.slice(0, 8)}, so this needs a person. A new push starts it again.\n\n<!-- queue-repair:${NEEDS_HUMAN}:${head} -->`;

/* ---------------------------------------------------------------- plumbing */

const env = process.env;
const REPO = env.GITHUB_REPOSITORY || 'nekko-labs/nekko-agent';

function run(cmd, args, { input, allowFail = false, token = env.GH_TOKEN } = {}) {
  try {
    return execFileSync(cmd, args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, GH_TOKEN: token, GH_REPO: REPO }, maxBuffer: 64 << 20 }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(e.stderr || e.message).toString().slice(0, 500)}`);
  }
}
const gh = (args, opts) => run('gh', args, opts);
const git = (args, opts) => run('git', args, opts);
const api = (method, route, body, opts) => {
  const out = gh(['api', '--method', method, `repos/${REPO}/${route}`, ...(body ? ['--input', '-'] : [])], { ...(body ? { input: JSON.stringify(body) } : {}), ...opts });
  return out ? JSON.parse(out) : null;
};
const comment = (pr, body) => api('POST', `issues/${pr}/comments`, { body });

/**
 * Workflow files the staged commit changes, apart from versions main already
 * has (merging main in brings those along). `git` is passed in for the tests.
 */
export function changedWorkflows({ head, sha, mainRef = 'origin/main', git: g = git }) {
  const files = g(['diff', '--name-only', '--no-renames', head, sha, '--', '.github/workflows']).split('\n').filter(Boolean);
  if (!files.length) return [];
  const merged = g(['merge-base', mainRef, sha]);
  const blob = (at, file) => g(['ls-tree', at, '--', file]);
  return files.filter((f) => blob(sha, f) !== blob(merged, f));
}

/** Fetches the staged commit and checks it is the announced one, on top of `head`. */
function stagedCommit({ pr, head, sha }) {
  git(['fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+${stagingRef(pr)}:refs/nekko-fix/staged`, head]);
  if (git(['rev-parse', 'refs/nekko-fix/staged']) !== sha) throw new Error('The staged commit is not the announced one');
  if (git(['merge-base', '--is-ancestor', head, sha], { allowFail: true }) === null) throw new Error('The staged commit does not build on the PR head');
  const workflows = changedWorkflows({ head, sha });
  if (workflows.length) throw new Error(`The staged commit changes ${workflows.join(', ')}`);
}

const dropStaged = (pr) => api('DELETE', `git/${stagingRef(pr)}`, null, { allowFail: true });

function stuck(p) {
  gh(['label', 'create', NEEDS_HUMAN, '--color', 'D93F0B'], { allowFail: true, token: env.LABEL_TOKEN });
  api('POST', `issues/${p.pr}/labels`, { labels: [NEEDS_HUMAN] }, { token: env.LABEL_TOKEN });
  comment(p.pr, stuckBody(p));
}

export function main() {
  const p = parsePayload(env.PAYLOAD);
  const pr = api('GET', `pulls/${p.pr}`);
  if (pr.base.ref !== 'main' || pr.head.repo?.full_name !== REPO) throw new Error('Only PRs into main from this repository');
  const open = pr.state === 'open';
  const merged = Boolean(pr.merged_at);
  if (p.action === 'follow-up') {
    if (!merged) return console.log(`#${p.pr} has not merged; nothing to follow up.`);
    stagedCommit(p);
    if (git(['merge-base', '--is-ancestor', p.head, 'origin/main'], { allowFail: true }) === null) throw new Error('A follow-up must start from main');
    if (pr.head.ref.startsWith(LAST_FOLLOW_UP)) throw new Error('This was already the last follow-up');
    const branch = followUpBranch(p.pr, pr.head.ref);
    api('POST', 'git/refs', { ref: `refs/heads/${branch}`, sha: p.sha });
    const body = `The review of #${p.pr} came after it merged and found something to fix. The findings are in that review. This gets the same checks, review and repairs as any other PR, and merges when they pass.\n\n## Unfinished work / release blockers\n\n- None known.`;
    const made = api('POST', 'pulls', { title: `Review follow-up: fix what the review of #${p.pr} found`, head: branch, base: 'main', body });
    comment(p.pr, `Opened #${made.number} with a fix for what the review found.`);
    dropStaged(p.pr);
    return console.log(`#${p.pr}: opened #${made.number}.`);
  }
  if (pr.head.sha !== p.head) return console.log(`#${p.pr} moved past ${p.head.slice(0, 8)}; nothing published.`);
  if (p.action === 'review') {
    if (!open && !merged) return console.log(`#${p.pr} was closed; nothing published.`);
    const before = botReviews(JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${REPO}/pulls/${p.pr}/reviews?per_page=100`])).flat());
    if (before.some((r) => r.head === p.head)) return console.log(`#${p.pr} already has a review at this head.`);
    api('POST', `pulls/${p.pr}/reviews`, { commit_id: p.head, event: 'COMMENT', body: reviewBody({ ...p, merged }) });
    return console.log(`#${p.pr}: posted the review.`);
  }
  if (!open) return console.log(`#${p.pr} is not open; nothing published.`);
  if (p.action === 'started') return comment(p.pr, startedBody(p));
  if (p.action === 'stuck') return stuck(p);
  try {
    stagedCommit(p);
    // Not a force push: GitHub refuses it if the branch moved since the check above.
    api('PATCH', `git/refs/heads/${pr.head.ref}`, { sha: p.sha, force: false });
  } catch (e) {
    console.log(`::warning::#${p.pr}: ${e.message}`);
    stuck(p);
    return;
  } finally {
    dropStaged(p.pr);
  }
  comment(p.pr, pushedBody(p));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
