import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cronKey, grade } from './automation-drafts/grade.mjs';

const set = JSON.parse(readFileSync(new URL('./automation-drafts/requests.json', import.meta.url), 'utf8'));

test('the fixed set has at least 30 requests, each with its own id and a known outcome', () => {
  assert.ok(set.requests.length >= 30);
  assert.equal(new Set(set.requests.map((r) => r.id)).size, set.requests.length);
  for (const r of set.requests) assert.ok(['draft', 'change', 'question', 'none'].includes(r.want.kind), r.id);
});

test('a draft passes only with the asked start and access', () => {
  const want = { kind: 'draft', cron: ['0 9 * * 1-5'], can: 'read' };
  const got = (cron, toolAccess = 'allowlist') => ({ proposal: { kind: 'new', draft: { triggers: [{ cron }], toolAccess } } });
  assert.equal(cronKey('0 9 * * 1-5'), cronKey('0 9 * * 5,4,3,2,1'));
  assert.equal(grade(want, got('0 9 * * 1,2,3,4,5')), null);
  assert.equal(grade(want, got('0 9 * * *')), 'start');
  assert.equal(grade(want, got('0 9 * * 1-5', 'workspace')), 'access');
  assert.equal(grade(want, { reply: 'Done, it is on.' }), 'no card');
});

test('a request that lacks something passes only with a question and no card', () => {
  assert.equal(grade({ kind: 'question' }, { reply: 'At what time?' }), null);
  assert.equal(grade({ kind: 'question' }, { reply: 'I set it up for 8.' }), 'no question');
  assert.equal(grade({ kind: 'question' }, { proposal: { kind: 'new' }, reply: 'ok?' }), 'a card instead of a question');
});

test('asking first passes only with a step that waits before another, and only where it was asked for', () => {
  const got = (...kinds) => ({ proposal: { kind: 'new', draft: { steps: kinds.map((kind) => ({ kind })) } } });
  assert.equal(grade({ kind: 'draft', asks: true }, got('prompt', 'approve', 'prompt')), null);
  assert.equal(grade({ kind: 'draft', asks: true }, got('prompt', 'approve')), 'asking first');
  assert.equal(grade({ kind: 'draft', asks: true }, got('prompt')), 'asking first');
  assert.equal(grade({ kind: 'draft', asks: false }, got('prompt', 'approve', 'prompt')), 'asking first');
});
