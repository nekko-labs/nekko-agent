import React, { useState, type ReactNode } from 'react';
import { PLUGIN_LEVELS, toolAllowedOffline, type ChatMode, type InstalledPlugin, type PluginMcpConnector, type Session } from '@nekko-agent/shared';
import { BrainCircuitIcon } from '../../gentleface-icons.js';
import { CodeIcon, FolderIcon, GlobeIcon, InfoIcon, PlugIcon, RouteIcon, StarIcon, TrashIcon } from '../../icons.js';
import { useStore } from '../../store.js';
import { msg, tx } from '../../texts.js';
import { TOOL_INFO, mcpToolParts, toolGroup, toolMatchesQuery, toolOwnLabel, type ToolGroupId } from '../toolPresentation.js';
import { ConfirmButton, Fact, Find, Group, IconButton, Switch } from './parts.js';

export interface Tool { name: string; description: string }

const BUILT_IN: ReadonlyArray<{ id: ToolGroupId; label: string; icon: ReactNode }> = [
  { id: 'files', label: msg('Files'), icon: <FolderIcon /> },
  { id: 'run', label: msg('Commands'), icon: <CodeIcon /> },
  { id: 'web', label: msg('Web and screen'), icon: <GlobeIcon /> },
  { id: 'media', label: msg('Pictures and clips'), icon: <StarIcon /> },
  { id: 'team', label: msg('Planning and agents'), icon: <RouteIcon /> },
  { id: 'memory', label: msg('Memory and chats'), icon: <BrainCircuitIcon /> },
];

export interface ToolSource { id: string; name: string; /** The plugin that brought it. */ pluginId?: string; tools: Tool[] }

/**
 * The tools as the panel groups them: those a plugin added, by plugin, then the
 * built-in ones by what they are for. Tools of an MCP server in Settings belong
 * to that app, under Apps, and are left out.
 */
export function groupTools(tools: readonly Tool[], plugins: readonly PluginMcpConnector[], servers: readonly { id: string }[]): { added: ToolSource[]; builtIn: { id: ToolGroupId; label: string; icon: ReactNode; tools: Tool[] }[] } {
  const added = new Map<string, ToolSource>();
  const own: Tool[] = [];
  for (const t of tools) {
    const mcp = mcpToolParts(t.name);
    if (!mcp) { own.push(t); continue; }
    if (servers.some((s) => s.id === mcp.server)) continue;
    const plugin = plugins.find((p) => p.serverId === mcp.server);
    const id = plugin?.pluginId ?? mcp.server;
    const source = added.get(id) ?? { id, name: plugin?.pluginName ?? mcp.server, pluginId: plugin?.pluginId, tools: [] };
    source.tools.push(t);
    added.set(id, source);
  }
  return { added: [...added.values()], builtIn: BUILT_IN.map((g) => ({ ...g, tools: own.filter((t) => toolGroup(t.name) === g.id) })).filter((g) => g.tools.length > 0) };
}

/** The servers of plugins removed in this run of the app. */
export const removedServers = new Set<string>();
/**
 * The engine lists a removed plugin's tools until it next syncs its servers, and asking it to would start every
 * one of them. A server of the person's own, or of a plugin installed again, may have the same id: its tools stay.
 */
export const withoutRemoved = <T extends { name: string }>(tools: readonly T[], plugins: readonly { serverId: string }[], servers: readonly { id: string }[]): T[] => tools.filter((t) => {
  const server = mcpToolParts(t.name)?.server;
  return !server || !removedServers.has(server) || servers.some((s) => s.id === server) || plugins.some((p) => p.serverId === server);
});

/** Whether a tool is on in this chat, and why it cannot be when it cannot. */
export function toolState(session: Session, name: string): { on: boolean; locked?: 'internet' | 'app' } {
  if (session.offline && !toolAllowedOffline(name)) return { on: false, locked: 'internet' };
  const mcp = mcpToolParts(name);
  if (mcp && session.disabledMcpServers?.includes(mcp.server)) return { on: false, locked: 'app' };
  return { on: !session.disabledTools?.includes(name) };
}

/** The write that turns tools on or off in this chat. */
export const toolsPatch = (session: Session, names: readonly string[], on: boolean): Partial<Session> => {
  const off = new Set(session.disabledTools ?? []);
  for (const n of names) if (on) off.delete(n); else off.add(n);
  return { disabledTools: [...off] };
};

/** When the agent stops to ask before this tool, under the chat's approvals. */
export function asksFirst(name: string, mode: ChatMode): string {
  if (mode === 'yolo') return tx('Never');
  const info = TOOL_INFO[name];
  if (info && !info.changes && !info.online && !info.asks) return tx('No, it only reads');
  if (name === 'capture') return tx('Every time');
  return mode === 'ask' && (info?.asks === 'always' || name.startsWith('mcp__')) ? tx('Every time') : tx('When it matters');
}

/** What a tool does: in our words when built in, else as it describes itself. */
const toolAbout = (t: Tool) => { const own = TOOL_INFO[t.name]?.about; return own ? tx(own) : t.description; };

/** `told`: with the tool's own description under its name. */
export function ToolRow({ session, tool, onSet, onOpen, selected, told }: { session: Session; tool: Tool; onSet: (names: string[], on: boolean) => void; onOpen: () => void; selected?: boolean; told?: boolean }) {
  const { on, locked } = toolState(session, tool.name);
  const label = toolOwnLabel(tool.name);
  const text = <><span className="cfg-t">{label}</span>{locked && <span className="cfg-s">{locked === 'internet' ? tx('Needs the internet') : tx('Its app is off in this chat')}</span>}{told && !locked && tool.description && <span className="cfg-s is-told">{tool.description}</span>}</>;
  return <div className="cfg-row cfg-tool" data-tool-name={tool.name} data-on={selected || undefined}>
    <button type="button" className="cfg-hit is-text" onClick={onOpen} title={toolAbout(tool)}>{text}</button>
      <IconButton label={tx('About {name}', { name: label })} title={tx('What this does')} onClick={onOpen}><InfoIcon aria-hidden="true" /></IconButton>
    <Switch on={on} label={label} disabled={!!locked} onClick={() => onSet([tool.name], !on)} />
  </div>;
}

const counted = (session: Session, tools: readonly Tool[]) => {
  const on = tools.filter((t) => toolState(session, t.name).on).length;
  return on === tools.length ? String(on) : tx('{n} of {total}', { n: on, total: tools.length });
};

export function ToolsPanel({ session, tools, plugins, servers, onSet, onOpen, openTool, elsewhere, onRemovePlugin }: {
  session: Session; tools: readonly Tool[]; plugins: readonly PluginMcpConnector[]; servers: readonly { id: string }[];
  onSet: (names: string[], on: boolean) => void; onOpen: (name: string) => void; openTool?: string; elsewhere?: string; onRemovePlugin: (id: string, name: string) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string[] | null>(null);
  const { added, builtIn } = groupTools(tools, plugins, servers);
  const all = [...added.flatMap((a) => a.tools), ...builtIn.flatMap((g) => g.tools)];
  // What the person added is open from the start: it is what they came to check.
  const isOpen = (id: string) => (open ?? added.map((a) => `+${a.id}`)).includes(id);
  const flip = (id: string) => setOpen((o) => { const now = o ?? added.map((a) => `+${a.id}`); return now.includes(id) ? now.filter((x) => x !== id) : [...now, id]; });
  const row = (t: Tool) => <ToolRow key={t.name} session={session} tool={t} onSet={onSet} onOpen={() => onOpen(t.name)} selected={openTool === t.name} />;
  const allButton = (list: Tool[], label: string) => {
    const can = list.filter((t) => !toolState(session, t.name).locked).map((t) => t.name);
    if (can.length < 2) return null;
    const on = can.every((n) => toolState(session, n).on);
    return <button type="button" className="cfg-b" onClick={() => onSet(can, !on)} aria-label={on ? tx('Turn off all tools: {group}', { group: label }) : tx('Turn on all tools: {group}', { group: label })}>{on ? tx('All off') : tx('All on')}</button>;
  };
  const found = query.trim() ? all.filter((t) => toolMatchesQuery(t, query) || toolAbout(t).toLowerCase().includes(query.trim().toLowerCase())) : null;
  return <>
    <Find label={tx('Search {n} tools', { n: all.length })} value={query} onChange={setQuery} />
    {session.offline && <p className="cfg-note" data-offline-note>{tx('This chat is offline. Commands can still go online; web tools cannot.')}</p>}
    {found ? (found.length ? found.map(row) : <p className="cfg-note">{tx('No tools match.')}</p>) : <>
      {added.length > 0 && <p className="cfg-lab">{tx('Added')}</p>}
      {added.map((a) => <Group key={a.id} icon={<PlugIcon />} label={a.name} count={counted(session, a.tools)} open={isOpen(`+${a.id}`)} onToggle={() => flip(`+${a.id}`)} data-tool-group={a.id}>
        {a.tools.map(row)}
        <div className="cfg-in">{allButton(a.tools, a.name)}{a.pluginId && !elsewhere && <ConfirmButton label={tx('Remove {name}', { name: a.name })} icon={<TrashIcon aria-hidden="true" />} question={tx('Remove {name}? Its tools go from every chat.', { name: a.name })} onConfirm={() => onRemovePlugin(a.pluginId!, a.name)} data-remove-plugin={a.pluginId} />}</div>
      </Group>)}
      {added.length > 0 && <p className="cfg-lab is-gap">{tx('Built in')}</p>}
      {builtIn.map((g) => <Group key={g.id} icon={g.icon} label={tx(g.label)} count={counted(session, g.tools)} open={isOpen(g.id)} onToggle={() => flip(g.id)} data-tool-group={g.id}>
        {g.tools.map(row)}<div className="cfg-in">{allButton(g.tools, tx(g.label))}</div>
      </Group>)}
    </>}
    {elsewhere && <p className="cfg-note" data-elsewhere>{elsewhere}</p>}
  </>;
}

/** One tool: what it does, what it can touch, when it asks, and where it came from. */
export function ToolDetail({ session, tool, mode, plugins, servers, installed, elsewhere, onSet, onRemovePlugin }: {
  session: Session; tool: Tool; mode: ChatMode; plugins: readonly PluginMcpConnector[]; servers: readonly { id: string; name: string }[]; installed: readonly InstalledPlugin[]; elsewhere?: string;
  onSet: (names: string[], on: boolean) => void; onRemovePlugin: (id: string, name: string) => Promise<void>;
}) {
  const info = TOOL_INFO[tool.name];
  const mcp = mcpToolParts(tool.name);
  const source = mcp ? plugins.find((p) => p.serverId === mcp.server) : undefined;
  const plugin = source && installed.find((p) => p.id === source.pluginId);
  const { on, locked } = toolState(session, tool.name);
  const can = info ? [info.changes ? tx('Makes changes') : tx('Only reads'), ...(info.online ? [tx('Uses the internet')] : [])].join(', ') : null;
  return <div data-tool-detail={tool.name}>
    <div className="cfg-row"><span className="cfg-g"><span className="cfg-t">{tx('Use in this chat')}</span>{locked && <span className="cfg-s">{locked === 'internet' ? tx('Needs the internet') : tx('Its app is off in this chat')}</span>}</span>
      <Switch on={on} label={tx('Use in this chat')} disabled={!!locked} onClick={() => onSet([tool.name], !on)} /></div>
    <p className="cfg-say">{toolAbout(tool) || tx('It does not say what it does.')}</p>
    <dl className="cfg-facts">
      {can && <Fact label={tx('What it can do')}>{can}</Fact>}
      <Fact label={tx('Asks you first')}>{asksFirst(tool.name, mode)}</Fact>
      <Fact label={tx('From|where a tool came from')}>{source ? tx('{name}, a plugin', { name: source.pluginName }) : mcp ? servers.find((s) => s.id === mcp.server)?.name ?? mcp.server : tx('Built into Nekko')}</Fact>
      {plugin && <><Fact label={tx('Level')}>{PLUGIN_LEVELS[plugin.level] ? tx(PLUGIN_LEVELS[plugin.level].name) : plugin.level}</Fact><Fact label={tx('Added')}>{new Date(plugin.installedAt).toLocaleDateString()}</Fact></>}
      <Fact label={tx('Name for the model')}><code>{tool.name}</code></Fact>
    </dl>
    {source ? elsewhere ? <p className="cfg-note" data-elsewhere>{elsewhere}</p> : <div className="cfg-foot"><button type="button" className="cfg-b" onClick={() => useStore.getState().openPlugins('installed')}>{tx('Open Plugins')}</button><span className="flex-1" />
      <ConfirmButton label={tx('Remove')} icon={<TrashIcon aria-hidden="true" />} question={tx('Remove {name}? Its tools go from every chat.', { name: source.pluginName })} onConfirm={() => onRemovePlugin(source.pluginId, source.pluginName)} data-remove-plugin={source.pluginId} /></div>
      : !mcp && <p className="cfg-note">{tx('Built-in tools can be turned off, not removed.')}</p>}
  </div>;
}
