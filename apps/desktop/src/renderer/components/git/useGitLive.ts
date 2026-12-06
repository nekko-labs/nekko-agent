import { useEffect, useRef } from 'react';
import { useStore } from '../../store.js';
import { useVisibleInterval } from '../../visibleInterval.js';
import { PRS_REFRESH_MS, useGitPanel } from './gitPanelStore.js';

/**
 * Keeps the Git list fresh while a Git surface is on screen: read on mount,
 * every minute while the window is visible, and again when a Git connector is
 * connected or disconnected. The cleanup check starts once, in the background.
 */
export function useGitLive(): void {
  const load = useGitPanel((s) => s.load);
  const checkHygiene = useGitPanel((s) => s.checkHygiene);
  const gitConnectors = useStore((s) => (s.settings?.connectors ?? [])
    .filter((c) => (c.kind === 'github' || c.kind === 'gitlab') && c.connected)
    .map((c) => c.kind).sort().join(','));
  const seen = useRef<string | null>(null);
  useEffect(() => {
    // The first value only records what is connected; a later change reads afresh.
    const changed = seen.current !== null && seen.current !== gitConnectors;
    seen.current = gitConnectors;
    void load(changed);
  }, [gitConnectors, load]);
  useEffect(() => { if (!useGitPanel.getState().hygiene) void checkHygiene(false); }, [checkHygiene]);
  useVisibleInterval(() => void load(), PRS_REFRESH_MS);
}
