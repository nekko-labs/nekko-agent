import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

// These fixtures execute Bash stubs and depend on POSIX paths, modes and symlinks.
// A bash.exe on Windows (often the WSL launcher) does not provide that filesystem.
// Do not probe for Bash and skip on failure: missing Bash on POSIX must still fail.
export function posixFixtureOptions(platform = process.platform) {
  return {
    skip: platform === 'win32'
      ? 'POSIX execution fixture: run with Linux/macOS Node (Linux CI runs this case)'
      : false,
  };
}

export const posixFixture = posixFixtureOptions();

// For a Bash script that needs no POSIX filesystem (a workflow's `run:` text, say).
// On Windows, `bash` on PATH is often System32\bash.exe, the WSL launcher, which fails
// with no distribution installed (#2481). Git for Windows ships a real Bash beside Git:
// `git --exec-path` is <Git>\mingw64\libexec\git-core, and Bash is <Git>\bin\bash.exe.
// No Git Bash falls back to `bash`, which fails loudly rather than skipping.
export function bashCommand({ platform = process.platform, run = spawnSync, exists = existsSync } = {}) {
  if (platform !== 'win32') return 'bash';
  const git = run('git', ['--exec-path'], { encoding: 'utf8' });
  if (git.status !== 0 || !git.stdout?.trim()) return 'bash';
  const bash = path.win32.join(path.win32.resolve(git.stdout.trim(), '..', '..', '..'), 'bin', 'bash.exe');
  return exists(bash) ? bash : 'bash';
}
