import { type RefObject, useEffect } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';

/** How often the Nekko Cloud page reads the device list while it is shown. */
export const DEVICE_POLL_MS = 5_000;

/**
 * A device that asks to join sends no nudge, so the computer would see it only at its next full
 * read (up to 10 minutes). While the page is shown, read the list every `every` ms instead (#4031).
 * A read still running skips the next tick. Returns the stop function.
 */
export function startDevicePoll({ every, shown, read, apply }: {
  every: number;
  shown: () => boolean;
  read: () => Promise<CloudStatus>;
  apply: (s: CloudStatus) => void;
}): () => void {
  let busy = false;
  let live = true;

  const timer = setInterval(() => {
    if (busy || !shown()) return;
    busy = true;
    read()
      .then((s) => { if (live) apply(s); })
      .catch(() => {})
      .finally(() => { busy = false; });
  }, every);

  return () => { live = false; clearInterval(timer); };
}

/** True while `el` is on screen: the window is visible and no ancestor is `hidden` (another Settings page). */
export const isShown = (el: Element | null) =>
  !!el && document.visibilityState === 'visible' && !el.closest('[hidden]');

/** Polls `sync:devices` while `on` and the element behind `probe` is shown. */
export function useDevicePoll(on: boolean, probe: RefObject<Element | null>, apply: (s: CloudStatus) => void) {
  useEffect(() => {
    if (!on) return;
    return startDevicePoll({ every: DEVICE_POLL_MS, shown: () => isShown(probe.current), read: () => window.nekko.syncDevices(), apply });
  }, [on, probe, apply]);
}
