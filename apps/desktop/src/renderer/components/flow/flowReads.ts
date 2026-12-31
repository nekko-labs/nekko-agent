import { useStore } from '../../store.js';

/** A slow computer may still be replying when the page opens again. Share only
 * outstanding reads, never settled results, across visits in the same profile. */
export function pendingRead<T>(read: (id: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (id = '') => {
    const key = JSON.stringify([useStore.getState().settings?.activeProfileId, id]);
    const existing = pending.get(key);
    if (existing) return existing;
    const request = read(id).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

export const readWorkflows = pendingRead(() => window.nekko.listWorkflows());
export const readTasks = pendingRead(() => window.nekko.listTasks());
export const readRunners = pendingRead(async () => await window.nekko.listRunners?.() ?? []);
