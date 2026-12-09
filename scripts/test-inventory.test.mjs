import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inventory } from './test-inventory.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const scripts = JSON.parse(read('package.json')).scripts;

test('root runs discovered script tests, including nested portable browser checks', () => {
  assert.ok(scripts.test.split(' && ').includes('npm run test:scripts'));
  assert.equal(scripts['test:scripts'], 'node scripts/test-inventory.mjs');
  assert.ok(inventory().some(row => row.file === 'scripts/perf/browser.test.mjs' && row.owner === 'npm run test:scripts'));
});

test('each script outside the routine lane is actually invoked by its owner', () => {
  const commands = {
    'npm run test:browser -w @nekko-agent/desktop': JSON.parse(read('apps/desktop/package.json')).scripts['test:browser'].split(' && '),
    'npm run test:perf-browser': [scripts['test:perf-browser']],
    '.github/workflows/turn-details-contracts.yml': [...read('.github/workflows/turn-details-contracts.yml').matchAll(/^\s*- run: (.+)$/gm)].map(match => match[1]),
  };
  for (const { file, owner } of inventory()) {
    if (owner === 'npm run test:scripts') continue;
    const path = owner.includes('-w @nekko-agent/desktop') ? `../../${file}` : file;
    assert.ok(commands[owner]?.some(cmd => cmd.startsWith('node --test ') && cmd.split(/\s+/).includes(path)), `${owner} must run ${file}`);
  }
});
