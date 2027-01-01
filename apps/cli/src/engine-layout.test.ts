import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocked.spawn }));
import { DaemonProcess, NEWER_LAYOUT_EXIT, NewerLayoutError, startNekkod } from './engine.js';

function child() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(), pid: 1234, exitCode: null, signalCode: null });
}
const MESSAGE = 'This data folder was set up by a newer version of Nekko Agent. Update the app to open it.';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  mocked.spawn.mockReset();
});

describe('a data folder a newer version set up', () => {
  it('is said plainly, with the folder, and a server engine does not restart into it', async () => {
    vi.useFakeTimers();
    const first = child();
    mocked.spawn.mockReturnValue(first);
    const lines: string[] = [];
    const daemon = new DaemonProcess({ exe: '/bin/nekkod', dataDir: '/data/nekko', restart: true, log: (l) => lines.push(l) });
    daemon.start();
    const waiting = daemon.endpoint(60_000);
    const settled = expect(waiting).rejects.toThrow(`${MESSAGE} (/data/nekko)`);
    first.emit('exit', NEWER_LAYOUT_EXIT, null);
    await settled;
    await expect(waiting).rejects.toBeInstanceOf(NewerLayoutError);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocked.spawn).toHaveBeenCalledTimes(1);
    expect(daemon.restarts).toBe(0);
    // A later call is told the same, not that the engine is shutting down.
    await expect(daemon.endpoint()).rejects.toThrow(MESSAGE);
    expect(lines).toEqual([`[nekko-agent] ${MESSAGE} (/data/nekko)`]);
    await daemon.stop();
  });

  it('reaches the CLI and the Local Web UI as that message, not wrapped in where nekkod lives', async () => {
    const first = child();
    mocked.spawn.mockReturnValue(first);
    // Any file that exists stands in for the daemon binary; spawn is mocked.
    vi.stubEnv('NEKKOD_PATH', process.execPath);
    const started = startNekkod({ here: '/nowhere', dataDir: '/data/nekko', restart: false, log: () => {} });
    await new Promise((r) => setImmediate(r));
    first.emit('exit', NEWER_LAYOUT_EXIT, null);
    const err = await started.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NewerLayoutError);
    expect((err as Error).message).toBe(`${MESSAGE} (/data/nekko)`);
  });

  it('leaves other exits as they were: a one-shot command still fails with the exit code', async () => {
    const first = child();
    mocked.spawn.mockReturnValue(first);
    const daemon = new DaemonProcess({ exe: '/bin/nekkod', dataDir: '/data/nekko', restart: false, log: () => {} });
    daemon.start();
    const waiting = expect(daemon.endpoint()).rejects.toThrow('nekkod exited (2) before it was ready');
    first.emit('exit', 2, null);
    await waiting;
  });
});
