import assert from 'node:assert/strict';
import test from 'node:test';
import { HOLD_MS, heldSince, released } from './review-hold.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const at = (over = {}) => ({ reviews: [], head: HEAD, patch: 'p', since: 0, now: 1000, ...over });

test('a PR waits for its review, and never longer than the limit', () => {
  assert.equal(released(at()), null);
  assert.match(released(at({ now: HOLD_MS })), /no review came/);
});

test('a pass releases it, also when a push only brought main in', () => {
  assert.match(released(at({ reviews: [{ head: HEAD, patch: 'p', verdict: 'pass' }] })), /passed/);
  assert.match(released(at({ reviews: [{ head: OLD, patch: 'p', verdict: 'pass' }] })), /passed/);
  assert.equal(released(at({ reviews: [{ head: OLD, patch: 'other', verdict: 'pass' }] })), null);
});

test('blocking findings keep it waiting for the fix until the limit', () => {
  const reviews = [{ head: HEAD, patch: 'p', verdict: 'fail' }];
  assert.equal(released(at({ reviews })), null);
  assert.match(released(at({ reviews, now: HOLD_MS })), /not fixed/);
});

test('a restarted wait keeps its start, and leaving draft begins a new one', () => {
  const runs = ['2026-06-01T10:20:00Z', '2026-06-01T10:00:00Z'];
  assert.equal(heldSince({ runs }), Date.parse(runs[1]));
  assert.equal(heldSince({ runs, readyAt: '2026-06-01T11:00:00Z' }), Date.parse('2026-06-01T11:00:00Z'));
});
