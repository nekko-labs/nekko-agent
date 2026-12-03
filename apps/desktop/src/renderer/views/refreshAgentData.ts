import { cloudError, type NekkoApi } from '@nekko-agent/shared';

type RefreshBridge = Pick<NekkoApi, 'cloudStatus' | 'syncNow' | 'refreshConnectedActivity' | 'runningSessions' | 'pendingInput'>;

/** Cloud sync and live activity are independent. A failure on either path must not hide the other. */
export async function refreshAgentData(bridge: RefreshBridge, refreshSessions: () => Promise<void>) {
  const [cloud, computers] = await Promise.allSettled([
    (async () => {
      const { signedIn, account, sync } = await bridge.cloudStatus();
      if (!signedIn || !account?.canSync || !sync.enabled || !['idle', 'syncing', 'error'].includes(sync.phase)) return false;
      const result = await bridge.syncNow();
      return result.sync.phase === 'idle';
    })(),
    (async () => bridge.refreshConnectedActivity())(),
  ]);
  const warnings: string[] = [];
  if (cloud.status === 'rejected') warnings.push(`Cloud sync couldn’t refresh: ${cloudError(cloud.reason)}`);
  if (computers.status === 'rejected') warnings.push('Couldn’t check connected computers.');
  else if (computers.value.length) warnings.push(`Couldn’t refresh: ${computers.value.join(', ')}. Check Settings → Computers.`);
  const [sessions, running, pending] = await Promise.allSettled([
    Promise.resolve().then(refreshSessions),
    (async () => bridge.runningSessions())(),
    (async () => bridge.pendingInput())(),
  ]);
  if ([sessions, running, pending].some(result => result.status === 'rejected')) warnings.push('Couldn’t refresh all agent activity.');
  return {
    warnings,
    synced: cloud.status === 'fulfilled' && cloud.value,
    running: running.status === 'fulfilled' ? running.value : [],
    pending: pending.status === 'fulfilled' ? Object.keys(pending.value ?? {}) : [],
  };
}
