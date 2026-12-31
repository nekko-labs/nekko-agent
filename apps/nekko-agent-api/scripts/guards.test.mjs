import assert from 'node:assert/strict';
import test from 'node:test';
import { healthyImage } from './fleet.mjs';
import { check } from './availability.mjs';

test('require redundancy and a consistent rollback target', () => {
  const m = { state: 'started', checks: [{status:'passing'}], image_ref: {digest:'sha256:' + 'a'.repeat(64)} };
  assert.equal(healthyImage([m,m]),m.image_ref.digest);
  for (const patch of [{checks:[]}, {cordoned:true}, {state:'stopped'}, {image_ref:{digest:'other'}}]) {
    assert.throws(() => healthyImage([m,{...m,...patch}]));
  }
  assert.throws(() => healthyImage([m]));
});
test('reject false green responses and retry outages', async () => {
  const paths = ['/healthz','/readyz'];
  const pause = async () => {};
  assert.equal(await check(paths, async () => Response.json({ok:false}), pause), false);
  let calls = 0;
  assert.equal(await check(paths, async () => {
    if (++calls < 3) throw Error('timeout');
    return Response.json({ok:true});
  }, pause), true);
  assert.equal(calls,4);
});
