import { typingNow } from './typingNow.js';

/** How long the list may wait for a pause in typing. Statuses don't wait: they come from the events themselves. */
export const TYPING_WAIT_MAX_MS = 2000;
const TYPING_RECHECK_MS = 250;

/** Keep sidebar/wall metadata fresh for local events and remote lifecycle sync. */
export function startSessionSummaryRefresh(refresh: () => Promise<void>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;
  let stopped = false;
  let waitingSince: number | undefined;
  const flush = async () => {
    timer = undefined;
    if (stopped || running) return;
    // Reading and comparing the whole list holds the thread a keystroke needs.
    waitingSince ??= Date.now();
    if (typingNow() && Date.now() - waitingSince < TYPING_WAIT_MAX_MS) {
      timer = setTimeout(() => void flush(), TYPING_RECHECK_MS);
      return;
    }
    waitingSince = undefined;
    pending = false;
    running = true;
    try { await refresh(); } catch { /* The next event or manual refresh catches up. */ }
    finally {
      running = false;
      if (!stopped && pending && timer === undefined) timer = setTimeout(() => void flush(), 100);
    }
  };
  const invalidate = () => {
    if (stopped) return;
    pending = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void flush(), 100);
  };
  const off = window.nekko.onAgentEvent((event) => {
    if (['done', 'error', 'session_meta', 'claude_code_background'].includes(event.type)) invalidate();
  });
  let metadataVersion = 0;
  let lastPull: number | null = null;
  const offCloud = window.nekko.onCloudStatus?.(({ sync }) => {
    if (sync.phase === 'syncing') return;
    // A lifecycle-only pull changes no transcript. A home transcript can also
    // carry the winning archive decision. Idle syncs need no list read.
    const version = sync.chatMetadataVersion ?? 0;
    if (version !== metadataVersion || (sync.pulled > 0 && lastPull !== sync.lastSyncAt)) invalidate();
    metadataVersion = version;
    lastPull = sync.lastSyncAt;
  });
  return () => { stopped = true; off(); offCloud?.(); if (timer !== undefined) clearTimeout(timer); };
}
