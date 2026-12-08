import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launchBrowser } from './lib/browser.mjs';

// Explicit opt-in: a missing Chromium must not count as a passing real launch.
test('a real launch finds its own page and close() ends the tree and profile', async () => {
  const browser = await launchBrowser({ port: 9300 + Math.floor(Math.random() * 400), width: 400, height: 300 });
  let profile, port;
  try {
    const arg = key => browser.proc.spawnargs.find(s => s.startsWith(`--${key}=`)).slice(key.length + 3);
    profile = arg('user-data-dir');
    port = arg('remote-debugging-port'); // A cold launch may retry on a fresh port.
    assert.ok(existsSync(profile));
    assert.match(browser.wsUrl, new RegExp(`^ws://127\\.0\\.0\\.1:${port}/devtools/page/`));
  } finally {
    await browser.close();
  }
  assert.equal(existsSync(profile), false);
  if (process.platform === 'win32') {
    const left = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*remote-debugging-' + 'port=${port}*') }).Count`], { windowsHide: true }).toString().trim();
    assert.equal(left, '0');
  }
});
