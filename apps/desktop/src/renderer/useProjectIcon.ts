import { useEffect, useState } from 'react';
import type { WorkspaceIcon } from '@nekko-agent/shared';

/**
 * A project's icon from its repo (`workspace:icon`), shared by every row that
 * shows the project so a column of twenty chats asks once. An answer is kept
 * for a couple of minutes, so a newly committed icon shows up without a restart.
 */
const FRESH_MS = 2 * 60_000;
type Entry = { icon: WorkspaceIcon | null; at: number; pending?: Promise<WorkspaceIcon | null> };
const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();

function load(id: string): void {
  const entry = cache.get(id);
  if (entry?.pending || (entry && Date.now() - entry.at < FRESH_MS)) return;
  const api = typeof window === 'undefined' ? undefined : window.nekko?.getWorkspaceIcon;
  if (!api) return;
  const pending = api(id).catch(() => null);
  cache.set(id, { icon: entry?.icon ?? null, at: entry?.at ?? 0, pending });
  void pending.then((icon) => {
    if (cache.get(id)?.pending !== pending) return;
    cache.set(id, { icon, at: Date.now() });
    for (const l of listeners) l();
  });
}

/** The project's icon, or null while it loads or when it has none. */
export function useProjectIcon(projectId: string | undefined): WorkspaceIcon | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!projectId) return;
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    load(projectId);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return projectId ? cache.get(projectId)?.icon ?? null : null;
}

/** After a confirmed publish, refresh the shared repository default. */
export function refreshProjectIcon(projectId: string): void {
  const icon = cache.get(projectId)?.icon ?? null;
  cache.set(projectId, { icon, at: 0 });
  load(projectId);
}

/** For tests: forget every answer. */
export function clearProjectIconCache(): void {
  cache.clear();
}
