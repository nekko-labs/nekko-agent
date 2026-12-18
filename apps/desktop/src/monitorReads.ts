import { IpcChannels } from '@nekko-agent/shared';

const snapshots = new Set<string>([
  IpcChannels.engineStatus, IpcChannels.engineModels, IpcChannels.engineDownloads,
  IpcChannels.gpuStats, IpcChannels.systemStats,
]);

/** Share only the synchronous fan-out from a render, never the next poll.
 * Each bridge owns its batch. Any other call is a barrier, even before it resolves. */
export function monitorReads(invoke: (channel: string, ...args: unknown[]) => Promise<any>, scope?: () => string) {
  let owner: string | undefined;
  const batch = new Map<string, Promise<any>>();
  return (channel: string, ...args: unknown[]) => {
    if (args.length || !snapshots.has(channel)) {
      batch.clear();
      return invoke(channel, ...args);
    }
    const current = scope?.();
    if (current !== owner) batch.clear();
    const pending = batch.get(channel);
    if (pending) return pending.then(value => structuredClone(value));
    if (!batch.size) {
      owner = current;
      queueMicrotask(() => { batch.clear(); owner = undefined; });
    }
    const read = invoke(channel);
    batch.set(channel, read);
    // Let duplicate readers clone before the first consumer can mutate the original.
    return read.then(value => value);
  };
}
