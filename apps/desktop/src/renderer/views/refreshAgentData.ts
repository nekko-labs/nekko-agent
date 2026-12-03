import { cloudError, type NekkoApi } from '@nekko-agent/shared';

type RefreshBridge = Pick<NekkoApi, 'cloudStatus' | 'syncNow' | 'refreshConnectedActivity' | 'runningSessions' | 'pendingInput'>;

/** How long the refresh button waits on any one source before it gives the button back. */
export const REFRESH_DEADLINE_MS = 30_000;

class StillRunning extends Error {}

/** `work`, or a `StillRunning` rejection once `ms` pass. The work itself carries on. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StillRunning()), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Cloud sync and live activity are independent. A failure on either path must
 * not hide the other, and a source that never answers must not hold the
 * button: each one gets `deadlineMs`, then counts as not refreshed.
 */
export async function refreshAgentData(bridge: RefreshBridge, refreshSessions: () => Promise<void>, deadlineMs = REFRESH_DEADLINE_MS) {
  const [cloud, computers] = await Promise.allSettled([
    within((async () => {
      const { signedIn, account, sync } = await bridge.cloudStatus();
      if (!signedIn || !account?.canSync || !sync.enabled || !['idle', 'syncing', 'error'].includes(sync.phase)) return false;
      const result = await bridge.syncNow();
      return result.sync.phase === 'idle';
    })(), deadlineMs),
    within((async () => bridge.refreshConnectedActivity())(), deadlineMs),
  ]);
  const warnings: string[] = [];
  if (cloud.status === 'rejected') warnings.push(cloud.reason instanceof StillRunning ? 'Cloud sync is still running and will finish in the background.' : `Cloud sync couldn’t refresh: ${cloudError(cloud.reason)}`);
  if (computers.status === 'rejected') warnings.push(computers.reason instanceof StillRunning ? 'Connected computers took too long to answer.' : 'Couldn’t check connected computers.');
  else if (computers.value.length) warnings.push(`Couldn’t refresh: ${computers.value.join(', ')}. Check Settings → Computers.`);
  const [sessions, running, pending] = await Promise.allSettled([
    within(Promise.resolve().then(refreshSessions), deadlineMs),
    within((async () => bridge.runningSessions())(), deadlineMs),
    within((async () => bridge.pendingInput())(), deadlineMs),
  ]);
  if ([sessions, running, pending].some(result => result.status === 'rejected')) warnings.push('Couldn’t refresh all agent activity.');
  return {
    warnings,
    synced: cloud.status === 'fulfilled' && cloud.value,
    running: running.status === 'fulfilled' ? running.value : [],
    pending: pending.status === 'fulfilled' ? Object.keys(pending.value ?? {}) : [],
  };
}
