import { describe, expect, it, vi } from 'vitest';
import type { CloudStatus } from '@nekko-agent/shared';
import { refreshAgentData } from './refreshAgentData.js';

function fixture(phase: CloudStatus['sync']['phase'] = 'idle') {
  const status = (p: CloudStatus['sync']['phase']) => ({ signedIn: true, account: { canSync: true }, sync: { enabled: p !== 'paused', phase: p } }) as CloudStatus;
  return {
    cloudStatus: vi.fn(async () => status(phase)), syncNow: vi.fn(async () => status('idle')),
    refreshConnectedActivity: vi.fn(async (): Promise<string[]> => []),
    runningSessions: vi.fn(async () => ['@laptop:chat']), pendingInput: vi.fn(async () => ({})),
  };
}

describe('Agents refresh', () => {
  it('reloads the list after both sources were checked', async () => {
    const bridge = fixture();
    const refresh = vi.fn(async () => {
      expect(bridge.syncNow).toHaveBeenCalledOnce();
      expect(bridge.refreshConnectedActivity).toHaveBeenCalledOnce();
    });
    expect(await refreshAgentData(bridge, refresh)).toEqual({ warnings: [], running: ['@laptop:chat'], pending: [], synced: true });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(['paused', 'off', 'awaiting-approval', 'needs-join'] as const)('does not run sync when %s', async phase => {
    const bridge = fixture(phase);
    const result = await refreshAgentData(bridge, async () => {});
    expect(bridge.syncNow).not.toHaveBeenCalled();
    expect(result).toMatchObject({ synced: false, running: ['@laptop:chat'] });
  });

  it('still reloads activity and reports cloud errors and unavailable computers', async () => {
    const bridge = fixture();
    bridge.syncNow.mockRejectedValueOnce(new Error('Network error'));
    bridge.refreshConnectedActivity.mockResolvedValueOnce(['Laptop']);
    const result = await refreshAgentData(bridge, async () => {});
    expect(result.warnings).toEqual([expect.stringContaining('Network error'), expect.stringContaining('Laptop')]);
    expect(result.running).toEqual(['@laptop:chat']);
  });

  it('gives the button back when a source never answers', async () => {
    vi.useFakeTimers();
    try {
      const bridge = fixture();
      const never = () => new Promise<never>(() => {});
      bridge.refreshConnectedActivity.mockImplementationOnce(never);
      bridge.syncNow.mockImplementationOnce(never);
      const done = refreshAgentData(bridge, async () => {}, 1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await done;
      expect(result.warnings).toEqual(['Cloud sync is still running and will finish in the background.', 'Connected computers took too long to answer.']);
      expect(result).toMatchObject({ synced: false, running: ['@laptop:chat'] });
    } finally {
      vi.useRealTimers();
    }
  });
});
