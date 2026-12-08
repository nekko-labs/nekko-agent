// The no-JS fallback in pricing.html is hand-written; the page's script replaces
// it from plan-catalog.json. Keep the two from drifting (#4741).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('../packages/shared/src/plan-catalog.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../apps/website/pricing.html', import.meta.url), 'utf8');

test('every plan point in the catalog is in the static pricing.html fallback', () => {
  for (const plan of catalog.plans) {
    for (const point of plan.points) assert.ok(html.includes(`<span>${point}</span>`), `${plan.name}: missing "${point}"`);
  }
});

test('sharing by link is listed as a soon perk on the paid plans', () => {
  const row = catalog.groups.flatMap((g) => g.rows).find((r) => r.feature === 'Share artifacts and designs by link');
  assert.ok(row, 'comparison row exists');
  assert.equal(row.free, false);
  assert.equal(row.pro, true);
  assert.equal(row.team, true);
  assert.equal(row.soon, true);
  assert.ok(catalog.plans.find((p) => p.id === 'pro').points.some((x) => /share artifacts and designs by link/i.test(x) && /soon/.test(x)));
});
