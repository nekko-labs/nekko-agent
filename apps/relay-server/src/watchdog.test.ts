import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

/** Runs `then` in its own process with a watchdog that checks every 50 ms. */
const run = (then: string) => spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e',
  `import { startWatchdog } from ${JSON.stringify(new URL('./watchdog.ts', import.meta.url).href)}; startWatchdog(50); ${then}`], { encoding: 'utf8', timeout: 20_000 });

it('kills a process whose event loop is stuck, and says so', () => {
  const r = run('setTimeout(() => { for (;;); }, 200);');
  expect(r.signal).toBe('SIGKILL');
  expect(r.stderr).toContain('watchdog: the relay stopped responding');
});

it('leaves a working process alone, and lets it end', () => {
  const r = run('setTimeout(() => {}, 1000);');
  expect([r.status, r.signal]).toEqual([0, null]);
});
