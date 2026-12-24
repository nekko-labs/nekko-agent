import { useEffect, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';

/** The Nekko Cloud status, kept current. `refresh` also asks the service once on mount. */
export function useCloudStatus(refresh = false): [CloudStatus | null, (s: CloudStatus) => void] {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  useEffect(() => {
    let live = true;
    const take = (s: CloudStatus | null | undefined) => { if (live && s) setStatus(s); };
    void window.nekko.cloudStatus?.()?.then(take).catch(() => {});
    if (refresh) void window.nekko.cloudRefresh?.()?.then(take).catch(() => {});
    const off = window.nekko.onCloudStatus?.(take);
    return () => { live = false; off?.(); };
  }, [refresh]);
  return [status, setStatus];
}
