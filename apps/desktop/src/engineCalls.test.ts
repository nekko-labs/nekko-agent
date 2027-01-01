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

it.each(['unknown channel chat:photoReceipts', 'Unknown channel: chat:photoReceipts'])('omits receipts for legacy replies: %s', async (message) => {
  const call = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValueOnce(null);
  const api = engineCalls(call);
  const supported = await api.photoReceipts();
  expect(supported).toBe(false);
  const turn = { sessionId: 's', prompt: 'cat', params: { modelId: 'm' } } as Parameters<typeof api.generateImageTurn>[0];
  await api.generateImageTurn({ ...turn, ...(supported ? { clientMessageId: 'receipt' } : {}) });
  expect(call).toHaveBeenLastCalledWith(IpcChannels.chatGenerateImage, turn);
});

it('does not treat a disconnected host as a legacy host', async () => {
  await expect(engineCalls(vi.fn().mockRejectedValue(new Error('offline'))).photoReceipts()).rejects.toThrow('offline');
});

it('requests only Photo settings without expanding picture blobs', async () => {
  const call = vi.fn(async () => null);
  await engineCalls(call).photoSettings('s');
  expect(call).toHaveBeenCalledExactlyOnceWith(IpcChannels.sessionGet, 's', { pictures: 'refs', photoSettings: true });
});

it('checks Photo admission without requesting inline history', async () => {
  const call = vi.fn(async () => ({ clientMessageIds: ['saved'] }));
  expect(await engineCalls(call).photoReceiptIds('s')).toEqual(['saved']);
  expect(call).toHaveBeenCalledExactlyOnceWith(IpcChannels.sessionGet, 's', { pictures: 'refs', photoReceipts: true });
});
