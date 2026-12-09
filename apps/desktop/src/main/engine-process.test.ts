import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyWindowsDevDaemon, exitName, findDaemon, isMissingDllExit, lastEngineError, nativeConfig } from './engine-process.js';
import { windowsDevDaemonPath } from './windowsDevFirewall.js';

describe("the daemon's native config", () => {
  const facts = { isPackaged: true, appPath: '/a', userData: '/u', version: '0.8.1', resourcesPath: '/r', exePath: '/r/../NekkoAgent.exe', pid: 42 };
  it('tells nekkod what it needs to update and own dialogs', () => {
    expect(nativeConfig(facts, {})).toEqual({ isPackaged: true, userData: '/u', appPath: '/a', exePath: '/r/../NekkoAgent.exe', resourcesPath: '/r', appPid: 42 });
  });
  it('names the bundled relay beside the main bundle, for the desktop features nekkod serves', () => {
    expect(nativeConfig(facts, {}, join('/out', 'main'))).toMatchObject({ relayEntry: join('/out', 'main', 'relay.js') });
  });
  it('takes a sandbox feed, cache, dialog mode and the AppImage from the environment', () => {
    const env = { NEKKO_UPDATE_FEED_URL: 'http://127.0.0.1:1/feed/', NEKKO_UPDATE_CACHE_DIR: '/c', NEKKO_NATIVE_DIALOGS: 'bridge', APPIMAGE: '/x.AppImage' };
    expect(nativeConfig(facts, env)).toMatchObject({ updateFeedUrl: 'http://127.0.0.1:1/feed/', updateCacheDir: '/c', dialogs: 'bridge', appImage: '/x.AppImage' });
  });
});

describe('a daemon Windows cannot load', () => {
  it('is recognised by STATUS_DLL_NOT_FOUND, however Node signs it', () => {
    expect(isMissingDllExit(3221225781)).toBe(true);
    expect(isMissingDllExit(-1073741515)).toBe(true);
    expect(isMissingDllExit(1)).toBe(false);
    expect(isMissingDllExit(null)).toBe(false);
  });
});

describe('how a crashed daemon is named in a report', () => {
  it('names a Windows status code in hex, however Node signs it', () => {
    expect(exitName(3221226505, null)).toBe('0xC0000409');
    expect(exitName(-1073740791, null)).toBe('0xC0000409');
  });

  it('keeps a plain code or a signal as it is', () => {
    expect(exitName(1, null)).toBe('1');
    expect(exitName(null, 'SIGSEGV')).toBe('SIGSEGV');
    expect(exitName(null, null)).toBe('unknown');
  });
});

describe('what a crashed daemon last said', () => {
  it('joins a panic with its message on the next line, past the backtrace note', () => {
    const lines = [
      '2026-12-07T10:00:00Z  INFO nekkod: listening',
      "thread 'tokio-runtime-worker' panicked at crates/nekkod/src/chat.rs:120:9:",
      'index out of bounds: the len is 0 but the index is 0',
      'note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace',
    ];
    expect(lastEngineError(lines, '')).toBe("thread 'tokio-runtime-worker' panicked at crates/nekkod/src/chat.rs:120:9: index out of bounds: the len is 0 but the index is 0");
  });

  it('keeps an older one-line panic, an abort, or else the last ERROR line', () => {
    expect(lastEngineError(["thread 'main' panicked at 'boom', src/main.rs:5:5"], '')).toBe("thread 'main' panicked at 'boom', src/main.rs:5:5");
    expect(lastEngineError(["thread 'main' has overflowed its stack", 'fatal runtime error: stack overflow'], '')).toBe('fatal runtime error: stack overflow');
    expect(lastEngineError(['\x1b[31mERROR\x1b[0m nekkod: store: disk full', ' INFO nekkod: retrying'], '')).toBe('ERROR nekkod: store: disk full');
    expect(lastEngineError([' INFO nekkod: fine', 'WARN slow'], '')).toBeUndefined();
  });

  it('shows the home folder as ~, either slash and any case', () => {
    const home = 'C:\\Users\\Ada';
    expect(lastEngineError(['ERROR open c:/users/ada/.nekko/x.db failed; C:\\Users\\Ada\\y'], home)).toBe('ERROR open ~/.nekko/x.db failed; ~\\y');
  });

  it('cuts a long error short', () => {
    expect(lastEngineError([`ERROR ${'x'.repeat(2000)}`], '')!.length).toBe(600);
  });
});

const app = (over: Partial<{ isPackaged: boolean; appPath: string; resourcesPath: string }> = {}) => ({
  app: { isPackaged: false, appPath: '/nowhere/apps/desktop', userData: '/u', version: '0', ...over },
});

describe('finding the engine daemon', () => {
  const saved = process.env.NEKKOD_PATH;
  afterEach(() => {
    if (saved === undefined) delete process.env.NEKKOD_PATH;
    else process.env.NEKKOD_PATH = saved;
  });

  it('uses an explicit override', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nekkod-find-'));
    const bin = join(dir, 'nekkod-custom');
    writeFileSync(bin, '');
    process.env.NEKKOD_PATH = bin;
    expect(findDaemon(app())).toBe(bin);
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds a packaged binary under resources/bin', () => {
    delete process.env.NEKKOD_PATH;
    const res = mkdtempSync(join(tmpdir(), 'nekkod-res-'));
    const exe = process.platform === 'win32' ? 'nekkod.exe' : 'nekkod';
    const bin = join(res, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, exe), '');
    expect(findDaemon(app({ isPackaged: true, resourcesPath: res }))).toBe(join(bin, exe));
    rmSync(res, { recursive: true, force: true });
  });

  it('picks the newer of the release and debug builds in a development checkout', () => {
    delete process.env.NEKKOD_PATH;
    const root = mkdtempSync(join(tmpdir(), 'nekkod-dev-'));
    const exe = process.platform === 'win32' ? 'nekkod.exe' : 'nekkod';
    const appPath = join(root, 'apps', 'desktop');
    const release = join(root, 'target', 'release', exe);
    const debug = join(root, 'target', 'debug', exe);
    for (const p of [appPath, join(root, 'target', 'release'), join(root, 'target', 'debug')]) mkdirSync(p, { recursive: true });
    writeFileSync(release, '');
    writeFileSync(debug, '');
    const older = new Date('2026-10-02T00:00:00Z');
    const newer = new Date('2026-10-03T00:00:00Z');

    // A stale release build must not shadow a fresh debug build.
    utimesSync(release, older, older);
    utimesSync(debug, newer, newer);
    expect(findDaemon(app({ appPath }))).toBe(debug);

    utimesSync(release, newer, newer);
    utimesSync(debug, older, older);
    expect(findDaemon(app({ appPath }))).toBe(release);

    // `npm run dev` builds the dev-daemon profile; a fresh one beats both.
    const devDaemon = join(root, 'target', 'dev-daemon', exe);
    mkdirSync(join(root, 'target', 'dev-daemon'), { recursive: true });
    writeFileSync(devDaemon, '');
    const newest = new Date('2026-10-04T00:00:00Z');
    utimesSync(devDaemon, newest, newest);
    expect(findDaemon(app({ appPath }))).toBe(devDaemon);
    rmSync(devDaemon);

    // Only one build present: that one.
    rmSync(release);
    expect(findDaemon(app({ appPath }))).toBe(debug);
    rmSync(root, { recursive: true, force: true });
  });

  it('reports none rather than guessing', () => {
    delete process.env.NEKKOD_PATH;
    expect(findDaemon(app())).toBeNull();
  });
});

describe('copying a Windows dev daemon', () => {
  it('keeps app-local DLLs but not the rest of the Cargo profile', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekkod-copy-'));
    try {
      const build = join(root, 'nekkod.exe');
      writeFileSync(build, 'build one');
      writeFileSync(join(root, 'runtime.DLL'), 'runtime');
      writeFileSync(join(root, 'nekkod.pdb'), 'debug symbols');
      const stablePath = windowsDevDaemonPath(join(root, 'apps', 'desktop'), join(root, 'profile'));
      const runtime = copyWindowsDevDaemon(build, stablePath);
      writeFileSync(build, 'build two');
      expect(readFileSync(runtime.path, 'utf8')).toBe('build one');
      expect(readdirSync(dirname(runtime.path)).sort()).toEqual(['nekkod.exe', 'runtime.DLL']);
      runtime.dispose();
      expect(existsSync(dirname(runtime.path))).toBe(false);
      expect(readFileSync(build, 'utf8')).toBe('build two');

      const nextBuild = join(root, 'target', 'release', 'nekkod.exe');
      mkdirSync(dirname(nextBuild), { recursive: true });
      writeFileSync(nextBuild, 'release build');
      const next = copyWindowsDevDaemon(nextBuild, stablePath);
      expect(next.path).toBe(runtime.path);
      expect(readFileSync(next.path, 'utf8')).toBe('release build');
      expect(readdirSync(dirname(next.path))).toEqual(['nekkod.exe']);
      next.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes an incomplete copy if the build is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekkod-copy-missing-'));
    try {
      const stablePath = join(root, 'stable', 'nekkod.exe');
      // A stopped copy may be left behind after a crash.
      mkdirSync(dirname(stablePath));
      writeFileSync(stablePath, 'old build');
      expect(() => copyWindowsDevDaemon(join(root, 'nekkod.exe'), stablePath)).toThrow();
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'win32')('can replace the build while its copy is running', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nekkod-lock-'));
    try {
      const build = join(root, 'nekkod.exe');
      copyFileSync(process.execPath, build);
      const stablePath = join(root, 'stable', 'nekkod.exe');
      const runtime = copyWindowsDevDaemon(build, stablePath);
      const child = spawn(runtime.path, ['-e', 'process.stdin.resume(); console.log("ready");'], { windowsHide: true });
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      child.stdin?.on('error', () => {});
      try {
        const [output] = await Promise.race([
          once(child.stdout, 'data'),
          closed.then(() => { throw new Error('runtime copy exited before it was ready'); }),
          once(child, 'error').then(([err]) => { throw err; }),
        ]);
        expect(String(output)).toContain('ready');
        // Windows really is holding the running image open, but not the build.
        expect(() => copyWindowsDevDaemon(build, stablePath)).toThrow();
        expect(existsSync(runtime.path)).toBe(true);
        rmSync(build);
        copyFileSync(process.execPath, build);
        expect(child.exitCode).toBeNull();
      } finally {
        child.stdin?.end();
        await closed;
        runtime.dispose();
      }
      expect(existsSync(dirname(runtime.path))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
