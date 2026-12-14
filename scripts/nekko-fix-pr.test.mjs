import assert from 'node:assert/strict';
import test from 'node:test';
import { pickHandoff, promptFor, repairStatus, resolveProvider, startedMarker } from './nekko-fix-pr.mjs';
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

test('success and failure payloads never publish a raw worker reply or error', () => {
  const reply = `The result includes ${PRIVATE}`;
  assert.equal(repairStatus({ head: HEAD, pushed: OLD, reply }),
    'Nekko Agent pushed bbbbbbbb. Check the CI results for this commit.');
  assert.equal(repairStatus({ head: HEAD, error: reply }),
    `Nekko Agent did not complete the repair at aaaaaaaa. This PR needs a person.\n\n${marker('needs-human', HEAD)}`);
  assert.throws(() => repairStatus({ head: HEAD, pushed: reply }), /Invalid repair commit/);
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
