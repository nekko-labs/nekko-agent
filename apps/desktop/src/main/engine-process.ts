import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import type { EngineCrash } from '@nekko-agent/shared';
import { windowsDevDaemonPath } from './windowsDevFirewall.js';

/**
 * The engine, from the window's side: start it, know where it listens, keep it
 * running, stop it on quit.
 *
 * That is `nekkod` (the Rust daemon), with no TS backend beside it (PF14
 * step 5 prep): it serves every channel itself. There is no engine without it: a missing binary (a
 * development checkout that never built it, an antivirus that quarantined
 * it) or one Windows cannot load (STATUS_DLL_NOT_FOUND, see
 * `isMissingDllExit`) is reported as the reason the engine is down, and the
 * tray's Restart tries again, rather than restarting in a loop.
 *
 * The Electron main process never runs the engine itself any more: a busy
 * agent loop, a pty flood or a synchronous file write there used to stall
 * window management and every IPC reply the UI waited on.
 */

/**
 * STATUS_DLL_NOT_FOUND as Node reports a Windows exit code: the loader could
 * not find a DLL the executable imports, before any of its code ran. For
 * nekkod that has meant the Visual C++ runtime, which the installer now ships
 * beside it; restarting cannot fix it, so it is reported instead.
 */
export function isMissingDllExit(code: number | null): boolean {
  return code === 0xc0000135 || code === -1073741515;
}

export interface EngineEndpoint {
  /** `http://127.0.0.1:<port>` */
  url: string;
  token: string;
}

interface EndpointWaiter {
  resolve: (e: EngineEndpoint) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface EngineOptions {
  browserBridge?: { url: string; token: string };
  dataDir: string;
  /** Plain facts about the app nekkod needs (`nativeConfig`). */
  app: { isPackaged: boolean; appPath: string; userData: string; version: string; resourcesPath?: string; exePath?: string; pid?: number };
  /** Page origins allowed to open sockets: the packaged `null` and, in dev, the renderer server. */
  origins: string[];
  /** Where the Electron main bundle lives (`out/main`), next to `relay.js`. */
  mainDir: string;
  /**
   * How long a started daemon has to print `NEKKOD_READY` before it is
   * killed and restarted. Longer than nekkod's own wait for the data
   * directory's lock (10 s), which a predecessor still shutting down holds.
   */
  readyTimeoutMs?: number;
  /**
   * Told once the engine answers again after it exited on its own (a crash,
   * not a requested stop), with how it exited and what it last said. Main reports it:
   * the windows only see the calls that were in flight fail, one report each.
   */
  onRecovered?: (crash: EngineCrash) => void;
  /**
   * Told when nekkod refuses the data folder because a newer version set it
   * up (`NEWER_LAYOUT_EXIT`), with what to say. Main says it and quits rather
   * than leave an empty app open; nothing restarts the daemon meanwhile.
   */
  onNewerLayout?: (reason: string) => void;
}

/** How many of a daemon's last stderr lines are kept, to say what went wrong if it stops. */
const STDERR_TAIL = 80;
/** The longest `lastError` a crash carries: a panic message, not a log. */
const LAST_ERROR_MAX = 600;

/**
 * The last error a daemon printed before it stopped, from its final stderr
 * lines: a Rust panic (its place, and the message on the line after it in
 * Rust's current format), an abort (`fatal runtime error`, a stack
 * overflow, a failed allocation), or else its last ERROR log line. Colour
 * codes are dropped and the home folder reads as `~`, so the note a person
 * reviews before sending names no account. Undefined when it printed none.
 */
export function lastEngineError(lines: readonly string[], home = homedir()): string | undefined {
  const clean = lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, '').trim());
  let found: string | undefined;
  for (let i = clean.length - 1; i >= 0 && !found; i--) {
    const line = clean[i]!;
    if (/panicked at /.test(line)) {
      // `panicked at src/x.rs:1:2:` then the message on its own line.
      const next = clean[i + 1];
      found = line.endsWith(':') && next && !/^note: /.test(next) ? `${line} ${next}` : line;
    } else if (/fatal runtime error|has overflowed its stack|memory allocation of .* failed/.test(line)) {
      found = line;
    }
  }
  found ??= [...clean].reverse().find(l => /\bERROR\b/.test(l));
  if (!found) return undefined;
  if (home) {
    // Either slash, any case: Windows paths arrive both ways.
    const pattern = home.split(/[\\/]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
    found = found.replace(new RegExp(pattern, 'gi'), '~');
  }
  return found.length > LAST_ERROR_MAX ? `${found.slice(0, LAST_ERROR_MAX - 1)}…` : found;
}

/**
 * How a daemon exited, as a report names it: the signal, or the code. A
 * Windows NTSTATUS code (0xC0000409, a fast-fail) reads as hex, the way it
 * is looked up; Node gives it as an unsigned decimal.
 */
export function exitName(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return signal;
  if (code === null) return 'unknown';
  // Node may give it signed (-1073740791) or unsigned (3221226505).
  const unsigned = code >>> 0;
  if (unsigned >= 0x80000000) return `0x${unsigned.toString(16).toUpperCase()}`;
  return String(code);
}

const DAEMON_READY = 'NEKKOD_READY ';
/**
 * `NEKKOD_WAITING {"on":"keychain"}` while a macOS Keychain dialog (or a
 * locked keychain) holds nekkod's startup up, `{"on":null}` once it answered
 * (crates/nekkod/src/main.rs). The ready timeout is held meanwhile: killing
 * the daemon only shows the user the same dialog again.
 */
const DAEMON_WAITING = 'NEKKOD_WAITING ';
const MAX_BACKOFF_MS = 5000;
const READY_TIMEOUT_MS = 30_000;
/** After SIGTERM (which also cuts nekkod's own shutdown short), how long before SIGKILL. */
const KILL_AFTER_TERM_MS = 3000;
/** nekkod's exit code when another daemon holds the data directory (crates/nekkod/src/datalock.rs). */
export const LOCKED_EXIT = 3;
const LOCKED_REASON = 'Another Nekko engine is already running on this data folder (the nekko-agent CLI, the Local Web UI, or another copy of the app). Quit it, then restart Nekko service from the tray.';
/** nekkod's exit code when the data folder's layout is newer than it knows (crates/nekkod/src/layout.rs). */
export const NEWER_LAYOUT_EXIT = 4;
/** What the person is told then; apps/cli/src/engine.ts says the same. */
export const NEWER_LAYOUT_REASON = 'This data folder was set up by a newer version of Nekko Agent. Update the app to open it.';
/**
 * nekkod's exit code when the data folder's move into a folder per profile
 * stopped part way (crates/nekkod/src/profiles/migrate.rs `STOPPED_EXIT`),
 * usually a file another app holds open. Restarting at once meets the same file.
 */
export const MOVE_STOPPED_EXIT = 5;

/** What the person is told when the move stopped: what held it up (nekkod's last word on it), and what to do. */
export function moveStoppedReason(tail: readonly string[]): string {
  const line = [...tail].reverse().map(l => l.trim()).find(l => l.includes('move into profiles stopped part way'));
  const why = line?.replace(/^nekkod:\s*/, '').replace(/^the data folder's move into profiles stopped part way:\s*/, '').replace(/; it resumes at the next start$/, '');
  return `Nekko Agent could not finish moving your data into a folder per profile${why ? ` (${why})` : ''}. Another app probably has a file in the data folder open (an editor, a backup or sync tool, an antivirus scan): close it, then restart Nekko service from the tray. The move picks up where it stopped.`;
}

/**
 * The daemon binary: packaged resources, an explicit override, or a local cargo
 * build. In a development checkout the newest of the release, dev-daemon
 * (`npm run dev`'s profile) and debug builds wins: always preferring release
 * once ran a days-old release daemon against a fresh host, and the two
 * disagreed about what the host was asking for.
 */
export function findDaemon(opts: Pick<EngineOptions, 'app'>): string | null {
  const exe = process.platform === 'win32' ? 'nekkod.exe' : 'nekkod';
  const override = process.env.NEKKOD_PATH;
  if (override) return existsSync(override) ? override : null;
  if (opts.app.isPackaged) {
    const bin = join(opts.app.resourcesPath ?? process.resourcesPath, 'bin', exe);
    return existsSync(bin) ? bin : null;
  }
  const builds = [
    resolve(opts.app.appPath, '../../target/release', exe),
    resolve(opts.app.appPath, '../../target/dev-daemon', exe),
    resolve(opts.app.appPath, '../../target/debug', exe),
  ].flatMap((p) => {
    try {
      return [{ p, mtime: statSync(p).mtimeMs }];
    } catch {
      return [];
    }
  });
  // Newest first; on a tie, release (listed first) stays ahead.
  builds.sort((a, b) => b.mtime - a.mtime);
  return builds[0]?.p ?? null;
}

/** A running Windows executable cannot be replaced. Leave Cargo's output free
 * for the next build, but stay in the checkout for daemon-side Git discovery.
 * Electron's single-instance lock gives this profile one writer. */
export function copyWindowsDevDaemon(build: string, path: string): { path: string; dispose: () => void } {
  const profile = dirname(build);
  const runtime = dirname(path);
  // A forced quit can leave a copy behind. If its EXE is still running, fail
  // before touching its DLLs rather than switching to a new firewall identity.
  rmSync(path, { force: true });
  rmSync(runtime, { force: true, recursive: true });
  mkdirSync(runtime, { recursive: true });
  const dispose = () => {
    try {
      rmSync(runtime, { recursive: true, force: true, maxRetries: 2 });
    } catch (err) {
      console.warn('engine: could not remove the Windows dev daemon copy:', err);
    }
  };
  try {
    copyFileSync(build, path);
    // Preserve app-local runtime DLLs. Don't copy Cargo's deps or build caches.
    for (const entry of readdirSync(profile, { withFileTypes: true })) {
      if (entry.isFile() && /\.dll$/i.test(entry.name)) {
        copyFileSync(join(profile, entry.name), join(runtime, entry.name));
      }
    }
    return { path, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}

/**
 * What nekkod needs to answer the channels main used to (dialogs, the OS
 * shell, the microphone, the updater: crates/nekkod/src/native.rs).
 * `NEKKO_UPDATE_FEED_URL` points the updater at a generic feed instead of
 * `app-update.yml` (a sandbox's loopback feed), `NEKKO_UPDATE_CACHE_DIR` keeps
 * its downloads elsewhere, and `NEKKO_NATIVE_DIALOGS=bridge` has main draw
 * the dialogs. `userData` and `appPath` place the CLI launcher and find a
 * development checkout's CLI build; `relayEntry` is the bundled relay for
 * "Relay on this computer", run with `exePath` as Node.
 */
export function nativeConfig(app: EngineOptions['app'], env: NodeJS.ProcessEnv = process.env, mainDir?: string): Record<string, unknown> {
  return {
    isPackaged: app.isPackaged,
    userData: app.userData,
    appPath: app.appPath,
    ...(mainDir ? { relayEntry: join(mainDir, 'relay.js') } : {}),
    exePath: app.exePath ?? process.execPath,
    ...(app.resourcesPath ? { resourcesPath: app.resourcesPath } : {}),
    ...(env.APPIMAGE ? { appImage: env.APPIMAGE } : {}),
    appPid: app.pid ?? process.pid,
    ...(env.NEKKO_UPDATE_FEED_URL ? { updateFeedUrl: env.NEKKO_UPDATE_FEED_URL } : {}),
    ...(env.NEKKO_UPDATE_CACHE_DIR ? { updateCacheDir: env.NEKKO_UPDATE_CACHE_DIR } : {}),
    ...(env.NEKKO_NATIVE_DIALOGS ? { dialogs: env.NEKKO_NATIVE_DIALOGS } : {}),
  };
}

export class EngineProcess {
  private child: ChildProcess | null = null;
  private current: EngineEndpoint | null = null;
  private waiters: EndpointWaiter[] = [];
  private stopping = false;
  private requested = false;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private stopPromise: Promise<void> | null = null;

  get running(): boolean { return this.requested && !this.stopping; }
  private backoff = 500;
  /** Why the engine cannot run, once it has failed in a way a restart will not fix. */
  private failure: string | null = null;
  /** What the starting daemon says it is waiting on (`NEKKOD_WAITING`), if anything. */
  private waitingOn: string | null = null;
  /**
   * How the last daemon exited on its own, until its successor is ready
   * (`onRecovered`), with its final stderr lines: read then, not at exit,
   * so the lines it wrote just before dying have arrived.
   */
  private crashed: { exit: string; ranForMs: number; tail: string[] } | null = null;
  private readonly token = randomBytes(24).toString('base64url');

  constructor(private readonly opts: EngineOptions) {}

  /** Resolves with the live endpoint, waiting for a (re)start if needed. */
  endpoint(): Promise<EngineEndpoint> {
    if (!this.running) return Promise.reject(new Error('Nekko service is stopped. Start it from the tray menu.'));
    if (this.current) return Promise.resolve(this.current);
    if (this.failure) return Promise.reject(new Error(this.failure));
    return new Promise((resolve, reject) => {
      const waiter: EndpointWaiter = { resolve, reject };
      this.waiters.push(waiter);
      this.armEndpointWaiter(waiter);
    });
  }

  private armEndpointWaiter(waiter: EndpointWaiter): void {
    clearTimeout(waiter.timer);
    // Consent can take as long as the user needs. Resume with a full budget,
    // not the remainder of a timer that began before the dialog was answered.
    if (this.waitingOn) return;
    // A first-load call must outlast the daemon's own startup allowance, with
    // bounded room for termination and restart backoff, rather than failing
    // while the supervisor still considers the daemon healthy.
    const waitMs = (this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS) + KILL_AFTER_TERM_MS + MAX_BACKOFF_MS;
    waiter.timer = setTimeout(() => {
      this.waiters = this.waiters.filter(w => w !== waiter);
      waiter.reject(new Error('Nekko service did not become ready. Try restarting it from the tray.'));
    }, waitMs);
  }

  start(): void {
    if (this.child || this.stopPromise) return;
    this.requested = true;
    this.stopping = false;
    clearTimeout(this.restartTimer);
    this.failure = null;
    const daemon = findDaemon(this.opts);
    if (!daemon) {
      this.fail(this.opts.app.isPackaged
        ? 'Nekko service is missing from this install (resources/bin/nekkod). Reinstall Nekko Agent; if it keeps happening, an antivirus may have quarantined it.'
        : 'nekkod is not built. Run `npm run build:dev` (or `cargo build -p nekkod`), then restart Nekko service from the tray.');
      return;
    }
    let runtime: ReturnType<typeof copyWindowsDevDaemon> | undefined;
    if (process.platform === 'win32' && !this.opts.app.isPackaged && !process.env.NEKKOD_PATH) {
      try {
        runtime = copyWindowsDevDaemon(daemon, windowsDevDaemonPath(this.opts.app.appPath, this.opts.app.userData));
      } catch (err) {
        this.fail(`Could not prepare nekkod for this Windows development build (${String(err)}). Check the Cargo target directory, then restart Nekko service from the tray.`);
        return;
      }
    }
    const marker = DAEMON_READY;
    // The daemon runs the browser and capture tools itself and reaches the
    // in-app browser through the same bridge (in its config, not its env).
    // `appVersion` and `edition` answer `app:info`, which the daemon serves.
    // No `backend`: nekkod serves everything itself, the desktop-only features
    // (local API server, CLI install, webhook listener, local relay, network
    // visibility) included, from what `native` tells it about the app.
    const config = { token: this.token, allowedOrigins: this.opts.origins, dataDir: this.opts.dataDir, allowBrowserControl: true, appVersion: this.opts.app.version, edition: 'desktop', native: nativeConfig(this.opts.app, process.env, this.opts.mainDir), ...(this.opts.browserBridge ? { browserBridge: this.opts.browserBridge } : {}) };
    // The config (with its token) is stdin's first line, never the
    // environment: a process's initial environment is readable by any
    // process of the same user (`ps eww`), the agent's commands included.
    // Stdin then stays open; closing it is the shutdown signal.
    const child = spawn(runtime?.path ?? daemon, ['--config-stdin'], {
      env: process.env,
      // stderr is piped rather than inherited only to keep its last lines
      // (`lastEngineError`); every line is passed on to ours unchanged.
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (runtime) {
      child.once('exit', runtime.dispose);
      // A spawn failure has no exit event.
      child.once('error', () => { if (child.pid === undefined) runtime.dispose(); });
    }
    this.child = child;
    child.stdin?.on('error', () => {});
    child.stdin?.write(`${JSON.stringify(config)}\n`);
    const startedAt = Date.now();
    this.waitingOn = null;
    // A daemon that starts but never says it is listening (wedged before
    // its ready line) is killed; the exit below restarts it with backoff.
    // The clock stops while it waits on the user (NEKKOD_WAITING) and starts
    // over once they answer.
    const readyMs = this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    const armReady = () => {
      clearTimeout(readyTimer);
      readyTimer = setTimeout(() => {
        if (this.child !== child || this.stopping || this.current || this.waitingOn) return;
        console.error(`engine: nekkod did not become ready in ${readyMs}ms; restarting it`);
        this.terminate(child);
      }, readyMs);
    };
    armReady();

    const tail: string[] = [];
    if (child.stderr) {
      createInterface({ input: child.stderr }).on('line', (line) => {
        console.error(line);
        tail.push(line);
        if (tail.length > STDERR_TAIL) tail.shift();
      });
    }

    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      if (this.stopping || this.child !== child) return;
      const waitAt = line.indexOf(DAEMON_WAITING);
      if (waitAt >= 0 && !this.current) {
        let on: unknown = null;
        try { on = (JSON.parse(line.slice(waitAt + DAEMON_WAITING.length)) as { on?: unknown }).on ?? null; } catch {}
        if (typeof on === 'string') {
          this.waitingOn = on;
          clearTimeout(readyTimer);
          console.error(`engine: nekkod is waiting on the ${on} (a macOS consent dialog?); holding the ready timeout`);
        } else {
          this.waitingOn = null;
          armReady();
          console.error('engine: nekkod is no longer waiting; ready timeout restarted');
        }
        this.waiters.forEach(w => this.armEndpointWaiter(w));
        return;
      }
      const at = line.indexOf(marker);
      if (at < 0) {
        console.log(line);
        return;
      }
      try {
        const { port } = JSON.parse(line.slice(at + marker.length)) as { port: number };
        clearTimeout(readyTimer);
        this.waitingOn = null;
        this.current = { url: `http://127.0.0.1:${port}`, token: this.token };
        const waiting = this.waiters;
        this.waiters = [];
        waiting.forEach(w => { clearTimeout(w.timer); w.resolve(this.current!); });
        const crashed = this.crashed;
        this.crashed = null;
        if (crashed) {
          const lastError = lastEngineError(crashed.tail);
          this.opts.onRecovered?.({ exit: crashed.exit, ranForMs: crashed.ranForMs, ...(lastError ? { lastError } : {}) });
        }
      } catch {
        console.error(`engine: unreadable ready line: ${line}`);
      }
    });

    child.on('error', (err) => {
      console.error(`engine: ${err.message}`);
      // A binary that could not be spawned at all (EACCES, ENOENT) emits
      // 'error' and 'close' but never 'exit'. Restarting cannot fix it:
      // report it as the reason, and the tray's Restart tries again.
      if (child.pid !== undefined || this.child !== child) return;
      clearTimeout(readyTimer);
      this.child = null;
      this.current = null;
      if (!this.stopping) this.fail(`Nekko service could not be started (${err.message}). Reinstall Nekko Agent, or check that ${daemon} can be run, then restart Nekko service from the tray.`);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(readyTimer);
      if (this.child !== child) return;
      const wasWaiting = this.waitingOn !== null;
      this.waitingOn = null;
      if (wasWaiting) this.waiters.forEach(w => this.armEndpointWaiter(w));
      this.current = null;
      this.child = null;
      if (this.stopping) return;
      if (Date.now() - startedAt > 30_000) this.backoff = 500;
      if (isMissingDllExit(code)) {
        this.fail('Nekko service could not start: Windows could not load a DLL it needs, usually the Microsoft Visual C++ Runtime. Reinstall Nekko Agent, or install the Visual C++ Redistributable, then restart Nekko service from the tray.');
        return;
      }
      if (code === LOCKED_EXIT) {
        this.fail(LOCKED_REASON);
        return;
      }
      if (code === MOVE_STOPPED_EXIT) {
        this.fail(moveStoppedReason(tail));
        return;
      }
      if (code === NEWER_LAYOUT_EXIT) {
        this.fail(NEWER_LAYOUT_REASON);
        this.opts.onNewerLayout?.(NEWER_LAYOUT_REASON);
        return;
      }
      // The first exit of a run of restarts is the one worth reporting.
      this.crashed ??= { exit: exitName(code, signal), ranForMs: Date.now() - startedAt, tail };
      console.error(`engine: nekkod exited (${signal ?? code}); restarting in ${this.backoff}ms`);
      this.restartTimer = setTimeout(() => { if (this.requested && !this.stopping) this.start(); }, this.backoff);
      this.backoff = Math.min(Math.max(this.backoff * 2, 500), MAX_BACKOFF_MS);
    });
  }

  /** Report why the engine cannot run: every waiting call gets the reason, and nothing restarts until `start()`. */
  private fail(reason: string): void {
    this.failure = reason;
    console.error(`engine: ${reason}`);
    const waiting = this.waiters;
    this.waiters = [];
    waiting.forEach(w => { clearTimeout(w.timer); w.reject(new Error(reason)); });
  }

  /** SIGTERM (nekkod shuts down gracefully, ending its children), then SIGKILL if that lingers. */
  private terminate(child: ChildProcess): void {
    child.kill('SIGTERM');
    const kill = setTimeout(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); }, KILL_AFTER_TERM_MS);
    kill.unref?.();
    child.once('exit', () => clearTimeout(kill));
  }

  /**
   * Close its stdin (the shutdown signal), SIGTERM it if it lingers (which
   * also cuts nekkod's own shutdown short), then SIGKILL it. Resolves once it
   * has exited, so a restart never races the old daemon for the data
   * directory's lock.
   */
  stop(graceMs = 6000): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.requested = false;
    this.current = null;
    clearTimeout(this.restartTimer);
    for (const waiter of this.waiters) { clearTimeout(waiter.timer); waiter.reject(new Error('Nekko service was stopped.')); }
    this.waiters = [];
    const child = this.child;
    if (!child || child.exitCode !== null) return Promise.resolve();
    this.stopPromise = new Promise<void>((resolveStop, reject) => {
      const timer = setTimeout(() => this.terminate(child), graceMs);
      const deadline = setTimeout(() => reject(new Error('Nekko service did not stop. Restart was cancelled to avoid duplicate processes.')), graceMs + KILL_AFTER_TERM_MS + 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        clearTimeout(deadline);
        resolveStop();
      });
      child.stdin?.end();
    }).finally(() => { this.stopPromise = null; });
    return this.stopPromise;
  }

  /** One call on the engine's HTTP route, for the few things main still asks it. */
  async call<T>(channel: string, ...args: unknown[]): Promise<T> {
    return this.callWithin<T>(15000, channel, ...args);
  }

  /** `call` with its own time limit, for the few that take minutes (an update's download). */
  async callWithin<T>(timeoutMs: number, channel: string, ...args: unknown[]): Promise<T> {
    const { url, token } = await this.endpoint();
    const res = await fetch(`${url}/api/${channel}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ args }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(body?.error ?? `${channel}: HTTP ${res.status}`);
    return body as T;
  }
}
