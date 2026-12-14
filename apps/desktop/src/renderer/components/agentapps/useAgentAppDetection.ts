import { useState } from 'react';
import type { AgentAppDef, AgentAppDetection, AppConfigStatus } from '@nekko-agent/shared';

type Check = 'pending' | 'failed' | { found: AgentAppDetection; writer?: AppConfigStatus | false };

/** No mount or focus checks. A click inspects only the named row, including its config. */
export function useAgentAppDetection() {
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const refresh = async (app: AgentAppDef) => {
    const { id, bin } = app;
    if (!bin || checks[id] === 'pending') return;
    const set = (value: Check) => setChecks((current) => ({ ...current, [id]: value }));
    set('pending');
    try {
      const [found] = await window.nekko.detectAgentApps([{ id, bin }]);
      if (found?.id !== id || typeof found.installed !== 'boolean') throw new Error('No metadata');
      const writer = found.installed && app.models.kind === 'config-file'
        ? await window.nekko.appConfigStatus(id).catch(() => false as const)
        : undefined;
      set({ found, writer });
    } catch {
      set('failed');
    }
  };
  return { checks, refresh };
}
