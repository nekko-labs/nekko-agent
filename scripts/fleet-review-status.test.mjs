import test from 'node:test';
import assert from 'node:assert/strict';
import { decision, report } from './fleet-review-status.mjs';
import { reviewPayload } from './fleet-review.mjs';

const sha = 'a'.repeat(40);
const pr = { number: 1, head: { sha }, user: { id: 3 } };
const reviewers = { east: 1, west: 2 };
const pass = { ...reviewPayload(sha, { verdict: 'pass', findings: [] }), state: 'COMMENTED', user: { id: 1, login: 'east' }, submitted_at: '2026-12-30' };

test('only trusted non-author exact-head reviews count; failures win conflicts', () => {
  for (const change of [{ user: { login: 'east', id: 99 } }, { state: 'DISMISSED' }, { commit_id: 'b'.repeat(40) }, { body: 'OK' }]) {
    assert.equal(decision(pr, [{ ...pass, ...change }], reviewers), 'pending');
  }
  assert.equal(decision({ ...pr, user: pass.user }, [pass], reviewers), 'pending');
  assert.equal(decision(pr, [pass], reviewers), 'success');
  assert.equal(decision(pr, [{ ...pass, body: pass.body.replace('pass -->', 'fail -->') }, pass], reviewers), 'failure');
});

test('report pins status to head, skips drafts and unchanged App statuses, rejects ambiguous heads', () => {
  const run = (prs, statuses = []) => {
    const writes = [];
    report((path, body) => {
      if (body) return writes.push([path, body.state]);
      if (path.startsWith('pulls?')) return prs;
      return path.endsWith('/reviews') ? [pass] : statuses;
    }, reviewers);
    return writes;
  };
  assert.deepEqual(run([pr]), [[`statuses/${sha}`, 'success']]);
  assert.deepEqual(run([{ ...pr, draft: true }]), []);
  assert.deepEqual(run([pr, pr]), [[`statuses/${sha}`, 'pending']]);
  assert.deepEqual(run([pr], [{ state: 'success', context: 'Nekko Fleet / Code review', creator: { login: 'nekko-agent[bot]' } }]), []);
});
