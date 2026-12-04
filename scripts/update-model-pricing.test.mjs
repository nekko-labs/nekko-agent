import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transformPricingCatalog } from './update-model-pricing.mjs';
const pricing = () => ({ prompt: '0.000002', completion: '0.000004', input_cache_read: '0', input_cache_write: '0.000001' });
const transform = p => transformPricingCatalog([{ id: 'synthetic/model', pricing: p }], '2026-01-01');
test('synthetic catalog transforms cache and override rates without I/O', () => {
  const p = { ...pricing(), overrides: [{ ...pricing(), min_prompt_tokens: 0 }] };
  const before = JSON.stringify(p);
  assert.deepEqual(transform(p).models[0], { id: 'synthetic/model', input: 2, output: 4, cacheRead: 0, cacheWrite: 1, overrides: [{ minPromptTokens: 0, input: 2, output: 4, cacheRead: 0, cacheWrite: 1 }] });
  assert.equal(JSON.stringify(p), before);
});
for (const field of ['prompt', 'completion', 'input_cache_read', 'input_cache_write']) {
  for (const value of ['NaN', 'Infinity', '-1', '', ' ', Infinity, NaN, -1, true]) {
    test(`reject ${field}=${String(value)} on base and override`, () => {
      assert.throws(() => transform({ ...pricing(), [field]: value }), /Invalid pricing catalog/);
      assert.throws(() => transform({ ...pricing(), overrides: [{ ...pricing(), [field]: value, min_prompt_tokens: 10 }] }), /Invalid pricing catalog/);
    });
  }
}
for (const value of [NaN, Infinity, -1, 1.5, '10', null]) {
  test(`reject threshold ${String(value)}`, () => assert.throws(() => transform({ ...pricing(), overrides: [{ ...pricing(), min_prompt_tokens: value }] }), /Invalid pricing catalog/));
}
test('time-of-day rates are left out, prompt-size tiers kept', () => {
  const offPeak = { ...pricing(), prompt: '0.000001', utc_start: 1600, utc_end: 0 };
  assert.deepEqual(transform({ ...pricing(), overrides: [offPeak] }).models[0], { id: 'synthetic/model', input: 2, output: 4, cacheRead: 0, cacheWrite: 1 });
  const tier = { ...pricing(), min_prompt_tokens: 272000 };
  assert.equal(transform({ ...pricing(), overrides: [offPeak, tier] }).models[0].overrides.length, 1);
  // A threshold that is present but broken still rejects the catalog, even beside a time window.
  assert.throws(() => transform({ ...pricing(), overrides: [{ ...offPeak, min_prompt_tokens: null }] }), /Invalid pricing catalog/);
});
test('routers priced -1 are left out; any other -1 still rejects', () => {
  const routerAndModel = [{ id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } }, { id: 'synthetic/model', pricing: pricing() }];
  assert.deepEqual(transformPricingCatalog(routerAndModel, 'd').models.map(m => m.id), ['synthetic/model']);
  assert.throws(() => transform({ ...pricing(), prompt: '-1' }), /Invalid pricing catalog/);
});
test('exclude nonstandard ids and reject empty catalog', () => {
  assert.throws(() => transformPricingCatalog([{ id: '~hidden', pricing: pricing() }, { id: 'model:variant', pricing: pricing() }], 'synthetic'), /Invalid pricing catalog/);
});
