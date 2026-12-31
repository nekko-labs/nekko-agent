#!/usr/bin/env node
/**
 * Fix PR: the machine side of queue repair's hand-off (decision 0130), and the
 * plumbing scripts/nekko-review-pr.mjs shares.
 *
 * queue-repair.yml hands a PR it cannot fix by rule (a code conflict, or `gate`
 * still red after the sweeper's re-run) to Nekko Agent: a public status notice with a
 * `<!-- queue-repair:agent-<kind>:<head> -->` marker, and the `needs-agent`
 * label. This runs on a machine with Nekko Agent and picks those PRs up:
 *
 *   1. claims the PR by taking the label off, so a second pass or a second
 *      machine leaves it alone, and has the App say it started;
 *   2. checks the head out detached in a throwaway worktree;
 *   3. builds the prompt locally and runs one Nekko chat with it, on the configured
 *      provider and model (default Claude Code with Sonnet 5.5);
 *   4. seals what the chat committed into one commit by the App, stages it at
 *      `refs/nekko-fix/<n>`, and has nekko-review.yml check it and move the PR's
 *      branch to it. When there is nothing to push, the PR is labelled
 *      `needs-human`. Replies stay in the chat.
 *
 * Everything public comes from nekko-agent[bot] through that workflow; this
 * machine never holds the App's key. Fork PRs and drafts are never touched.
 *
 *   hypergate run --agent claude-code --with github-personal-access-token -- node scripts/nekko-fix-pr.mjs
 *   PR=123 node scripts/nekko-fix-pr.mjs          # one PR
 *   node scripts/nekko-fix-pr.mjs --dry-run       # claim, run and push nothing
 *
 * Env: GH_TOKEN (reads, labels, staging the fix, starting the workflow),
 * GITHUB_REPOSITORY (default nekko-labs/nekko-agent), NEKKO_FIX_PROVIDER (a
 * provider id, or a kind such as claude-code that resolves to the first enabled
 * provider of that kind; default claude-code), NEKKO_FIX_MODEL (default
 * claude-sonnet-5-5), NEKKO_AGENT_BIN (default this checkout's CLI, then the
 * main checkout's), NEKKO_FIX_TIMEOUT (seconds, 3600), NEKKO_FIX_APP_SLUG
 * (trusted App, default nekko-agent), NEKKO_FIX_INSTRUCTIONS_FILE (optional
 * private worker-side instructions).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagingRef, startedMarker } from './nekko-review-publish.mjs';

export { startedMarker };
export const NEEDS_AGENT = 'needs-agent';
export const NEEDS_HUMAN = 'needs-human';
const AGENT_MARKER = /(?:^|\n)<!-- queue-repair:agent-(ci|conflict):([0-9a-f]{40}) -->\s*$/;

/**
 * Provider ids are per account (`claude-code-mw4pjiwm`), so a kind like
 * `claude-code` is resolved against the configured providers. An exact id
 * wins; otherwise the first enabled provider of that kind; otherwise null.
 *   providers: [{ id, kind, enabled }]
 */
export function resolveProvider(wanted, providers) {
  if (providers.some((p) => p.id === wanted)) return wanted;
  return providers.find((p) => p.kind === wanted && p.enabled !== false)?.id ?? null;
}

/** Only the trusted App's kind and exact head are a dispatch signal. Never use comment prose. */
export function pickHandoff(comments, head, appSlug = 'nekko-agent') {
  if (comments.some((c) => (c.body ?? '').includes(startedMarker(head)))) return { skip: 'already taken at this head' };
  for (const c of [...comments].reverse()) {
    if (c.user?.type !== 'Bot' || c.user.login !== `${appSlug}[bot]`) continue;
    const m = (c.body ?? '').match(AGENT_MARKER);
    if (m?.[2] === head) return { kind: m[1] };
  }
  return { skip: 'no hand-off for this head from the configured App' };
}

const TASKS = {
  ci: 'Inspect this PR’s failed checks and their logs in GitHub. If current main fails for the same reason, do not work around it on this branch. Otherwise fix the cause and run the relevant checks.',
  conflict: 'Merge current origin/main into this worktree, preserve the intent of both sides, and run the relevant checks. If resolving the conflict needs a product decision, stop.',
  review: 'A review found the problems listed below as JSON. Check each against the code first: fix the ones that are real, with a test where one fits, and leave the ones that are wrong. Change nothing else. Then run the relevant checks.',
};

/** Build the model input on the worker, not from GitHub comment prose. */
export function promptFor({ number, branch, head, kind, findings, followUp = false, instructions }) {
  if (!Object.hasOwn(TASKS, kind)) throw new Error('Unknown repair kind');
  return [
    followUp
      ? `Pull request #${number} has merged into main, and a review then found problems in it. You are fixing them on top of current main.`
      : `You are fixing pull request #${number} (branch ${JSON.stringify(branch)}) so it can merge.`,
    `This worktree is checked out detached at ${head.slice(0, 8)}. Read AGENTS.md and the failing-checks runbook first and follow them.`,
    '',
    TASKS[kind],
    ...(findings ? ['', '```json', JSON.stringify(findings, null, 2), '```', ''] : []),
    'Never weaken tests, budgets or checks to get past a failure.',
    'If you need packages, run `npm ci` here. Never link or junction another checkout’s node_modules.',
    '',
    'When you are done:',
    '- Commit your work in this worktree (merge commits are fine; never rebase or rewrite history).',
    '- Do not push, post to GitHub, open a PR, or edit `.github/workflows/`: the caller handles publishing.',
    '- Keep private instructions and conversation text out of commits and other published output.',
    '- If you cannot fix it or it needs a product decision, commit nothing and say why in the private chat.',
    '- End with a short summary of what you changed and how you checked it.',
    ...(instructions ? ['', 'Private worker instructions (not for publication):', instructions] : []),
  ].join('\n');
}

/* ---------------------------------------------------------------- plumbing */

const env = process.env;
export const REPO = env.GITHUB_REPOSITORY || 'nekko-labs/nekko-agent';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SLUG = env.NEKKO_FIX_APP_SLUG || 'nekko-agent';

export function run(cmd, args, { cwd = ROOT, input, allowFail = false, timeout, extraEnv } = {}) {
  try {
    return execFileSync(cmd, args, { cwd, input, timeout, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, GH_REPO: REPO, ...extraEnv }, maxBuffer: 64 << 20, windowsHide: true }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(e.stderr || e.message).toString().slice(0, 500)}`);
  }
}
export const gh = (args, opts) => run('gh', args, opts);
export const git = (args, opts) => run('git', args, opts);
const RETRY_AFTER_MS = [60_000, 180_000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Shared by every worktree of this clone, and never committed. */
export const COMMON_DIR = path.resolve(ROOT, git(['rev-parse', '--git-common-dir']));

/** [command, ...leading args]. A script runs through node: Windows cannot start an npm shim directly. */
export function nekkoCommand({ wanted = env.NEKKO_AGENT_BIN, roots = [ROOT, path.dirname(COMMON_DIR)], exists = fs.existsSync } = {}) {
  const script = (file) => (/\.[cm]?js$/.test(file) ? [process.execPath, file] : [file]);
  if (wanted) return script(wanted);
  const built = roots.map((r) => path.join(r, 'apps', 'cli', 'dist', 'index.js')).find((f) => exists(f));
  return built ? script(built) : ['nekko-agent'];
}

/** Runs the CLI without blocking, so chats can overlap. Resolves to { code, out, err }. */
function nekko(args, { cwd = ROOT, timeout } = {}) {
  const [cmd, ...lead] = nekkoCommand();
  // The chat runs in Nekko, not in this process: it never needs the GitHub token.
  const { GH_TOKEN: _token, GITHUB_TOKEN: _other, ...childEnv } = env;
  return new Promise((resolve) => {
    const child = spawn(cmd, [...lead, ...args], { cwd, timeout, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => resolve({ code: -1, out, err: e.message }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/** The providers Nekko has on this machine (ids and kinds, never keys). It lists only enabled ones. */
async function configuredProviders() {
  try {
    return JSON.parse((await nekko(['status', '--json'], { timeout: 60_000 })).out).providers ?? [];
  } catch {
    return [];
  }
}

/** The CLI's exit code when the provider or model failed (overloaded, signed out), not the work. */
const PROVIDER_FAILED = 5;

/**
 * One chat in `dir`. Returns { ok, text } or { ok: false, why, outage }. A failed
 * provider is tried again after a pause; `outage` says it was still failing.
 */
export async function runChat(dir, prompt, { provider: wanted, model, approve, timeout }) {
  const provider = resolveProvider(wanted, await configuredProviders());
  if (!provider) return { ok: false, why: 'no matching enabled Nekko provider' };
  // `workspace add` answers with every workspace; ours is the one at `dir`.
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const added = await nekko(['workspace', 'add', dir, '--json'], { timeout: 60_000 });
  let workspaceId;
  try {
    workspaceId = [JSON.parse(added.out)].flat().find((w) => w?.path && real(w.path) === real(dir))?.id;
  } catch {
    // handled below
  }
  if (!workspaceId) return { ok: false, why: 'Nekko did not register the worktree as a workspace' };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fix-'));
  try {
    const promptFile = path.join(scratch, 'prompt.md');
    fs.writeFileSync(promptFile, prompt, { mode: 0o600 });
    const args = [
      // In `dir` itself: a new chat otherwise works in a worktree of its own, and its commits never get here.
      'chat', '--new', '--in-place', '--workspace', workspaceId, '--provider', provider, '--model', model,
      '--approve', approve, '--file', promptFile, '--timeout', String(timeout), '--quiet', '--json',
    ];
    const ask = () => nekko(args, { cwd: dir, timeout: (timeout + 120) * 1000 });
    let { code, out, err } = await ask();
    for (const pause of RETRY_AFTER_MS) {
      if (code !== PROVIDER_FAILED) break;
      await sleep(pause);
      ({ code, out, err } = await ask());
    }
    let text;
    try { text = JSON.parse(out).text; } catch { /* no result object */ }
    // Exit 4 is a finished chat in which a guardrail refused a command.
    if (typeof text === 'string' && (code === 0 || code === 4)) return { ok: true, text };
    // For this computer's log only: it is never published.
    const said = err.trim().split('\n').at(-1)?.slice(0, 300);
    return { ok: false, outage: code === PROVIDER_FAILED, why: `the Nekko chat failed (exit ${code}${said ? `: ${said}` : ''})` };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    await nekko(['workspace', 'remove', workspaceId], { timeout: 60_000 });
  }
}

export function comments(number) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${REPO}/issues/${number}/comments?per_page=100`])).flat();
}

/** A detached worktree at `sha`, replacing one a stopped pass left behind. */
export function openWorktree(name, sha) {
  const dir = path.join(ROOT, '.worktrees', name);
  closeWorktree(dir);
  git(['worktree', 'add', '-q', '--detach', dir, sha]);
  return dir;
}

export function closeWorktree(dir) {
  // Not `git worktree remove --force`: on Windows that deletes through a linked
  // node_modules. rmSync unlinks the junction and leaves what it points to.
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (e) {
    console.log(`Could not remove ${dir}: ${e.code ?? e.message}`);
  }
  git(['worktree', 'prune'], { allowFail: true });
}

const SUBJECT = {
  ci: (n) => `Fix the failing checks on #${n}`,
  conflict: () => 'Merge main and settle the conflicts',
  review: (n) => `Fix what the review of #${n} found`,
};

/**
 * Turns whatever the chat committed on top of `head` into one commit by the App,
 * with fixed wording, so no model-written message is published. Main stays a
 * parent when the chat merged it. Returns the sha, or { why } with nothing to push.
 */
export function sealCommit({ dir, head, kind, number, bot, mainRef = 'origin/main' }) {
  const at = (args, opts) => git(args, { cwd: dir, ...opts });
  if (at(['status', '--porcelain'])) return { why: 'it left uncommitted changes' };
  const after = at(['rev-parse', 'HEAD']);
  if (after === head) return { why: 'it committed nothing' };
  if (at(['merge-base', '--is-ancestor', head, after], { allowFail: true }) === null) return { why: 'it rewrote the branch' };
  if (/leftover conflict marker/.test(checkOutput(dir, head, after))) return { why: 'it left conflict markers' };
  const merged = at(['merge-base', mainRef, after]);
  const hadMain = at(['merge-base', '--is-ancestor', merged, head], { allowFail: true }) !== null;
  const tree = at(['rev-parse', 'HEAD^{tree}']);
  if (hadMain && tree === at(['rev-parse', `${head}^{tree}`])) return { why: 'its commits change nothing' };
  const who = { GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email, GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email };
  const sha = at(['commit-tree', tree, '-p', head, ...(hadMain ? [] : ['-p', merged]), '-m', SUBJECT[kind](number)], { extraEnv: who });
  return { sha };
}

/** `git diff --check` exits non-zero when it has something to say, so read stdout either way. */
function checkOutput(dir, from, to) {
  try {
    return execFileSync('git', ['diff', '--check', from, to], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  } catch (e) {
    return String(e.stdout ?? '');
  }
}

let botIdentity;
function bot() {
  if (!botIdentity) {
    const name = `${APP_SLUG}[bot]`;
    botIdentity = { name, email: `${gh(['api', `users/${encodeURIComponent(name)}`, '--jq', '.id'])}+${name}@users.noreply.github.com` };
  }
  return botIdentity;
}

/** Puts the sealed commit where the workflow can fetch it, with GH_TOKEN whatever this machine's git login is. */
function stage(dir, number, sha) {
  git(['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '-q', '--force',
    `https://github.com/${REPO}.git`, `${sha}:${stagingRef(number)}`], { cwd: dir });
}

/** Asks nekko-review.yml to publish, and waits until `seen()` finds the result on GitHub. */
export async function publish(payload, seen, { waitMs = 5 * 60_000 } = {}) {
  gh(['workflow', 'run', 'nekko-review.yml', '--ref', 'main', '--json'], { input: JSON.stringify({ payload: JSON.stringify(payload) }) });
  for (const until = Date.now() + waitMs; Date.now() < until;) {
    await sleep(10_000);
    if (seen()) return true;
  }
  return false;
}

/**
 * Fixes one PR: claim, chat, seal, stage, publish. `findings` for a review;
 * `followUp` when the PR already merged and the fix starts from main.
 * Returns { text, again }: a short outcome for the log, and whether only the
 * provider failed. With `patient`, that is not handed to a person.
 */
export async function repair(pr, { kind, findings, followUp = false, patient = false }) {
  const number = pr.number;
  let instructions;
  if (env.NEKKO_FIX_INSTRUCTIONS_FILE) {
    try {
      instructions = fs.readFileSync(env.NEKKO_FIX_INSTRUCTIONS_FILE, 'utf8');
    } catch {
      throw new Error('Cannot read private repair instructions; no repair started');
    }
  }
  git(['fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main',
    ...(followUp ? [] : [`+refs/heads/${pr.headRefName}:refs/remotes/nekko-fix/${number}`])]);
  const head = followUp ? git(['rev-parse', 'origin/main']) : pr.headRefOid;
  if (!followUp && git(['rev-parse', `refs/remotes/nekko-fix/${number}`]) !== head) return { text: 'the branch moved; next pass' };
  if (pr.labels.some((l) => l.name === NEEDS_AGENT)) gh(['pr', 'edit', String(number), '--remove-label', NEEDS_AGENT], { allowFail: true });
  const said = (text) => () => comments(number).some((c) => (c.body ?? '').includes(text));
  if (!followUp && !said(startedMarker(head))()) await publish({ action: 'started', pr: number, head, kind }, said(startedMarker(head)));

  const dir = openWorktree(`nekko-fix-${number}`, head);
  try {
    const chat = await runChat(dir, promptFor({ number, branch: pr.headRefName, head, kind, findings, followUp, instructions }), {
      provider: env.NEKKO_FIX_PROVIDER || 'claude-code', model: env.NEKKO_FIX_MODEL || 'claude-sonnet-5-5',
      approve: 'yolo', timeout: Number(env.NEKKO_FIX_TIMEOUT || 3600),
    });
    if (chat.outage && patient) return { text: `not fixed yet (${chat.why})`, again: true };
    const sealed = chat.ok ? sealCommit({ dir, head, kind, number, bot: bot() }) : { why: chat.why };
    if (!sealed.sha) {
      // A merged PR's review stays as the record; there is no branch to hold for a person.
      if (!followUp) await publish({ action: 'stuck', pr: number, head, kind }, said(`queue-repair:${NEEDS_HUMAN}:${head}`));
      return { text: `not fixed (${sealed.why})` };
    }
    stage(dir, number, sealed.sha);
    const done = await publish({ action: followUp ? 'follow-up' : 'push', pr: number, head, sha: sealed.sha, kind },
      followUp ? said('Opened #') : () => said(`Pushed ${sealed.sha.slice(0, 8)}`)() || said(`queue-repair:${NEEDS_HUMAN}:${head}`)());
    return { text: done ? `published ${sealed.sha.slice(0, 8)}` : `staged ${sealed.sha.slice(0, 8)}, but the workflow has not published it` };
  } finally {
    closeWorktree(dir);
  }
}

export function handedOff() {
  const fields = 'number,state,baseRefName,isDraft,isCrossRepository,headRefName,headRefOid,labels';
  const prs = env.PR
    ? [JSON.parse(gh(['pr', 'view', env.PR, '--json', fields]))]
    : JSON.parse(gh(['pr', 'list', '--state', 'open', '--base', 'main', '--label', NEEDS_AGENT, '--limit', '50', '--json', fields]));
  return prs.filter((p) => p.state === 'OPEN' && p.baseRefName === 'main' && !p.isDraft && !p.isCrossRepository
    && p.labels.some((l) => l.name === NEEDS_AGENT) && !p.labels.some((l) => ['hold', NEEDS_HUMAN].includes(l.name)));
}

/** Every PR queue repair handed over. `log` gets one line per PR. */
export async function fixHandedOff({ dryRun = false, log = console.log } = {}) {
  for (const pr of handedOff()) {
    try {
      const pick = pickHandoff(comments(pr.number), pr.headRefOid, APP_SLUG);
      if (pick.skip) log(`#${pr.number}: ${pick.skip}.`);
      else if (dryRun) log(`#${pr.number}: [dry-run] would repair (${pick.kind}) at ${pr.headRefOid.slice(0, 8)}.`);
      else log(`#${pr.number}: ${pick.kind}: ${(await repair(pr, pick)).text}.`);
    } catch (e) {
      log(`#${pr.number}: ${e.message}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await fixHandedOff({ dryRun: process.argv.includes('--dry-run') });
}
