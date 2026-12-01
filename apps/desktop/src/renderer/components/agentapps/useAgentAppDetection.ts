import { useCallback, useEffect, useState } from 'react';
import { AGENT_APPS, type AgentAppDetection } from '@nekko-agent/shared';

/**
 * Which agent apps are installed. The daemon runs `<bin> --version` for each,
 * which starts the apps' own binaries, so the answer is kept for a while and
 * only looked up again when the window gets focus back (an install or an
 * update happens in a terminal, then the person returns here).
 */
const FRESH_MS = 15_000;

let cache: { at: number; byId: Record<string, AgentAppDetection> } | null = null;
let inflight: Promise<Record<string, AgentAppDetection>> | null = null;

export function readAgentAppDetection(force = false): Promise<Record<string, AgentAppDetection>> {
  if (!force && cache && Date.now() - cache.at < FRESH_MS) return Promise.resolve(cache.byId);
  inflight ??= window.nekko
    .detectAgentApps(AGENT_APPS.filter((a) => a.bin).map((a) => ({ id: a.id, bin: a.bin })))
    .then((rows) => {
      // An older daemon without the channel answers nothing useful: every app then reads as not installed, which is wrong, so fail instead.
      if (!Array.isArray(rows)) throw new Error('Agent app detection is not available');
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      cache = { at: Date.now(), byId };
      return byId;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Forget what was found, so the next read asks the daemon (after an install in a terminal). */
export function forgetAgentAppDetection(): void {
  cache = null;
}

export function useAgentAppDetection() {
  const [found, setFound] = useState<Record<string, AgentAppDetection> | undefined>(cache?.byId);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback((force = false) => {
    readAgentAppDetection(force).then((byId) => { setFound(byId); setFailed(false); }, () => setFailed(true));
  }, []);
  useEffect(() => {
    refresh();
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);
  return { found, failed, refresh: () => refresh(true) };
}
