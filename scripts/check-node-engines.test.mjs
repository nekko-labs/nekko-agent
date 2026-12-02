import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banner, check, parseRange, recommend, satisfies } from './check-node-engines.mjs';

const ok = (range, version) => satisfies(version.split('.').map(Number), parseRange(range));

test('engine ranges follow node-semver for the forms packages use', () => {
  assert.equal(ok('^22.22.2 || ^24.15.0 || >=26.0.0', '24.1.0'), false);
  assert.equal(ok('^22.22.2 || ^24.15.0 || >=26.0.0', '24.15.0'), true);
  assert.equal(ok('^22.22.2 || ^24.15.0 || >=26.0.0', '25.0.0'), false);
  assert.equal(ok('^22.22.2 || ^24.15.0 || >=26.0.0', '26.3.1'), true);
  assert.equal(ok('>= 10.x', '10.0.0'), true);
  assert.equal(ok('>=v12.22.7', '12.22.6'), false);
  assert.equal(ok('18 || 20 || >=22', '21.9.0'), false);
  assert.equal(ok('18 || 20 || >=22', '20.5.0'), true);
  assert.equal(ok('6.* || 8.* || >= 10.*', '9.0.0'), false);
  assert.equal(ok('>=6 <7 || >=8', '7.1.0'), false);
  assert.equal(ok('>=16 || 14 >=14.17', '14.16.0'), false);
  assert.equal(ok('>=16 || 14 >=14.17', '14.17.0'), true);
  assert.equal(ok('^13.7', '13.6.9'), false);
  assert.equal(ok('^0.2.3', '0.3.0'), false);
  assert.equal(ok('~22.1', '22.2.0'), false);
  assert.equal(ok('>22', '22.9.0'), false);
  assert.equal(ok('<=22', '22.9.0'), true);
  assert.equal(ok('20 - 22.4', '22.4.0'), true);
  assert.equal(ok('*', '0.1.0'), true);
  assert.equal(parseRange('latest please'), null);
});

test('recommends the nearest version every package accepts, staying on the current major', () => {
  const sets = ['^22.22.2 || ^24.15.0 || >=26.0.0', '>=20.19.0', '^20.19.0 || ^22.12.0 || >=24.0.0'].map(parseRange);
  assert.deepEqual(recommend([24, 1, 0], sets), [24, 15, 0]);
  assert.deepEqual(recommend([22, 12, 0], sets), [22, 22, 2]);
  assert.deepEqual(recommend([25, 0, 0], sets), [26, 0, 0]);
  assert.equal(recommend([24, 1, 0], [parseRange('<20'), parseRange('>=22')]), null);
});

test('only packages installed on this platform count, and a satisfied Node prints nothing', () => {
  const lock = { packages: {
    '': { name: 'root', engines: { node: '>=22.12.0' } },
    'node_modules/jsdom': { version: '31.0.1', engines: { node: '^22.22.2 || ^24.15.0 || >=26.0.0' } },
    'node_modules/a/node_modules/jsdom': { version: '31.0.1', engines: { node: '^22.22.2 || ^24.15.0 || >=26.0.0' } },
    'node_modules/mac-only': { version: '1.0.0', os: ['darwin'], engines: { node: '>=30' } },
    'node_modules/not-arm': { version: '1.0.0', cpu: ['!arm64'], engines: { node: '>=30' } },
    'node_modules/odd': { version: '1.0.0', engines: { node: 'whatever' } },
  } };
  const opts = { platform: 'win32', arch: 'arm64' };
  const result = check(lock, [24, 1, 0], opts);
  assert.deepEqual(result.offenders.map(o => o.name), ['jsdom@31.0.1']);
  assert.deepEqual(result.target, [24, 15, 0]);
  assert.equal(check(lock, [24, 15, 0], opts), null);
  const text = banner([24, 1, 0], result.offenders, result.target);
  assert.match(text, /Node 24\.1\.0 is older/);
  assert.match(text, /jsdom@31\.0\.1 needs \^22\.22\.2/);
  assert.match(text, /Update Node to 24\.15\.0 or newer \(the latest 24\.x is fine\)/);
  assert.doesNotMatch(text, /\x1b\[/);
});
