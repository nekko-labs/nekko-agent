import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeWorktree, nekkoCommand, pickHandoff, promptFor, resolveProvider, sealCommit, startedMarker } from './nekko-fix-pr.mjs';
import { agentNotice, marker } from './queue-repair.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const PRIVATE = 'PRIVATE_WORKER_INSTRUCTIONS_123';
const LEGACY = 'DO_NOT_INJECT_LEGACY_COMMENT_TEXT';
const handoff = (sha, kind = 'ci') => ({ body: agentNotice(kind, sha), user: { login: 'nekko-agent[bot]', type: 'Bot' } });

test('the worker reads only the kind from a trusted, current-head hand-off', () => {
  assert.deepEqual(pickHandoff([handoff(HEAD)], HEAD), { kind: 'ci' });
  const legacy = { ...handoff(HEAD), body: `${LEGACY}\n\n${marker('agent-ci', HEAD)}` };
  assert.deepEqual(pickHandoff([legacy], HEAD), { kind: 'ci' });
  const prompt = promptFor({ number: 7, branch: 'feat/x', head: HEAD, ...pickHandoff([legacy], HEAD), instructions: PRIVATE });
  assert.match(prompt, new RegExp(PRIVATE));
  assert.doesNotMatch(prompt, new RegExp(LEGACY));
  assert.doesNotMatch(handoff(HEAD).body, new RegExp(PRIVATE));
});

test('stale, abbreviated, unknown and untrusted hand-offs are not acted on', () => {
  const app = handoff(HEAD).user;
  for (const comment of [handoff(OLD),
    { user: app, body: marker('agent-ci', HEAD.slice(0, 8)) },
    { user: app, body: marker('agent-unknown', HEAD) },
    { user: app, body: `${marker('agent-ci', HEAD)}\ntrailing text` },
    { body: marker('agent-ci', HEAD), user: { login: 'nekko-agent', type: 'User' } },
    { body: marker('agent-ci', HEAD), user: { login: 'another-app[bot]', type: 'Bot' } },
  ]) assert.match(pickHandoff([comment], HEAD).skip, /no hand-off/);
});

test('the newest hand-off at this head wins', () => {
  assert.deepEqual(pickHandoff([handoff(HEAD, 'conflict'), handoff(HEAD, 'ci')], HEAD), { kind: 'ci' });
});

test('a PR already claimed at this head is left alone', () => {
  assert.match(pickHandoff([handoff(HEAD), { body: startedMarker(HEAD) }], HEAD).skip, /already taken/);
  assert.deepEqual(pickHandoff([handoff(HEAD), { body: startedMarker(OLD) }], HEAD), { kind: 'ci' });
});

test('the local prompt keeps repair guardrails and leaves publishing to the caller', () => {
  const ci = promptFor({ number: 7, branch: 'feat/x', head: HEAD, kind: 'ci' });
  assert.match(ci, /#7/);
  assert.match(ci, /AGENTS\.md/);
  assert.match(ci, /Do not push, post to GitHub/);
  assert.match(ci, /\.github\/workflows/);
  assert.match(ci, /Never weaken tests/);
  assert.match(ci, /failed checks/);
  assert.match(promptFor({ number: 7, branch: 'feat/x', head: HEAD, kind: 'conflict' }), /Merge current origin\/main/);
});

test('a review fix carries the findings, and says when the PR already merged', () => {
  const findings = [{ severity: 'blocking', title: 'Loses the draft', detail: 'On reload' }];
  assert.match(promptFor({ number: 7, branch: 'feat/x', head: HEAD, kind: 'review', findings }), /Loses the draft/);
  assert.match(promptFor({ number: 7, branch: 'feat/x', head: HEAD, kind: 'review', findings, followUp: true }), /has merged into main/);
});

test('a provider kind resolves to the first enabled account of that kind', () => {
  const providers = [{ id: 'claude-code-a', kind: 'claude-code', enabled: false }, { id: 'claude-code-b', kind: 'claude-code' }];
  assert.equal(resolveProvider('claude-code', providers), 'claude-code-b');
  assert.equal(resolveProvider('claude-code-a', providers), 'claude-code-a');
  assert.equal(resolveProvider('chatgpt', providers), null);
});

test('the CLI script runs through node, from this checkout or the main one', () => {
  const built = path.join('main', 'apps', 'cli', 'dist', 'index.js');
  assert.deepEqual(nekkoCommand({ wanted: '', roots: ['here', 'main'], exists: (f) => f === built }), [process.execPath, built]);
  assert.deepEqual(nekkoCommand({ wanted: '/opt/nekko-agent', roots: [] }), ['/opt/nekko-agent']);
  assert.deepEqual(nekkoCommand({ wanted: '', roots: ['here'], exists: () => false }), ['nekko-agent']);
});

/** main and a PR branch that both changed `shared.txt`, with the PR checked out. */
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fix-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...args) => execFileSync('git', ['-c', 'user.name=Someone', '-c', 'user.email=someone@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (file, text, message) => {
    fs.writeFileSync(path.join(dir, file), text);
    g('add', '-A');
    g('commit', '-q', '-m', message);
    return g('rev-parse', 'HEAD');
  };
  g('init', '-q', '-b', 'main');
  commit('shared.txt', 'one\n', 'start');
  g('switch', '-q', '-c', 'feat');
  const head = commit('shared.txt', 'pr\n', 'pr');
  g('switch', '-q', 'main');
  const main = commit('shared.txt', 'main\n', 'main');
  g('switch', '-q', '--detach', head);
  return { dir, g, commit, head, main };
}
const bot = { name: 'nekko-agent[bot]', email: '1+nekko-agent[bot]@users.noreply.github.com' };

test('a fix becomes one commit by the App with fixed wording', (t) => {
  const { dir, g, commit, head } = repo(t);
  commit('a.txt', 'a\n', 'model wording');
  commit('b.txt', 'b\n', 'more model wording');
  const { sha } = sealCommit({ dir, head, kind: 'review', number: 7, bot, mainRef: 'main' });
  assert.equal(g('log', '-1', '--format=%an|%cn|%P|%s', sha), `${bot.name}|${bot.name}|${head}|Fix what the review of #7 found`);
  assert.equal(g('rev-parse', `${sha}^{tree}`), g('rev-parse', 'HEAD^{tree}'));
});

test('a settled conflict keeps main as a parent', (t) => {
  const { dir, g, commit, head, main } = repo(t);
  assert.throws(() => g('merge', '-q', 'main'));
  commit('shared.txt', 'both\n', 'merge');
  const { sha } = sealCommit({ dir, head, kind: 'conflict', number: 7, bot, mainRef: 'main' });
  assert.equal(g('log', '-1', '--format=%P', sha), `${head} ${main}`);
});

test('nothing is pushed for loose, empty, rewritten or half-merged work', (t) => {
  const { dir, g, commit, head } = repo(t);
  const seal = () => sealCommit({ dir, head, kind: 'ci', number: 7, bot, mainRef: 'main' }).why;
  assert.match(seal(), /committed nothing/);
  fs.writeFileSync(path.join(dir, 'loose.txt'), 'x');
  assert.match(seal(), /uncommitted/);
  fs.rmSync(path.join(dir, 'loose.txt'));
  g('commit', '-q', '--allow-empty', '-m', 'empty');
  assert.match(seal(), /change nothing/);
  commit('c.txt', '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n', 'half');
  assert.match(seal(), /conflict markers/);
  g('reset', '-q', '--hard', 'main');
  assert.match(seal(), /rewrote/);
});

test('cleaning up a worktree unlinks a linked node_modules and keeps what it points to', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fix-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, 'real');
  const tree = path.join(dir, 'tree');
  fs.mkdirSync(real);
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(real, 'keep.txt'), 'x');
  fs.symlinkSync(real, path.join(tree, 'node_modules'), 'junction');
  closeWorktree(tree);
  assert.equal(fs.existsSync(tree), false);
  assert.equal(fs.existsSync(path.join(real, 'keep.txt')), true);
});
