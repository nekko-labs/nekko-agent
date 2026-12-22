import { expect, it, vi } from 'vitest';
import { IpcChannels, type NekkoApi } from '@nekko-agent/shared';
import { engineCalls } from './engineCalls.js';

it('requests opt-in follow-ups with a default desktop summary listing', async () => {
  const rows = [{ id: 's1', replyFollowUps: [{ kind: 'suggestion', text: 'Review the example.' }] }];
  const call = vi.fn(async () => rows);
  const api: Pick<NekkoApi, 'listSessionSummaries'> = engineCalls(call);

  expect(await api.listSessionSummaries()).toEqual(rows);
  expect(call).toHaveBeenCalledExactlyOnceWith(IpcChannels.sessionsSummaries, null, true);
});

it('keeps review migration in the first argument and does not opt in on full listings', async () => {
  const call = vi.fn(async () => []);
  const api = engineCalls(call);
  const review = { start: 1, seen: { s1: [10, 'a1'] as [number, string] } };

  await api.listSessionSummaries(review);
  await api.listSessions();
  expect(call).toHaveBeenNthCalledWith(1, IpcChannels.sessionsSummaries, review, true);
  expect(call).toHaveBeenNthCalledWith(2, IpcChannels.sessionsList);
});
