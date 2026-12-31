import { runningSessionIds } from './liveRuns.js';
import { useStore } from './store.js';
import { localAgentStarts } from './workingAgents.js';

/** Whether an agent on this computer is running or waiting for an answer. Unknown counts as busy. */
export async function agentsBusy(): Promise<boolean> {
  if (localAgentStarts().length > 0 || runningSessionIds().length > 0) return true;

  const [running, pending] = await Promise.all([
    window.nekko.runningSessions().catch(() => null),
    window.nekko.pendingInput().catch(() => null),
  ]);

  return !running || !pending || running.length > 0 || Object.keys(pending).length > 0;
}

/** Whether a screen that opens by itself would interrupt: an agent is busy, or another dialog is up. */
export async function busyNow(): Promise<boolean> {
  if (useStore.getState().onboardingOpen || document.querySelector('[aria-modal="true"]')) return true;

  return agentsBusy();
}
