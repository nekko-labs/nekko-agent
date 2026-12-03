import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bashCommand, posixFixture, posixFixtureOptions } from './posix-fixture.mjs';

test('native Windows reports why a POSIX execution fixture cannot run', () => {
  assert.match(posixFixtureOptions('win32').skip, /POSIX execution fixture/);
  assert.match(posixFixtureOptions('win32').skip, /Linux CI runs this case/);
});

test('POSIX fixtures are never skipped for missing tools on Linux or macOS', () => {
  for (const platform of ['linux', 'darwin', 'freebsd']) {
    assert.equal(posixFixtureOptions(platform).skip, false);
  }
});

test('the fixture option follows the Node host, not an available shell', () => {
  assert.deepEqual(posixFixture, posixFixtureOptions(process.platform));
});

test('Linux and macOS run bash from PATH and never ask Git', () => {
  for (const platform of ['linux', 'darwin']) {
    assert.equal(bashCommand({ platform, run: () => assert.fail('no git lookup') }), 'bash');
  }
});

test('Windows runs Git Bash, not the WSL launcher on PATH (#2481)', () => {
  const run = (cmd, args) => {
    assert.deepEqual([cmd, args], ['git', ['--exec-path']]);
    return { status: 0, stdout: 'C:/Program Files/Git/mingw64/libexec/git-core\n' };
  };
  const seen = [];
  const exists = p => (seen.push(p), true);
  assert.equal(bashCommand({ platform: 'win32', run, exists }), 'C:\\Program Files\\Git\\bin\\bash.exe');
  assert.deepEqual(seen, ['C:\\Program Files\\Git\\bin\\bash.exe']);
});

test('Windows without Git Bash falls back to bash and fails loudly, never skips', () => {
  const found = { status: 0, stdout: 'C:/Git/mingw64/libexec/git-core' };
  assert.equal(bashCommand({ platform: 'win32', run: () => found, exists: () => false }), 'bash');
  assert.equal(bashCommand({ platform: 'win32', run: () => ({ status: 1, stdout: '' }), exists: () => true }), 'bash');
  assert.equal(bashCommand({ platform: 'win32', run: () => ({ status: null, error: new Error('ENOENT') }), exists: () => true }), 'bash');
});
