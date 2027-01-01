/** Keep sidebar/wall metadata fresh for local events and remote lifecycle sync. */
export function startSessionSummaryRefresh(refresh: () => Promise<void>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;
  let stopped = false;
  const flush = async () => {
    timer = undefined;
    if (stopped || running) return;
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
