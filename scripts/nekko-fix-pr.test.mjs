import assert from 'node:assert/strict';
import test from 'node:test';
import { pickBrief, promptFor, resolveProvider, startedMarker } from './nekko-fix-pr.mjs';
import { agentPrompt, marker } from './queue-repair.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const handoff = (sha, kind = 'ci') => ({ body: `${agentPrompt(kind, { branch: 'feat/x', head: sha, jobs: [{ name: 'daemon', url: 'https://x/1' }] })}\n\n${marker(`agent-${kind}`, sha)}`, createdAt: '2026-12-01T00:00:00Z' });

test("reads queue repair's hand-off for the current head", () => {
  const pick = pickBrief([handoff(HEAD)], HEAD);
  assert.equal(pick.kind, 'ci');
  assert.match(pick.brief, /^Nekko: `gate` is red/);
  assert.doesNotMatch(pick.brief, /queue-repair:agent/);
});

test('a hand-off for an older head is not acted on', () => {
  assert.match(pickBrief([handoff(OLD)], HEAD).skip, /no hand-off/);
});

test('the newest hand-off at this head wins', () => {
  assert.equal(pickBrief([handoff(HEAD, 'conflict'), handoff(HEAD, 'ci')], HEAD).kind, 'ci');
});

test('a PR already claimed at this head is left alone', () => {
  const claimed = { body: `Nekko Agent is on it. ${startedMarker(HEAD)}`, createdAt: '2026-12-01T00:01:00Z' };
  assert.match(pickBrief([handoff(HEAD), claimed], HEAD).skip, /already taken/);
  assert.equal(pickBrief([handoff(HEAD), { body: startedMarker(OLD) }], HEAD).kind, 'ci');
});

test('the prompt keeps the house rules and leaves pushing to the caller', () => {
  const p = promptFor({ number: 7, branch: 'feat/x', head: HEAD, brief: pickBrief([handoff(HEAD)], HEAD).brief });
  assert.match(p, /#7/);
  assert.match(p, /AGENTS\.md/);
  assert.match(p, /Do not push/);
  assert.match(p, /\.github\/workflows/);
  assert.match(p, /no AI attribution/);
  assert.doesNotMatch(p, /^Nekko: /m);
});

test('a provider kind resolves to the first enabled account of that kind', () => {
  const providers = [
    { id: 'nekko-engine', kind: 'llamacpp' },
    { id: 'claude-code-off', kind: 'claude-code', enabled: false },
    { id: 'claude-code-a', kind: 'claude-code', enabled: true },
    { id: 'claude-code-b', kind: 'claude-code', enabled: true },
  ];
  assert.equal(resolveProvider('claude-code', providers), 'claude-code-a');
  assert.equal(resolveProvider('claude-code-b', providers), 'claude-code-b');
  assert.equal(resolveProvider('chatgpt', providers), null);
});
