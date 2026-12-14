import { useEffect, useState } from 'react';
import { pluginConnectorsFrom, pluginHooksFrom, type PluginContribution, type PluginHookRow, type PluginMcpConnector } from '@nekko-agent/shared';

/**
 * The connectors the plugins that are on bring (#4329), read from
 * `plugins:contributions` each time a list shows and never copied into
 * settings: turning the plugin off or removing it takes them away.
 */
export function usePluginConnectors(): PluginMcpConnector[] {
  return usePluginPieces(pluginConnectorsFrom);
}

/** The hooks the plugins that are on bring (#4330), the same way. */
export function usePluginHooks(): PluginHookRow[] {
  return usePluginPieces(pluginHooksFrom);
}

function usePluginPieces<T>(pick: (items: PluginContribution[]) => T[]): T[] {
  const [list, setList] = useState<T[]>([]);
  useEffect(() => {
    let live = true;
    window.nekko.pluginContributions()
      .then(({ items }) => { if (live) setList(pick(items)); })
      // An engine without plugins (an older one, a remote one) brings none.
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [pick]);
  return list;
}
