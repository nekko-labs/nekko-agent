import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudStatus } from '@nekko-agent/shared';
import { startDevicePoll } from './devicePoll.js';

const status = { signedIn: true } as CloudStatus;

describe('the Nekko Cloud page reads the device list while it is shown (#4031)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads every interval and applies what comes back', async () => {
    const read = vi.fn(async () => status);
    const apply = vi.fn();
    const stop = startDevicePoll({ every: 5_000, shown: () => true, read, apply });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(status);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('stays quiet while the page is hidden', async () => {
    let shown = false;
    const read = vi.fn(async () => status);
    const stop = startDevicePoll({ every: 5_000, shown: () => shown, read, apply: () => {} });

    await vi.advanceTimersByTimeAsync(15_000);
    expect(read).not.toHaveBeenCalled();
    shown = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(1);
    stop();
  });

  it('skips a tick while a read is still running, and survives a failed read', async () => {
    let finish: (s: CloudStatus) => void = () => {};
    const read = vi.fn()
      .mockImplementationOnce(() => new Promise<CloudStatus>((r) => { finish = r; }))
      .mockImplementationOnce(async () => { throw new Error('offline'); })
      .mockImplementation(async () => status);
    const apply = vi.fn();
    const stop = startDevicePoll({ every: 5_000, shown: () => true, read, apply });

    await vi.advanceTimersByTimeAsync(15_000);
    expect(read).toHaveBeenCalledTimes(1);
    finish(status);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(apply).toHaveBeenCalledTimes(2);
    stop();
  });

  it('applies nothing that lands after it stopped', async () => {
    let finish: (s: CloudStatus) => void = () => {};
    const read = vi.fn(() => new Promise<CloudStatus>((r) => { finish = r; }));
    const apply = vi.fn();
    const stop = startDevicePoll({ every: 5_000, shown: () => true, read, apply });

    await vi.advanceTimersByTimeAsync(5_000);
    stop();
    finish(status);
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).not.toHaveBeenCalled();
  });
});
