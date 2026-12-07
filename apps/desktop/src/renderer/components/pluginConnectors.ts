import { useEffect, useState } from 'react';
import { pluginConnectorsFrom, type PluginMcpConnector } from '@nekko-agent/shared';

/**
 * The connectors the plugins that are on bring (#4329), read from
 * `plugins:contributions` each time a list shows and never copied into
 * settings: turning the plugin off or removing it takes them away.
 */
export function usePluginConnectors(): PluginMcpConnector[] {
  const [list, setList] = useState<PluginMcpConnector[]>([]);
  useEffect(() => {
    let live = true;
    window.nekko.pluginContributions()
      .then(({ items }) => { if (live) setList(pluginConnectorsFrom(items)); })
      // An engine without plugins (an older one, a remote one) brings none.
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, []);
  return list;
}
