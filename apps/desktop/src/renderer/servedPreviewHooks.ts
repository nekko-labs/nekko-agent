import { useCallback, useEffect, useRef, useState } from 'react';
import { ALIVE_CHECK_MS, nextDevLinkPhase, PROBE_EVERY_MS, type DevLinkPhase } from './previewLiveness.js';

/**
 * Calls `onGone` when the preview server no longer has the page `id`: it keeps
 * a bounded set, and a long chat can push an older page out. Checked when the
 * window comes back and every half minute, so a card never keeps framing a
 * "Not found" (#4740). Does nothing where the host cannot say.
 */
export function useServedAlive(id: string | null, onGone: () => void): void {
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (!id || typeof window === 'undefined' || !window.nekko?.htmlPreviewAlive) return;
    let live = true;
    const run = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void window.nekko.htmlPreviewAlive!(id).then((ok) => { if (live && ok === false) gone.current(); }).catch(() => {});
    };
    const timer = setInterval(run, ALIVE_CHECK_MS);
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', run);
    return () => { live = false; clearInterval(timer); window.removeEventListener('focus', run); document.removeEventListener('visibilitychange', run); };
  }, [id]);
}

/**
 * Whether the dev server behind a localhost link is up, and the way back when
 * it is not. Probes on mount and when the window comes back. `asked` starts the
 * wait after the person asked Nekko to start it again: it probes every second
 * and a half until it answers or gives up. Where the host cannot probe
 * (Sandbox, a remote browser) the phase stays `up` and the card is the plain link.
 */
export function useDevLink(url: string, enabled: boolean): { phase: DevLinkPhase; recheck: () => void; asked: () => void } {
  const canProbe = enabled && typeof window !== 'undefined' && !!window.nekko?.probePreviewLink;
  const [phase, setPhase] = useState<DevLinkPhase>(canProbe ? 'checking' : 'up');
  const startedAt = useRef(0);
  const probe = useCallback(() => {
    if (!canProbe) return;
    void window.nekko.probePreviewLink!(url).catch(() => false).then((up) => setPhase((p) => nextDevLinkPhase(p, { type: 'probed', up })));
  }, [url, canProbe]);
  useEffect(() => {
    if (!canProbe) return;
    probe();
    window.addEventListener('focus', probe);
    return () => window.removeEventListener('focus', probe);
  }, [probe, canProbe]);
  useEffect(() => {
    if (phase !== 'starting') return;
    const timer = setInterval(() => {
      probe();
      setPhase((p) => nextDevLinkPhase(p, { type: 'tick', elapsedMs: Date.now() - startedAt.current }));
    }, PROBE_EVERY_MS);
    return () => clearInterval(timer);
  }, [phase, probe]);
  const asked = useCallback(() => { startedAt.current = Date.now(); setPhase((p) => nextDevLinkPhase(p, { type: 'asked' })); }, []);
  return { phase, recheck: probe, asked };
}
