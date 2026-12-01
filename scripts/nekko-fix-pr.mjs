#!/usr/bin/env node
/**
 * Fix PR: the machine side of queue repair's hand-off (decision 0130).
 *
 * queue-repair.yml hands a PR it cannot fix by rule (a code conflict, or `gate`
 * still red after the sweeper's re-run) to Nekko Agent: a brief comment with a
 * `<!-- queue-repair:agent-<kind>:<head> -->` marker, and the `needs-agent`
 * label. This runs on a machine with Nekko Agent and picks those PRs up:
 *
 *   1. claims the PR at its head (a `nekko-fix:started` marker) and takes the
 *      label off, so a second pass or a second machine leaves it alone;
 *   2. checks the head out detached in a throwaway worktree;
 *   3. runs one Nekko chat in that worktree with the brief, on the configured
 *      provider and model (default Claude Code with Sonnet 5.5);
 *   4. pushes the commits it made to the PR's branch (a plain push: if the
 *      branch moved meanwhile, the push is refused and nothing is lost), or,
 *      when it made none, labels the PR `needs-human` with the agent's answer.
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
 * checkout's node_modules/.bin/nekko-agent), NEKKO_FIX_TIMEOUT (seconds, 3600).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NEEDS_AGENT = 'needs-agent';
export const NEEDS_HUMAN = 'needs-human';
const AGENT_MARKER = /<!-- queue-repair:agent-([\w-]+):([0-9a-f]{7,40}) -->/;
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

/**
 * The hand-off for this head, or why there is none.
 *   comments: [{ body, createdAt }], oldest first.
 * Returns { brief, kind } | { skip }.
 */
export function pickBrief(comments, head) {
  if (comments.some((c) => (c.body ?? '').includes(startedMarker(head)))) return { skip: 'already taken at this head' };
  const asked = [...comments].reverse().find((c) => {
    const m = (c.body ?? '').match(AGENT_MARKER);
    return m && head.startsWith(m[2]);
  });
  if (!asked) return { skip: 'no hand-off at this head (the branch moved since)' };
  const kind = asked.body.match(AGENT_MARKER)[1];
  return { kind, brief: asked.body.replace(AGENT_MARKER, '').trim() };
}

/** What the agent is told, around queue repair's brief. */
export function promptFor({ number, branch, head, brief }) {
  return [
    `You are fixing pull request #${number} (branch \`${branch}\`) so it can merge.`,
    `The working folder is a git worktree checked out detached at the PR head ${head.slice(0, 8)}. Read AGENTS.md first and follow it.`,
    '',
    'The request from queue repair:',
    '',
    brief.replace(/^Nekko: /, ''),
    '',
    'When you are done:',
    '- Commit your work in this worktree (merge commits are fine; never rebase or rewrite history).',
    '- Do not push, do not open a PR, and do not edit `.github/workflows/`: the caller pushes your commits.',
    '- If you cannot fix it, or it needs a product decision, commit nothing and say why in one short paragraph.',
    '- End with a two or three line summary of what you changed and how you checked it.',
  ].join('\n');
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
  const fields = 'number,isDraft,isCrossRepository,headRefName,headRefOid,labels';
  const prs = env.PR
    ? [JSON.parse(gh(['pr', 'view', env.PR, '--json', fields]))]
    : JSON.parse(gh(['pr', 'list', '--state', 'open', '--base', 'main', '--label', NEEDS_AGENT, '--limit', '50', '--json', fields]));
  return prs.filter((p) => !p.isDraft && !p.isCrossRepository && p.labels.some((l) => l.name === NEEDS_AGENT));
}

function comments(number) {
  return JSON.parse(gh(['pr', 'view', String(number), '--json', 'comments', '--jq', '[.comments[] | {body, createdAt}]']));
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

/** One chat in `dir`; returns the agent's final text (or the failure). */
function runAgent(dir, prompt) {
  const bin = nekkoBin();
  const provider = resolveProvider(env.NEKKO_FIX_PROVIDER || 'claude-code', configuredProviders());
  if (!provider) return { ok: false, text: `no enabled Nekko provider matches ${env.NEKKO_FIX_PROVIDER || 'claude-code'}` };
  // `workspace add` answers with every workspace; ours is the one at `dir`.
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const list = [JSON.parse(run(bin, ['workspace', 'add', dir, '--json']))].flat();
  const workspaceId = list.find((w) => w?.path && real(w.path) === real(dir))?.id;
  if (!workspaceId) return { ok: false, text: 'Nekko did not register the worktree as a workspace' };
  const promptFile = path.join(os.tmpdir(), `nekko-fix-${process.pid}.md`);
  fs.writeFileSync(promptFile, prompt);
  try {
    const timeout = Number(env.NEKKO_FIX_TIMEOUT || 3600);
    const out = run(bin, [
      'chat', '--new', '--workspace', workspaceId,
      '--provider', provider,
      '--model', env.NEKKO_FIX_MODEL || 'claude-sonnet-5-5',
      '--approve', 'yolo', '--file', promptFile, '--timeout', String(timeout), '--quiet', '--json',
    ], { cwd: dir, timeout: (timeout + 120) * 1000, allowFail: true });
    if (out == null) return { ok: false, text: 'the Nekko chat failed or timed out' };
    const parsed = JSON.parse(out);
    return { ok: true, text: String(parsed.text ?? parsed.reply ?? parsed.result ?? '').trim() };
  } finally {
    fs.rmSync(promptFile, { force: true });
    if (workspaceId) run(bin, ['workspace', 'remove', workspaceId], { allowFail: true });
  }
}

function fixOne(pr, { dryRun }) {
  const head = pr.headRefOid;
  const pick = pickBrief(comments(pr.number), head);
  if (pick.skip) {
    console.log(`#${pr.number}: ${pick.skip}.`);
    if (pick.skip.startsWith('no hand-off')) label(pr.number, { remove: NEEDS_AGENT }, dryRun);
    return;
  }
  console.log(`#${pr.number}: fixing (${pick.kind}) at ${head.slice(0, 8)}.`);
  comment(pr.number, `Nekko Agent is on it (${pick.kind}) at ${head.slice(0, 8)}. ${startedMarker(head)}`, dryRun);
  label(pr.number, { remove: NEEDS_AGENT }, dryRun);

  git(['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${pr.headRefName}:refs/remotes/nekko-fix/${pr.number}`]);
  if (git(['rev-parse', `refs/remotes/nekko-fix/${pr.number}`]) !== head) return console.log(`#${pr.number}: the branch moved; next pass.`);
  const dir = path.join(ROOT, '.worktrees', `nekko-fix-${pr.number}`);
  git(['worktree', 'remove', '--force', dir], { allowFail: true });
  git(['worktree', 'add', '-q', '--detach', dir, head]);
  try {
    const result = runAgent(dir, promptFor({ number: pr.number, branch: pr.headRefName, head, brief: pick.brief }));
    const after = git(['rev-parse', 'HEAD'], { cwd: dir });
    const dirty = git(['status', '--porcelain'], { cwd: dir });
    const summary = result.text.slice(-3000) || '(no reply)';
    if (result.ok && after !== head && !dirty) {
      if (dryRun) return console.log(`#${pr.number}: [dry-run] would push ${after.slice(0, 8)}.`);
      git(['push', '-q', 'origin', `HEAD:refs/heads/${pr.headRefName}`], { cwd: dir });
      comment(pr.number, `Nekko Agent pushed ${after.slice(0, 8)}:\n\n${summary}`, dryRun);
      console.log(`#${pr.number}: pushed ${after.slice(0, 8)}.`);
    } else {
      const why = !result.ok ? result.text : dirty ? 'it left uncommitted changes' : 'it committed nothing';
      comment(pr.number, `Nekko Agent could not fix this at ${head.slice(0, 8)} (${why}). A person has to look:\n\n${summary}\n\n<!-- queue-repair:${NEEDS_HUMAN}:${head} -->`, dryRun);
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
