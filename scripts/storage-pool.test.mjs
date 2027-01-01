import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Discovered by test-inventory.mjs; no changes to the normal build entry points.
test('storage pool disposable fixtures', (t) => {
  if (!['darwin', 'linux'].includes(process.platform) || process.getuid() === 0) {
    return t.skip('pooling requires an unprivileged macOS or Linux account');
  }
  const probe = spawnSync('python3', ['-c', 'import tomllib'], { encoding: 'utf8' });
  if (probe.error?.code === 'ENOENT' || probe.status === 1) return t.skip('requires Python 3.11+');
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr);
  const script = fileURLToPath(new URL('storage-pool-test.py', import.meta.url));
  const result = spawnSync('python3', [script], { encoding: 'utf8', timeout: 120_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  t.diagnostic(result.stdout.trim());
});
