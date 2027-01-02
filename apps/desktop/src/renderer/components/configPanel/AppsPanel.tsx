import React, { useEffect, useState, type ReactNode } from 'react';
import { CONNECTOR_CATALOG, CONNECTOR_GROUPS, type AppSettings, type McpServerConfig, type McpServerStatus, type PluginMcpConnector, type Session } from '@nekko-agent/shared';
import { ConnectorIcon } from '../../connectorIcons.js';
import { LockIcon, PlugIcon, PlusIcon, ServerIcon, TrashIcon } from '../../icons.js';
import { openSettingsGroup } from '../../settingsIndex.js';
import { useStore } from '../../store.js';
import { msg, tx } from '../../texts.js';
import { ConfirmButton, Find, Group, Switch } from './parts.js';
import { ToolRow, type Tool } from './ToolsPanel.js';

/** One service the agent can use, however it connects. */
export interface ChatApp {
  /** `service:<kind>` or `mcp:<server id>`. */
  id: string;
  name: string;
  group: string;
  icon: ReactNode;
  /** How it connects. */
  type: string;
  /** Where it connects to, or how it signs in. */
  where: string;
  about?: string;
  /** Off for every chat, in Settings. */
  offEverywhere?: boolean;
  plugin?: { id: string; name: string };
  tools: Tool[];
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** Connected services and MCP servers, as one list. MCP is one way an app connects. */
export function chatApps(settings: Pick<AppSettings, 'mcpServers' | 'connectors'> | null | undefined, plugins: readonly PluginMcpConnector[], tools: readonly Tool[]): ChatApp[] {
  const of = (server: string) => tools.filter((t) => t.name.startsWith(`mcp__${server}__`));
  const services = (settings?.connectors ?? []).filter((c) => c.connected).map((c): ChatApp => {
    const meta = CONNECTOR_CATALOG.find((m) => m.kind === c.kind);
    return {
      id: `service:${c.kind}`, name: meta?.label ?? c.kind, group: CONNECTOR_GROUPS.find((g) => g.id === meta?.group)?.label ?? msg('Other'), icon: <ConnectorIcon kind={c.kind} size={18} />,
      type: meta?.auth === 'oauth' ? msg('Sign-in') : meta?.platform === 'mac' || c.kind === 'tasksfile' ? msg('This computer') : msg('Key'),
      where: meta?.auth === 'oauth' ? msg('Through your browser') : meta?.platform === 'mac' || c.kind === 'tasksfile' ? msg('No account needed') : msg('Kept in your keychain or vault'),
      about: meta?.description, tools: [],
    };
  });
  const servers = (settings?.mcpServers ?? []).map((s: McpServerConfig): ChatApp => ({
    id: `mcp:${s.id}`, name: s.name, group: msg('Added by you'), icon: <ServerIcon />, type: msg('MCP server'),
    where: s.url ? hostOf(s.url) : msg('Runs on this computer'), offEverywhere: !s.enabled, tools: of(s.id),
  }));
  const fromPlugins = plugins.map((p): ChatApp => ({
    id: `mcp:${p.serverId}`, name: p.name, group: msg('From plugins'), icon: <PlugIcon />, type: msg('MCP server'),
    where: p.local ? msg('Runs on this computer') : p.where, plugin: { id: p.pluginId, name: p.pluginName }, tools: of(p.serverId),
  }));
  const order = [...CONNECTOR_GROUPS.map((g) => g.label as string), 'Other', 'Added by you', 'From plugins'];
  return [...services, ...servers, ...fromPlugins].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

export const appKey = (id: string) => id.slice(id.indexOf(':') + 1);
/** Whether this chat uses the app. */
export function appOn(session: Session, app: ChatApp, sandbox: boolean): boolean {
  if (sandbox || session.offline || app.offEverywhere) return false;
  return !(app.id.startsWith('mcp:') ? session.disabledMcpServers : session.disabledConnectors)?.includes(appKey(app.id));
}

/** Live connection state of the MCP servers, asked for once the panel opens: asking can start them. */
export function useAppStatus(wanted: boolean, version: number): McpServerStatus[] | null {
  const [status, setStatus] = useState<McpServerStatus[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    window.nekko.getMcpStatus?.().then((s) => { if (live) setStatus(s); }).catch(() => {});
    return () => { live = false; };
  }, [wanted, version]);
  return status;
}

const trouble = (app: ChatApp, status: McpServerStatus[] | null) => {
  if (!app.id.startsWith('mcp:') || app.offEverywhere) return undefined;
  const s = status?.find((x) => x.id === appKey(app.id));
  return s && !s.connected ? s.error || tx('Not connected') : undefined;
};

const addApp = () => useStore.getState().setView('connectors');
const addOwn = () => openSettingsGroup('mcp-servers');

export function AppsPanel({ session, apps, sandbox, status, onSet, onOpen, openApp, elsewhere }: {
  session: Session; apps: readonly ChatApp[]; sandbox: boolean; status: McpServerStatus[] | null; onSet: (app: ChatApp, on: boolean) => void; onOpen: (id: string) => void; openApp?: string; /** Where to add or remove apps instead, when this chat's are not managed here. */ elsewhere?: string;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? apps.filter((a) => [a.name, tx(a.type), tx(a.group)].some((t) => t.toLowerCase().includes(q))) : apps;
  const locked = sandbox || !!session.offline;
  return <>
    {apps.length > 0 && <Find label={tx('Search apps')} value={query} onChange={setQuery} />}
    {locked && <p className="cfg-note">{sandbox ? tx('A sandbox uses no apps.') : tx('Off while this chat is offline.')}</p>}
    {!shown.length && <p className="cfg-note">{q ? tx('No app matches.') : tx('No apps connected yet.')}</p>}
    {shown.map((a, i) => {
      const problem = trouble(a, status);
      return <React.Fragment key={a.id}>
        {a.group !== shown[i - 1]?.group && <p className={`cfg-lab ${i ? 'is-gap' : ''}`}>{tx(a.group)}</p>}
        <div className="cfg-row cfg-app" data-app={a.id} data-on={openApp === a.id || undefined}>
          <span className="cfg-mark">{a.icon}</span>
          <button type="button" className="cfg-hit is-text" onClick={() => onOpen(a.id)}>
            <span className="cfg-t">{a.name}</span>
            <span className={`cfg-s ${problem ? 'text-warning-text' : ''}`}>{a.offEverywhere ? tx('Off in Settings for every chat') : problem ? tx('Not connected') : tx(a.type)}</span>
          </button>
          <Switch on={appOn(session, a, sandbox)} label={a.name} disabled={locked || a.offEverywhere} onClick={() => onSet(a, !appOn(session, a, sandbox))} />
        </div>
      </React.Fragment>;
    })}
    {elsewhere ? <p className="cfg-note" data-elsewhere>{elsewhere}</p> : <div className="cfg-foot"><button type="button" className="cfg-b" onClick={addApp} data-connect-app><PlusIcon aria-hidden="true" />{tx('Connect an app')}</button>
      <button type="button" className="cfg-b" onClick={addOwn} data-add-mcp>{tx('Add your own')}</button></div>}
  </>;
}

/** One app: how it connects, what it can do, and taking it away. */
export function AppDetail({ session, app, sandbox, status, elsewhere, onSet, onSetTools, onOpenTool, onRemove }: {
  session: Session; app: ChatApp; sandbox: boolean; status: McpServerStatus[] | null; elsewhere?: string; onSet: (app: ChatApp, on: boolean) => void; onSetTools: (names: string[], on: boolean) => void; onOpenTool: (name: string) => void; onRemove: (app: ChatApp) => Promise<void>;
}) {
  const [open, setOpen] = useState(true);
  const problem = trouble(app, status);
  const mcp = app.id.startsWith('mcp:');
  const locked = sandbox || !!session.offline || !!app.offEverywhere;
  const on = appOn(session, app, sandbox);
  return <div data-app-detail={app.id}>
    <div className="cfg-row"><span className="cfg-mark">{app.icon}</span><span className="cfg-g"><span className="cfg-t">{tx('Use in this chat')}</span>
      {locked && <span className="cfg-s">{app.offEverywhere ? tx('Off in Settings for every chat') : sandbox ? tx('A sandbox uses no apps.') : tx('Off while this chat is offline.')}</span>}</span>
      <Switch on={on} label={tx('Use in this chat')} disabled={locked} onClick={() => onSet(app, !on)} /></div>
    <p className="cfg-lab is-gap">{tx('Connection type')}</p>
    <div className="cfg-row"><span className="cfg-ic">{mcp ? <ServerIcon /> : <LockIcon />}</span>
      <span className="cfg-g"><span className="cfg-t">{tx(app.type)}</span><span className={`cfg-s ${problem ? 'text-warning-text' : ''}`}>{problem ?? tx(app.where)}</span></span>
      {!problem && (!mcp || status?.some((s) => s.id === appKey(app.id) && s.connected)) && <span className="cfg-dot" title={tx('Connected')} />}</div>
    <p className="cfg-lab is-gap">{tx('What it can do')}</p>
    {mcp ? app.tools.length ? <Group label={tx('Tools')} count={app.tools.length} open={open} onToggle={() => setOpen((o) => !o)}>{app.tools.map((t) => <ToolRow key={t.name} session={session} tool={t} onSet={onSetTools} onOpen={() => onOpenTool(t.name)} told />)}</Group>
      : <p className="cfg-note">{tx('Its tools show here once it connects.')}</p>
      : <p className="cfg-say">{tx('Adds a few recent items to what this chat knows.')} {app.about}</p>}
    {elsewhere ? <p className="cfg-note" data-elsewhere>{elsewhere}</p> : <div className="cfg-foot"><button type="button" className="cfg-b" onClick={() => (app.plugin ? useStore.getState().openPlugins('installed') : mcp ? addOwn() : addApp())}>{tx('Manage')}</button><span className="flex-1" />
      <ConfirmButton label={mcp ? tx('Remove') : tx('Disconnect')} icon={<TrashIcon aria-hidden="true" />} onConfirm={() => onRemove(app)} data-remove-app={app.id}
        question={app.plugin ? tx('Remove {name}? Its tools go from every chat.', { name: app.plugin.name }) : mcp ? tx('Remove {name} from every chat?', { name: app.name }) : tx('Disconnect {name} from every chat?', { name: app.name })} /></div>}
  </div>;
}
