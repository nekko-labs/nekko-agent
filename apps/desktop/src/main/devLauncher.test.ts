import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const launcher = '../../scripts/dev-launch.mjs';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('development launcher safety', () => {
  it('refuses to start when Electron would run as plain Node', async () => {
    // Exercise the native .mjs loader, not two cold Vite imports (which can
    // spend the whole safety-test budget waiting on transform RPC under CI load).
    // Importing is safe: the launcher's argv/main guard never spawns Electron.
    // Fail if an import touches Electron: its lazy binary install downloads on
    // require in CI, where ELECTRON_SKIP_BINARY_DOWNLOAD skips npm's install.
    const script = `
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function(id, ...args) {
        if (id === 'electron') throw new Error('Electron must not be resolved on plain import');
        return load.call(this, id, ...args);
      };
      import(${JSON.stringify(new URL(launcher, import.meta.url).href)})`;
    const blocked = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 2000,
    });
    expect(blocked.error).toBeUndefined();
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('Unset ELECTRON_RUN_AS_NODE');
    const allowed = spawnSync(process.execPath, ['--input-type=module', '-e',
      `${script}.then(mod => console.log(JSON.stringify([typeof mod.prepareWindowsRuntime, typeof mod.prepareMacBundle])))`], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' }, encoding: 'utf8', timeout: 2000,
    });
    expect(allowed.error).toBeUndefined();
    expect(allowed.status).toBe(0);
    expect(JSON.parse(allowed.stdout)).toEqual(['function', 'function']);
  });

  it('rebuilds the cached runtime when the app icon changes', async () => {
    const { runtimeStamp, runtimeIsCurrent } = await import(/* @vite-ignore */ launcher);
    const dir = mkdtempSync(join(tmpdir(), 'nekko-runtime-'));
    const icon = join(dir, 'icon.ico'), ready = join(dir, 'ready-v1');
    writeFileSync(icon, 'old logo');
    const old = runtimeStamp(icon, 'patched');
    expect(runtimeIsCurrent(ready, old)).toBe(false); // nothing built yet
    writeFileSync(ready, old);
    expect(runtimeIsCurrent(ready, runtimeStamp(icon, 'patched'))).toBe(true); // same icon: reuse
    writeFileSync(icon, 'new logo');
    expect(runtimeIsCurrent(ready, runtimeStamp(icon, 'patched'))).toBe(false); // new icon: rebuild
    writeFileSync(ready, 'patched'); // a copy cached before icons were stamped
    expect(runtimeIsCurrent(ready, runtimeStamp(icon, 'patched'))).toBe(false);
  });
});

describe('development launcher log lines', () => {
  const classify = async (line: string) => {
    // @ts-expect-error plain .mjs without types
    const { classifyDevLine } = await import('../../scripts/dev-log.mjs');
    return classifyDevLine(line) as { tag: string; text: string; level: string } | null;
  };

  it('leaves electron-vite and nekkod start-up chatter out: the box says "Starting up Nekko Agent..."', async () => {
    for (const line of [
      'dev server running for the electron renderer process at:',
      '  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:5173/\x1b[39m',
      '  ➜  Network: use --host to expose',
      'starting electron app...',
      'nekkod 0.10.1004 starting, pid 60264',
      '✓ 312 modules transformed.',
      'out/main/index.js  1,234.56 kB',
      '✓ built in 3.21s',
      '',
    ]) expect(await classify(line)).toBeNull();
  });

  it('tags the engine, named sources and vite, and marks errors', async () => {
    expect(await classify('nekkod: 1 chat(s) were mid-reply when the app last closed')).toEqual({ tag: 'engine', text: '1 chat(s) were mid-reply when the app last closed', level: 'info' });
    expect(await classify('engine: nekkod exited (1); restarting in 500ms')).toMatchObject({ tag: 'engine' });
    expect(await classify('[claude-code] turn started')).toMatchObject({ tag: 'claude-code', text: 'turn started' });
    expect(await classify('10:02:11 AM [vite] hmr update /src/App.tsx')).toMatchObject({ tag: 'vite', text: 'hmr update /src/App.tsx' });
    expect(await classify('TypeError: cannot read properties of undefined')).toMatchObject({ tag: 'app', level: 'error' });
    expect(await classify('found 0 errors')).toMatchObject({ level: 'info' });
  });
});

/**
 * Still source checks: this wiring sits in the script's top-level `if (main)`
 * block and spawns Electron, so it cannot run in a unit test without moving it
 * into exported functions in scripts/dev-launch.mjs (see the PR's Unfinished
 * work). Kept so the guarantees stay pinned until then.
 */
describe('development launcher wiring (source checks until the launcher is refactored)', () => {
  const source = readFileSync(new URL(launcher, import.meta.url), 'utf8');
  it('copies a versioned private runtime with relative framework symlinks preserved', () => {
    expect(source).toContain("require('electron/package.json').version");
    expect(source).toContain('verbatimSymlinks: true');
    expect(source).toContain("'Nekko Agent.app'");
  });
  it('runs a Windows dev build as a branded "Nekko Agent.exe", not electron.exe', () => {
    expect(source).toContain("join(cache, 'Nekko Agent.exe')");
    expect(source).toContain("FileDescription: 'Nekko Agent'");
    expect(source).toContain("resolve('build/icon.ico')");
    expect(source).toContain('env.ELECTRON_EXEC_PATH = await prepareWindowsRuntime()');
  });
  it('makes a bare launch of the Windows dev runtime reopen Nekko Agent, not an empty Electron window', () => {
    // Notification clicks and its Start Menu entry start the runtime with no app path.
    expect(source).toContain("join(cache, 'resources', 'app')");
    expect(source).toContain("cpSync(resolve('scripts/dev-runtime-app.cjs'), join(dir, 'index.cjs'))");
    expect(source.match(/return installRuntimeApp\(cache, exe\)/g)).toHaveLength(2);
    const shim = readFileSync(new URL('../../scripts/dev-runtime-app.cjs', import.meta.url), 'utf8');
    expect(shim).toContain("join(process.resourcesPath, 'default_app.asar', 'main.js')");
    expect(shim).toContain('spawn(process.execPath, [appDir]');
  });
  it('uses LaunchServices and a distinct development bundle identity', () => {
    expect(readFileSync(new URL('../../scripts/dev-launch-wrapper.cjs', import.meta.url), 'utf8')).toContain("'/usr/bin/open'");
    expect(source).toContain('com.nekkoagent.desktop.dev');
    expect(source).toContain('env.ELECTRON_EXEC_PATH = prepared.launcher');
  });
  it('stops cleanly from the keyboard and force-kills the whole tree only as a fallback', () => {
    expect(source).toContain("key === '\\r'");
    expect(source).toContain("key.toLowerCase() === 'q'");
    expect(source).toContain('env.NEKKO_DEV_STOP_FILE = stopFile');
    expect(source).toContain("'/T', '/F'");
    expect(source).toContain('process.kill(-child.pid');
  });
  it('restarts the whole of npm run dev on r, after the same clean stop', () => {
    expect(source).toContain("key.toLowerCase() === 'r' && !stopping");
    expect(source).toContain("spawnSync('npm', ['run', 'dev'], { cwd: resolve('../..')");
  });
  it('tells the app where its monitor feed is, a folder only this launch uses', () => {
    expect(source).toContain('env.NEKKO_MONITOR_DIR = monitorDir');
    expect(source).toContain("mkdtempSync(join(tmpdir(), 'nekko-dev-monitor-'))");
  });
  it('draws the monitor only in an interactive terminal, and gives the terminal back before exiting or restarting', () => {
    expect(source).toContain("process.env.NEKKO_DEV_STATUS !== 'off'");
    expect(source.indexOf('monitor?.close()')).toBeGreaterThan(source.indexOf('const cleanup = () => {'));
  });
  it('updates on u by pulling (merge, never rebase) and then restarting', () => {
    expect(source).toContain("execFile('git', ['pull', '--no-rebase', '--no-edit']");
    expect(source.indexOf('restarting = true', source.indexOf('function update()'))).toBeGreaterThan(0);
  });
  it('leaves user privacy grants alone', () => {
    expect(source).not.toContain('tccutil');
  });
});
