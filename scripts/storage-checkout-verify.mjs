#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkout } from './storage-checkout.mjs';

async function verify([optIn, source, commit, ...args]) {
  const delimiter = args.indexOf('--');
  if (optIn !== '--disposable' || !source || !commit || delimiter < 0 || !args[delimiter + 1]) {
    throw new Error('Usage: storage-checkout-verify.mjs --disposable SOURCE COMMIT [DIR ... | --full] -- COMMAND [ARG ...]');
  }
  const dirs = args.slice(0, delimiter);
  const full = dirs.length === 1 && dirs[0] === '--full';
  const { root, repo } = checkout(source, commit, full ? [] : dirs, { full });
  try {
    const [command, ...argv] = args.slice(delimiter + 1);
    const home = join(root, 'home');
    const tmp = join(root, 'tmp');
    for (const dir of [home, tmp]) mkdirSync(dir, { mode: 0o700 });
    // A disposable working directory, not an OS security boundary. Only run
    // trusted commands; PATH and the process's OS permissions still apply.
    const child = spawn(command, argv, {
      cwd: repo, detached: true, stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: tmp,
        XDG_CACHE_HOME: join(home, '.cache'), XDG_CONFIG_HOME: join(home, '.config'),
        XDG_DATA_HOME: join(home, '.local/share'), XDG_STATE_HOME: join(home, '.local/state'),
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      },
    });
    function signalGroup(signal) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    const interrupt = () => signalGroup('SIGINT');
    const terminate = () => signalGroup('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    try {
      return await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (status, signal) => resolve(status ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)));
      });
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      signalGroup('SIGKILL');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await verify(process.argv.slice(2));
} catch (error) {
  console.error(`storage-checkout-verify: ${error.message}`);
  process.exitCode = 1;
}
