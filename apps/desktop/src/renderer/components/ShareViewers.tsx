import React, { useEffect, useState } from 'react';
import { liveHere, shareRecord } from '../shareService.js';

// Only mounted by open files, never the cards in a Library grid. A closed or
// hidden reader stops renewing; the server forgets the lease after 15 seconds.
function usePresence(path?: string, sharedId?: string) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!path && !sharedId) return;
    let stopped = false, busy = false;
    const visit = crypto.randomUUID();
    async function tick() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        if (sharedId) {
          await window.nekko.cloudApi('POST', '/v1/s/' + sharedId + '/viewers', { visit });
        } else if (path) {
          const id = shareRecord(path)?.id;
          const data = id && !liveHere(id) ? await window.nekko.cloudApi('GET', '/v1/shares/' + id + '/viewers') as { viewers: string[] } : null;
          if (!stopped) setNames(old => data?.viewers ?? (old.length ? [] : old));
        }
      } catch {
        // Older services and offline copies are still readable.
        if (!stopped) setNames(old => old.length ? [] : old);
      } finally { busy = false; }
    }
    void tick();
    const timer = setInterval(tick, sharedId ? 5000 : 3000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [path, sharedId]);
  return names;
}

export function useViewing(id?: string) { usePresence(undefined, id); }

export function ShareViewers({ path }: { path: string }) {
  const names = usePresence(path);
  if (!names.length) return null;
  const label = 'Viewing now: ' + names.join(', ');
  return <span data-viewers role="img" aria-label={label} title={label} className="flex shrink-0 -space-x-1">
    {names.slice(0, 3).map((name, i) => <span key={i} className="grid size-6 place-items-center rounded-full bg-accent-soft text-2xs font-semibold text-ink ring-2 ring-surface">
      {name === 'Anonymous' ? '?' : name.split(/[@.\s]+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}
    </span>)}
    {names.length > 3 && <span className="pl-2 text-xs text-ink-soft">+{names.length - 3}</span>}
  </span>;
}
