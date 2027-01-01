import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentWatchView } from '@nekko-agent/shared';
import { cancelWatching, WatchingActions } from './WatchingActions.js';

const watch = (id: string, status: AgentWatchView['status'] = 'active') => ({ id, status } as AgentWatchView);
const fixture = () => ({ listAgentWatches: vi.fn(async (_id: string) => [watch('one'), watch('two'), watch('old', 'cancelled')]), cancelAgentWatch: vi.fn(async (_id: string, _watch: string) => {}) });

describe('Watching actions', () => {
  it('cancels only the selected watch', async () => {
    const api = fixture();
    await cancelWatching(api, 'chat', 'two');
    expect(api.cancelAgentWatch.mock.calls).toEqual([['chat', 'two']]);
  });
  it('cancels all active watches to mark done, without touching watch history', async () => {
    const api = fixture();
    await cancelWatching(api, 'chat');
    expect(api.cancelAgentWatch.mock.calls).toEqual([['chat', 'one'], ['chat', 'two']]);
  });
  it('reports a failed cancellation when its watch is still active', async () => {
    const api = fixture();
    api.cancelAgentWatch.mockRejectedValueOnce(new Error('offline'));
    await expect(cancelWatching(api, 'chat')).rejects.toThrow('could not be cancelled');
    expect(api.cancelAgentWatch).toHaveBeenCalledTimes(2);
  });
  it('accepts a watch that finished while the cancellation was in flight', async () => {
    const api = fixture();
    api.cancelAgentWatch.mockRejectedValueOnce(new Error('no longer active'));
    api.listAgentWatches.mockResolvedValueOnce([watch('one')]).mockResolvedValueOnce([]);
    await expect(cancelWatching(api, 'chat')).resolves.toBeUndefined();
  });
  it('cancels a Claude Code background watcher by its id, like any other', async () => {
    const api = fixture();
    api.listAgentWatches.mockResolvedValue([{ ...watch('toolu_1'), kind: 'background', name: 'Wait for the deploy' }]);
    await cancelWatching(api, 'chat', 'toolu_1');
    expect(api.cancelAgentWatch.mock.calls).toEqual([['chat', 'toolu_1']]);
  });
  it('never offers Done when a provider background watch remains', () => {
    const props = { sessionId: 'chat', onChanged: async () => {} };
    expect(renderToStaticMarkup(<WatchingActions {...props} canMarkDone={true} />)).toContain('Mark as done');
    const background = renderToStaticMarkup(<WatchingActions {...props} canMarkDone={false} />);
    expect(background).toContain('Cancel watchers');
    expect(background).not.toContain('Mark as done');
  });
});
