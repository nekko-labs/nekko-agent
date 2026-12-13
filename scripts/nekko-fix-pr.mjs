#!/usr/bin/env node
/**
 * Fix PR: the machine side of queue repair's hand-off (decision 0130).
 *
 * queue-repair.yml hands a PR it cannot fix by rule (a code conflict, or `gate`
 * still red after the sweeper's re-run) to Nekko Agent: a public status notice with a
 * `<!-- queue-repair:agent-<kind>:<head> -->` marker, and the `needs-agent`
 * label. This runs on a machine with Nekko Agent and picks those PRs up:
 *
 *   1. claims the PR at its head (a `nekko-fix:started` marker) and takes the
 *      label off, so a second pass or a second machine leaves it alone;
 *   2. checks the head out detached in a throwaway worktree;
 *   3. builds the prompt locally and runs one Nekko chat with it, on the configured
 *      provider and model (default Claude Code with Sonnet 5.5);
 *   4. pushes the commits it made to the PR's branch (a plain push: if the
 *      branch moved meanwhile, the push is refused and nothing is lost), or,
 *      when it made none, labels the PR `needs-human`. Replies stay in the chat.
 *
 * Fork PRs and drafts are never touched. Until Cloud's token broker exists
 * (decision 0130, phase 3), pushes and comments go out as whoever owns GH_TOKEN
 * and this machine's git credentials.
 *
 *   hypergate run --agent claude-code --with github-personal-access-token -- node scripts/nekko-fix-pr.mjs
 *   PR=123 node scripts/nekko-fix-pr.mjs          # one PR
 *   node scripts/nekko-fix-pr.mjs --dry-run       # claim, run and push nothing
 *
 * Env: GH_TOKEN (reads, comments, labels), GITHUB_REPOSITORY (default
 * nekko-labs/nekko-agent), NEKKO_FIX_PROVIDER (a provider id, or a kind such as
 * claude-code that resolves to the first enabled provider of that kind; default
 * claude-code),
 * NEKKO_FIX_MODEL (default claude-sonnet-5-5), NEKKO_AGENT_BIN (default the
 * checkout's node_modules/.bin/nekko-agent), NEKKO_FIX_TIMEOUT (seconds, 3600),
 * NEKKO_FIX_APP_SLUG (trusted App, default nekko-agent),
 * NEKKO_FIX_INSTRUCTIONS_FILE (optional private worker-side instructions).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NEEDS_AGENT = 'needs-agent';
export const NEEDS_HUMAN = 'needs-human';
const AGENT_MARKER = /(?:^|\n)<!-- queue-repair:agent-(ci|conflict):([0-9a-f]{40}) -->\s*$/;
export const startedMarker = (sha) => `<!-- nekko-fix:started:${sha} -->`;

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
};

/** Build the model input on the worker, not from GitHub comment prose. */
export function promptFor({ number, branch, head, kind, instructions }) {
  if (!Object.hasOwn(TASKS, kind)) throw new Error('Unknown repair kind');
  return [
    `You are fixing pull request #${number} (branch ${JSON.stringify(branch)}) so it can merge.`,
    `This worktree is checked out detached at ${head.slice(0, 8)}. Read AGENTS.md and the failing-checks runbook first and follow them.`,
    '',
    TASKS[kind],
    'Never weaken tests, budgets or checks to get past a failure.',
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

/** The public outcome takes no agent text, tool output or error details. */
export function repairStatus({ head, pushed }) {
  if (!/^[0-9a-f]{40}$/.test(head) || (pushed !== undefined && !/^[0-9a-f]{40}$/.test(pushed))) {
    throw new Error('Invalid repair commit');
  }
  return pushed
    ? `Nekko Agent pushed ${pushed.slice(0, 8)}. Check the CI results for this commit.`
    : `Nekko Agent did not complete the repair at ${head.slice(0, 8)}. This PR needs a person.\n\n<!-- queue-repair:${NEEDS_HUMAN}:${head} -->`;
}

/* ---------------------------------------------------------------- plumbing */

const env = process.env;
const REPO = env.GITHUB_REPOSITORY || 'nekko-labs/nekko-agent';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(cmd, args, { cwd = ROOT, input, allowFail = false, timeout } = {}) {
  try {
    return execFileSync(cmd, args, { cwd, input, timeout, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, GH_REPO: REPO }, maxBuffer: 64 << 20 }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(e.stderr || e.message).toString().slice(0, 500)}`);
  }
}
const gh = (args, opts) => run('gh', args, opts);
const git = (args, opts) => run('git', args, opts);

/** The providers in this machine's Nekko settings (ids, kinds and whether enabled; never keys). */
function configuredProviders() {
  const home = os.homedir();
  const roots = [env.NEKKO_DATA_DIR, path.join(home, '.nekko'), path.join(home, '.nekko-agent')].filter(Boolean);
  for (const root of roots) {
    for (const file of [path.join(root, 'nekko-agent', 'settings.json'), path.join(root, 'settings.json')]) {
      try {
        const list = JSON.parse(fs.readFileSync(file, 'utf8')).providers;
        if (Array.isArray(list)) return list.map(({ id, kind, enabled }) => ({ id, kind, enabled }));
      } catch {
        // not this one
      }
    }
  }
  return [];
}

function nekkoBin() {
  if (env.NEKKO_AGENT_BIN) return env.NEKKO_AGENT_BIN;
  const local = path.join(ROOT, 'node_modules', '.bin', 'nekko-agent');
  return fs.existsSync(local) ? local : 'nekko-agent';
}

function candidates() {
  const fields = 'number,state,baseRefName,isDraft,isCrossRepository,headRefName,headRefOid,labels';
  const prs = env.PR
    ? [JSON.parse(gh(['pr', 'view', env.PR, '--json', fields]))]
    : JSON.parse(gh(['pr', 'list', '--state', 'open', '--base', 'main', '--label', NEEDS_AGENT, '--limit', '50', '--json', fields]));
  return prs.filter((p) => p.state === 'OPEN' && p.baseRefName === 'main' && !p.isDraft && !p.isCrossRepository
    && p.labels.some((l) => l.name === NEEDS_AGENT) && !p.labels.some((l) => l.name === 'hold'));
}

function comments(number) {
  return JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${REPO}/issues/${number}/comments?per_page=100`])).flat();
}

function comment(number, body, dryRun) {
  if (dryRun) return console.log(`  [dry-run] would comment on #${number}:\n${body.replace(/^/gm, '    ')}`);
  gh(['pr', 'comment', String(number), '--body-file', '-'], { input: body });
}

function label(number, { add, remove }, dryRun) {
  if (dryRun) return;
  if (add) gh(['label', 'create', add, '--color', add === NEEDS_HUMAN ? 'D93F0B' : '5319E7'], { allowFail: true });
  gh(['pr', 'edit', String(number), ...(add ? ['--add-label', add] : []), ...(remove ? ['--remove-label', remove] : [])], { allowFail: true });
}

/** One chat in `dir`. Return a status only; the reply stays in the chat. */
function runAgent(dir, prompt) {
  const bin = nekkoBin();
  const provider = resolveProvider(env.NEKKO_FIX_PROVIDER || 'claude-code', configuredProviders());
  if (!provider) return { ok: false, why: 'no matching enabled Nekko provider' };
  // `workspace add` answers with every workspace; ours is the one at `dir`.
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const list = [JSON.parse(run(bin, ['workspace', 'add', dir, '--json']))].flat();
  const workspaceId = list.find((w) => w?.path && real(w.path) === real(dir))?.id;
  if (!workspaceId) return { ok: false, why: 'Nekko did not register the worktree as a workspace' };
  let scratch;
  try {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fix-'));
    const promptFile = path.join(scratch, 'prompt.md');
    fs.writeFileSync(promptFile, prompt, { mode: 0o600 });
    const timeout = Number(env.NEKKO_FIX_TIMEOUT || 3600);
    const out = run(bin, [
      'chat', '--new', '--workspace', workspaceId,
      '--provider', provider,
      '--model', env.NEKKO_FIX_MODEL || 'claude-sonnet-5-5',
      '--approve', 'yolo', '--file', promptFile, '--timeout', String(timeout), '--quiet', '--json',
    ], { cwd: dir, timeout: (timeout + 120) * 1000, allowFail: true });
    if (out == null) return { ok: false, why: 'the Nekko chat failed or timed out' };
    return { ok: true };
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    if (workspaceId) run(bin, ['workspace', 'remove', workspaceId], { allowFail: true });
  }
}

function fixOne(pr, { dryRun }) {
  const head = pr.headRefOid;
  const pick = pickHandoff(comments(pr.number), head, env.NEKKO_FIX_APP_SLUG || 'nekko-agent');
  if (pick.skip) {
    console.log(`#${pr.number}: ${pick.skip}.`);
    return;
  }
  if (dryRun) return console.log(`#${pr.number}: [dry-run] would repair (${pick.kind}) at ${head.slice(0, 8)}.`);
  let instructions;
  if (env.NEKKO_FIX_INSTRUCTIONS_FILE) {
    try {
      instructions = fs.readFileSync(env.NEKKO_FIX_INSTRUCTIONS_FILE, 'utf8');
    } catch {
      throw new Error('Cannot read private repair instructions; no repair started');
    }
  }
  console.log(`#${pr.number}: fixing (${pick.kind}) at ${head.slice(0, 8)}.`);
  comment(pr.number, `Nekko Agent is on it (${pick.kind}) at ${head.slice(0, 8)}. ${startedMarker(head)}`, dryRun);
  label(pr.number, { remove: NEEDS_AGENT }, dryRun);

  git(['fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main',
    `+refs/heads/${pr.headRefName}:refs/remotes/nekko-fix/${pr.number}`]);
  if (git(['rev-parse', `refs/remotes/nekko-fix/${pr.number}`]) !== head) return console.log(`#${pr.number}: the branch moved; next pass.`);
  const dir = path.join(ROOT, '.worktrees', `nekko-fix-${pr.number}`);
  git(['worktree', 'remove', '--force', dir], { allowFail: true });
  git(['worktree', 'add', '-q', '--detach', dir, head]);
  try {
    const result = runAgent(dir, promptFor({ number: pr.number, branch: pr.headRefName, head, kind: pick.kind, instructions }));
    const after = git(['rev-parse', 'HEAD'], { cwd: dir });
    const dirty = git(['status', '--porcelain'], { cwd: dir });
    if (result.ok && after !== head && !dirty) {
      git(['push', '-q', 'origin', `HEAD:refs/heads/${pr.headRefName}`], { cwd: dir });
      comment(pr.number, repairStatus({ head, pushed: after }), dryRun);
      console.log(`#${pr.number}: pushed ${after.slice(0, 8)}.`);
    } else {
      const why = !result.ok ? result.why : dirty ? 'it left uncommitted changes' : 'it committed nothing';
      comment(pr.number, repairStatus({ head }), dryRun);
      label(pr.number, { add: NEEDS_HUMAN }, dryRun);
      console.log(`#${pr.number}: not fixed (${why}).`);
    }
  } finally {
    git(['worktree', 'remove', '--force', dir], { allowFail: true });
  }
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  for (const pr of candidates()) {
    try {
      fixOne(pr, { dryRun });
    } catch (e) {
      console.log(`#${pr.number}: ${e.message}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
