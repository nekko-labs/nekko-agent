import { expect, it, vi } from 'vitest';
import { IpcChannels as ipc } from '@nekko-agent/shared';
import { monitorReads } from './monitorReads.js';

it('shares the transport but not mutable results or later polls', async () => {
  const invoke = vi.fn(async () => [{ loaded: true }]);
  const read = monitorReads(invoke);
  const first = read(ipc.engineModels).then(rows => { rows[0].loaded = false; });
  const second = read(ipc.engineModels);
  await first;
  expect(await second).toEqual([{ loaded: true }]);
  expect(invoke).toHaveBeenCalledTimes(1);
  await read(ipc.engineModels);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('does not share across clients, credential changes, commands or parameterized calls', async () => {
  const invoke = vi.fn(async () => null);
  let scope = 'first';
  const a = monitorReads(invoke, () => scope);
  const b = monitorReads(invoke);
  const requests = [a(ipc.engineStatus), b(ipc.engineStatus)];
  scope = 'second';
  requests.push(a(ipc.engineStatus), a(ipc.engineCancelDownload, 'id'), a(ipc.engineStatus),
    a(ipc.engineStatus, true), a(ipc.engineStatus, true), a(ipc.engineModels), a(ipc.gpuStats));
  await Promise.all(requests);
  expect(invoke).toHaveBeenCalledTimes(requests.length);
});

it('lets both callers see an error and retries on the next turn', async () => {
  const invoke = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(7);
  const read = monitorReads(invoke);
  const results = await Promise.allSettled([read(ipc.systemStats), read(ipc.systemStats)]);
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(await read(ipc.systemStats)).toBe(7);
});
