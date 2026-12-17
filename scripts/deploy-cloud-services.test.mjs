import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IGNORED, LIST_LIMIT, SERVICES, matches, servicesFor } from './deploy-cloud-services.mjs';

test('API code deploys the API only', () => {
  assert.deepEqual(servicesFor(['apps/nekko-agent-api/src/server.ts']), ['api']);
  assert.deepEqual(servicesFor(['apps/nekko-agent-api/migrations/0042_x.sql', 'docs/hub/cloud.md']), ['api']);
});

test('relay code, brand-env and the lockfile deploy the relay only', () => {
  assert.deepEqual(servicesFor(['apps/relay-server/src/index.ts']), ['relay']);
  assert.deepEqual(servicesFor(['packages/shared/src/brand-env.ts']), ['relay']);
  assert.deepEqual(servicesFor(['package-lock.json']), ['relay']);
});

test('the rest of packages/shared deploys nothing', () => {
  assert.deepEqual(servicesFor(['packages/shared/src/phone-access.ts', 'packages/shared/package.json']), []);
});

test('Markdown and tests deploy nothing', () => {
  assert.deepEqual(servicesFor([
    'apps/nekko-agent-api/README.md',
    'apps/nekko-agent-api/src/routes.test.ts',
    'apps/relay-server/README.md',
    'apps/relay-server/src/index.test.ts',
  ]), []);
});

test('a change to both deploys both', () => {
  assert.deepEqual(servicesFor(['apps/relay-server/src/index.ts', 'apps/nekko-agent-api/src/server.ts']), ['api', 'relay']);
});

test('an unrelated change deploys nothing', () => {
  assert.deepEqual(servicesFor([]), []);
  assert.deepEqual(servicesFor(['crates/nekkod/src/main.rs', 'apps/nekko-agent-api-old/x.ts']), []);
});

test('a list at the compare API limit may be cut, so it deploys both', () => {
  const files = Array.from({ length: LIST_LIMIT }, (_, i) => `docs/page-${i}.md`);
  assert.deepEqual(servicesFor(files), ['api', 'relay']);
  assert.deepEqual(servicesFor(files.slice(1)), []);
});

test('an unsupported pattern throws rather than matching wrongly', () => {
  assert.throws(() => matches('a/b.ts', 'a/*.ts'), /Unsupported pattern/);
});

// The workflow's trigger must start a run for every merge the picker would deploy.
test("deploy-cloud.yml's push paths are the picker's patterns", () => {
  const yml = readFileSync(new URL('../.github/workflows/deploy-cloud.yml', import.meta.url), 'utf8');
  const push = yml.slice(yml.indexOf('\n  push:'));
  const block = push.slice(push.indexOf('\n    paths:') + 1).split('\n').slice(1);
  const paths = [];
  for (const line of block) {
    const item = line.match(/^ {6}- '([^']+)'$/);
    if (!item) break;
    paths.push(item[1]);
  }

  assert.deepEqual(paths, [...Object.values(SERVICES).flat(), ...IGNORED.map(pattern => `!${pattern}`)]);
});
