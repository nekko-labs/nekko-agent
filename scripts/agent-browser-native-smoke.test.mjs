import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const entry = fileURLToPath(new URL('../apps/desktop/scripts/browser-automation-smoke.mjs', import.meta.url));

test('desktop smoke requires both a fresh verdict and a successful Electron exit', t => {
  const out = mkdtempSync(join(tmpdir(), 'nekko-smoke-entry-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const report = join(out, 'result.json');
  // Stand in for Electron only. Exercise the same desktop entry, bundler, spawn
  // and verdict propagation as the real run, without opening a window.
  const preload = join(out, 'child.mjs');
  writeFileSync(preload, `
    import { writeFileSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    if (process.argv.some(a => a.startsWith('--user-data-dir='))) {
      if (process.env.TEST_CHILD_EXIT === '7') {
        writeFileSync(join(dirname(process.argv[1]), 'result.json'), '{"passed":true}');
      }
      process.exit(Number(process.env.TEST_CHILD_EXIT));
    }
  `);
  for (const code of [0, 7]) {
    writeFileSync(report, '{"passed":true}'); // Evidence left by an earlier run.
    const child = spawnSync(process.execPath, [entry, out], {
      env: { ...process.env, NEKKO_SMOKE_ELECTRON: process.execPath, NEKKO_SMOKE_KEEP: '',
        NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, TEST_CHILD_EXIT: String(code) },
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stderr + child.stdout);
    assert.match(child.stdout, new RegExp(`"electronExit":${code}\\b`));
    assert.equal(JSON.parse(readFileSync(report, 'utf8')).passed, false);
  }
});
