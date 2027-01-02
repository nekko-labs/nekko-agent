import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ChatMode, McpServerStatus, Session } from '@nekko-agent/shared';
import { getExecutionMode, groupToolsByCategory, toolAllowedOffline } from '@nekko-agent/shared';
import { isExternalEngine, useChatEngine } from './codeModeLock.js';
import { ADD_REPO_EVENT, OPEN_FOLDER_EVENT } from '../chatOpeners.js';
import { ModePanel, modeButtonLabel, summaryPartIcon } from './ModePanel.js';
import { fold } from './configPanel/foldMotion.js';
import { SandboxSetup, SandboxReview } from './SandboxSetup.js';
import { useStore } from '../store.js';
import { WrenchIcon, PlaneIcon, IncognitoIcon, PlugIcon, PlusIcon, GlobeIcon, GlobeOffIcon, CloudIcon } from '../icons.js';
import { aboutIncognito } from '../incognito.js';
import { useSyncOn } from './cloud/useSyncOn.js';
import { afterPaint } from '../afterPaint.js';
import { useFloatingMenu } from './floatingMenu.js';
import { PrivacyShieldMenu } from './PrivacyShield.js';
import { toolMatchesQuery, toolPickerLabel } from './toolPresentation.js';
import { useChatSettings } from '../chatProfileSettings.js';
import { usePluginConnectors } from './pluginConnectors.js';
import { tx, useTexts } from '../texts.js';

/** Where we point people for hardened, local-first MCP server management. */
const HYPERGATE_URL = 'https://hypergate.app';

/**
 * MCP servers menu, parked just right of Tools in the execution row. Lists every
 * configured MCP server with a live status dot, its name, and an enable/disable
 * toggle; offers "Add MCP server" (jumps to Settings) and recommends Hypergate
 * for managing servers securely. Server enablement is global (in settings), so
 * turning one on offers its tools to every chat.
 */

export function McpMenu() {
  const servers = useStore((s) => s.settings?.mcpServers) ?? [];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const floating = useFloatingMenu(open, button, 288);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  // A plugin's connectors are on while the plugin is.
  const fromPlugins = usePluginConnectors().length;
  const enabledCount = servers.filter((s) => s.enabled).length + fromPlugins;

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={button}
        className="ctl-menu whitespace-nowrap"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={tx('MCP servers whose tools are offered to your chats')}
      >
        <PlugIcon className="h-3 w-3 text-ink-faint" />
        <span className="ctl-menu-label">{tx('MCP')}</span>
        <span className="tabular-nums">{enabledCount}/{servers.length + fromPlugins}</span>
        <span className="ctl-caret">▾</span>
      </button>
      {open && createPortal(
        <div ref={pop} style={floating} className="card fixed z-[100] overflow-y-auto p-2 shadow-(--shadow-float)" role="menu" aria-label={tx('MCP servers')}>
          <McpServerList onLeave={() => setOpen(false)} />
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Every configured MCP server with a live status dot and an on/off switch,
 * then Add server and the Hypergate recommendation. Shared by the MCP menu and
 * the Mode panel. Enablement is global: a server switched on here is offered
 * to every chat.
 */
export function McpServerList({ onLeave }: { onLeave?: () => void }) {
  const servers = useStore((s) => s.settings?.mcpServers) ?? [];
  const fromPlugins = usePluginConnectors();
  const [status, setStatus] = useState<McpServerStatus[] | null>(null);
  const [checking, setChecking] = useState(false);

  // Probe live connection status once the list shows (getMcpStatus can
  // spawn/dial servers, so we don't do it on every render).
  useEffect(() => {
    if (status !== null || servers.length + fromPlugins.length === 0) return;
    setChecking(true);
    window.nekko.getMcpStatus()
      .then(setStatus)
      .catch(() => setStatus([]))
      .finally(() => setChecking(false));
  }, [status, servers.length, fromPlugins.length]);

  const statusOf = (id: string) => status?.find((s) => s.id === id);

  const toggle = async (id: string) => {
    const next = servers.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
    await window.nekko.updateSettings({ mcpServers: next });
    await useStore.getState().refreshSettings();
    // Config changed: re-probe so the dots reflect the new enablement.
    setStatus(null);
  };

  return (<>
          {servers.length + fromPlugins.length === 0 && (
            <p className="px-3 py-2 text-2xs text-ink-faint">
              {tx('No MCP servers yet. Add one to extend every chat with its tools.')}
            </p>
          )}
          {servers.length > 0 && (
            <div className="max-h-64 overflow-y-auto">
              {servers.map((s) => {
                const st = statusOf(s.id);
                const dot = !s.enabled
                  ? 'var(--ink-faint)'
                  : st
                    ? (st.connected ? 'var(--success)' : 'var(--danger)')
                    : 'var(--warning)';
                const sub = !s.enabled
                  ? (s.url != null ? 'http · off' : 'stdio · off')
                  : st
                    ? (st.connected ? `${s.url != null ? 'http' : 'stdio'} · ${st.tools.length} tools` : (st.error ? `offline · ${st.error}` : 'offline'))
                    : (checking ? 'checking…' : (s.url != null ? 'http' : 'stdio'));
                return (
                  <button
                    key={s.id}
                    role="menuitemcheckbox"
                    aria-checked={s.enabled}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left hover:bg-surface-2"
                    onClick={() => toggle(s.id)}
                    title={s.enabled ? tx('Enabled — click to disable') : tx('Disabled — click to enable')}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{s.name}</span>
                      <span className="block truncate text-2xs text-ink-faint">{sub}</span>
                    </span>
                    {/* Enable/disable switch */}
                    <span className="quiet-switch" data-on={s.enabled} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {fromPlugins.length > 0 && (
            <div className="max-h-40 overflow-y-auto" aria-label={tx('Connectors from plugins')}>
              {fromPlugins.map((c) => {
                const st = statusOf(c.serverId);
                const dot = st ? (st.connected ? 'var(--success)' : 'var(--danger)') : 'var(--warning)';
                const state = st
                  ? (st.connected ? `${st.tools.length} tools` : 'offline')
                  : (checking ? 'checking…' : (c.local ? 'local' : c.where));
                return (
                  <div
                    key={c.id}
                    className="flex w-full items-center gap-2 px-3 py-1"
                    title={tx('Comes with {plugin}: turn it off in Plugins › Installed', { plugin: c.pluginName })}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{c.name}</span>
                      <span className="block truncate text-2xs text-ink-faint">{tx('From {plugin}', { plugin: c.pluginName })} · {state}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="mt-1 border-t border-line pt-1">
            <button
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs text-accent hover:bg-surface-2"
              onClick={() => { onLeave?.(); useStore.getState().setView('settings'); }}
            >
              <PlusIcon className="h-3.5 w-3.5" /> {tx('Add MCP server')}
            </button>
            <button
              role="menuitem"
              className="flex w-full items-start gap-2 rounded-lg px-3 py-1 text-left text-2xs text-ink-faint hover:bg-surface-2"
              onClick={() => window.nekko.openPath(HYPERGATE_URL)}
              title={tx('Hypergate: local-first, secure MCP server management')}
            >
              <ShieldSmall />
              <span>{tx('Manage servers securely with {product}', { product: 'Hypergate' })} ↗</span>
            </button>
          </div>
  </>);
}

/**
 * Which tools this chat may call, as a picker. Lives in the agent window's
 * footer beside MCP: what the agent can use reads together with what it can
 * reach. Grouped by category; while the chat is blocked from the internet the
 * Online and MCP groups are off and every local tool keeps working.
 */
export function ToolsMenu({ session, onChange }: { session: Session; onChange: (s: Session | null) => void }) {
  const tools = useChatTools();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const floating = useFloatingMenu(open, button, 448);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus({ preventScroll: true }); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const offline = !!session.offline;
  const { enabled, usable } = toolCounts(session, tools);
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={button}
        className="ctl-menu whitespace-nowrap"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={offline ? tx('Internet blocked: online tools are off, local tools still work') : tx('Enable/disable tools for this chat')}
      >
        <WrenchIcon className="h-3 w-3 text-ink-faint" />
        <span className="ctl-menu-label">{tx('Tools')}</span>
        <span className="tabular-nums">{`${enabled}/${usable}`}</span>
        <span className="ctl-caret">▾</span>
      </button>
      {open && createPortal(
        <div ref={pop} style={floating} className="card fixed z-[100] flex flex-col p-2 shadow-(--shadow-float)" role="menu" aria-label={tx('Tools')}>
          <ToolsList session={session} onChange={onChange} tools={tools} />
        </div>,
        document.body,
      )}
    </div>
  );
}

/** The built-in and MCP tools, fetched once after the first paint. */
/** Read again whenever `version` or `after` changes. */
export function useChatTools(version = 0, after?: unknown) {
  const [tools, setTools] = useState<Array<{ name: string; description: string }>>([]);
  // After the first frame: a pane that just opened paints before it asks.
  useEffect(() => afterPaint(() => { window.nekko.listTools().then(setTools).catch(() => {}); }), [version, after]);
  return tools;
}

const SANDBOX_TOOLS = ['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'bash'];
/** The tools a chat can run where it is: file and shell tools only in a sandbox. */
export function toolsFor(session: Session, tools: Array<{ name: string; description: string }>) {
  return getExecutionMode(session) === 'sandbox' ? tools.filter((t) => SANDBOX_TOOLS.includes(t.name)) : tools;
}
/** How many tools this chat may switch on, and how many are on. */
export function toolCounts(session: Session, tools: Array<{ name: string; description: string }>) {
  const disabled = new Set(session.disabledTools ?? []);
  const usable = toolsFor(session, tools).filter((t) => !(session.offline && !toolAllowedOffline(t.name)));
  return { usable: usable.length, enabled: usable.filter((t) => !disabled.has(t.name)).length };
}

/**
 * Which tools this chat may call, grouped by category with a filter once the
 * list is long. Shared by the Tools menu and the Mode panel. While the chat is
 * blocked from the internet the online tools are off and every local tool keeps
 * working.
 */
export function ToolsList({ session, onChange, tools }: { session: Session; onChange: (s: Session | null) => void; tools: Array<{ name: string; description: string }> }) {
  const [query, setQuery] = useState('');
  // Blocking the internet turns off only the tools that reach a network; the
  // local ones (files, shell, desktop) keep working and keep their switches.
  const offline = !!session.offline;
  const disabled = new Set(session.disabledTools ?? []);
  const availableTools = toolsFor(session, tools);
  const blockedOffline = (name: string) => offline && !toolAllowedOffline(name);
  const q = query.trim().toLowerCase();
  const shown = q ? availableTools.filter((t) => toolMatchesQuery(t, q)) : availableTools;
  const groups = groupToolsByCategory(shown);
  const toggle = async (name: string) => {
    const next = new Set(disabled);
    next.has(name) ? next.delete(name) : next.add(name);
    onChange(await window.nekko.setSessionOptions(session.id, { disabledTools: [...next] } as Partial<Session> as any));
  };
  /** Turn a whole category on or off in one write. */
  const toggleGroup = async (names: string[]) => {
    const next = new Set(disabled);
    const allOn = names.every((n) => !next.has(n));
    for (const n of names) allOn ? next.add(n) : next.delete(n);
    onChange(await window.nekko.setSessionOptions(session.id, { disabledTools: [...next] } as Partial<Session> as any));
  };
  return (<>
          {availableTools.length > 7 && (
            <input className="input mb-1 rounded-lg px-3 py-1 text-xs" placeholder={tx('Filter tools…')} value={query} autoFocus aria-label={tx('Filter tools')} onChange={(e) => setQuery(e.target.value)} />
          )}
          {offline && (
            <p className="mb-1 rounded-md px-3 py-1 text-2xs text-ink-faint" style={{ background: 'var(--surface-2)' }} data-offline-note>
              {'Internet is blocked for this chat. Online tools are off; file, shell and desktop tools still work. Shell commands are not network-sandboxed.'}
            </p>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {shown.length === 0 && <p className="px-3 py-1 text-2xs text-ink-faint">{tx('No tools match.')}</p>}
            {groups.map(({ category, tools: items }) => {
              const groupBlocked = items.every((t) => blockedOffline(t.name));
              const switchable = items.filter((t) => !blockedOffline(t.name)).map((t) => t.name);
              const groupOn = switchable.length > 0 && switchable.every((n) => !disabled.has(n));
              return (
                <div key={category.id} role="group" aria-label={category.label} data-tool-category={category.id} className="mb-1">
                  <div className="flex items-center gap-2 px-3 pb-0.5 pt-1" title={category.description}>
                    <span className="text-2xs font-semibold text-ink">{category.label}</span>
                    {groupBlocked && <span className="rounded-sm px-1 text-2xs text-ink-faint" style={{ background: 'var(--surface-2)' }}>{tx('Off while internet is blocked')}</span>}
                    {!groupBlocked && switchable.length > 1 && (
                      <button type="button" className="ml-auto text-2xs text-ink-faint hover:text-ink" onClick={() => void toggleGroup(switchable)} aria-label={groupOn ? tx('Turn off all tools: {group}', { group: category.label }) : tx('Turn on all tools: {group}', { group: category.label })}>
                        {groupOn ? tx('All off') : tx('All on')}
                      </button>
                    )}
                  </div>
                  {items.map((t) => {
                    const blocked = blockedOffline(t.name);
                    const on = !blocked && !disabled.has(t.name);
                    return (
                      <button key={t.name} disabled={blocked} data-tool-name={t.name} aria-label={toolPickerLabel(t.name)} aria-description={t.description} className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-2" onClick={() => void toggle(t.name)} title={blocked ? tx('{tool} needs the internet', { tool: t.name }) : t.description} role="menuitemcheckbox" aria-checked={on}>
                        <span aria-hidden="true" className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border" style={{ background: on ? 'var(--accent)' : 'var(--surface-2)', borderColor: on ? 'var(--accent)' : 'var(--ink-faint)', color: 'var(--paper)' }}>
                          {on && <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8 3 3 7-7" /></svg>}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-medium text-ink [overflow-wrap:anywhere]">{toolPickerLabel(t.name)}</span>
                          <span className="mt-0.5 block font-mono text-2xs text-ink-faint [overflow-wrap:anywhere]">{t.name}</span>
                          <span className="mt-1 block whitespace-normal text-2xs leading-relaxed text-ink-soft [overflow-wrap:anywhere]">{t.description}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
  </>);
}

/**
 * This agent's internet access as one icon toggle: a globe when it may reach
 * the internet, the globe struck through when it is blocked. Blocking it is
 * the chat's Offline mode: a local model only, no connectors or MCP, and only
 * the local tools (files, shell, desktop); fetch and the browser are off.
 */
export function InternetToggle({ session, onToggle, cloudModel = false }: { session: Session | null; onToggle: () => void; cloudModel?: boolean }) {
  const blocked = !!session?.offline;
  // A cloud model is reached over the internet, so it cannot be blocked from it;
  // an already-blocked chat can always be allowed again.
  const locked = cloudModel && !blocked;
  const hint = locked
    ? INTERNET_LOCKED_HINT
    : blocked
      ? 'Internet blocked for this agent: online tools are off, local tools still work. Click to allow internet connectivity.'
      : 'Internet allowed for this agent. Click to block internet connectivity (local tools keep working).';
  // `aria-disabled`, not `disabled`: a disabled button takes no hover, so it
  // could neither show it is locked nor say why.
  return (
    <button
      type="button"
      className="agent-internet-toggle inline-flex h-6 w-6 items-center justify-center rounded-md"
      data-internet={blocked ? 'blocked' : 'allowed'}
      aria-label={locked ? `Internet allowed. ${INTERNET_LOCKED_HINT}` : blocked ? tx('Allow internet connectivity for this agent') : tx('Block internet connectivity for this agent')}
      aria-pressed={!blocked}
      aria-disabled={locked || undefined}
      title={hint}
      onClick={() => { if (!locked) onToggle(); }}
    >
      {blocked ? <GlobeOffIcon className="h-3.5 w-3.5" /> : <GlobeIcon className="h-3.5 w-3.5" />}
    </button>
  );
}

/** Why the internet toggle cannot be switched off for a cloud model. */
export const INTERNET_LOCKED_HINT = 'This cloud model needs an internet connection, so internet stays on. Pick a local model to block it.';

/** Incognito's hover text, on and off. It never carries over to a new chat. */
export const INCOGNITO_ON_HINT = 'Incognito is on: this chat is not saved and memory is not updated. Turn it off to keep this chat. New chats start without it.';
export const INCOGNITO_OFF_HINT = "Incognito: don't save this chat or update memory. For this chat only.";
/** The Sync switch's hover text, on and off. */
export const SYNC_ON_HINT = 'Sync is on: this chat is end-to-end encrypted and kept on your other devices. Turn it off to keep it on this computer.';
export const SYNC_OFF_HINT = 'Sync is off: this chat stays on this computer. A copy synced before stays in Nekko Cloud until you delete everything synced.';

/** A tiny shield glyph for the Hypergate recommendation row. */
function ShieldSmall() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-accent">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

const MODE_DESC: Record<ChatMode, string> = {
  ask: 'Confirm every file write and command.',
  guardrails: 'Run read-only commands; ask before others.',
  yolo: 'Run everything (deny rules still block).',
};

/**
 * The per-chat execution row of the instrument strip above the composer: how
 * tools run (mode, which tools) on the left, and the privacy controls
 * (Offline, Privacy Shield, Sync, Incognito) parked on the right behind a hairline divider, so
 * "what this agent may do" reads apart from "what it may reach".
 *
 * The two families look different on purpose: value pickers are bordered fields
 * with a caret (`.ctl-menu`), switches are quiet until hovered and show their
 * on-state with color and a lit dot rather than a filled pill (`.ctl-toggle`).
 */
export function ChatControls({
  session,
  isCloudModel,
  onChange,
  leading,
  toolsInWindow = false,
  only,
  modelId,
  providerId,
  draft,
  hideMode = false,
  hidePrivacy = false,
}: {
  session: Session | null;
  /** The message being written, for Privacy Shield's preview. */
  draft?: string;
  isCloudModel: boolean;
  /** The chat's resolved model. Null means the composer has no model selected. */
  modelId?: string | null;
  /** The provider that will run the chat: its own, else the saved default or the first connected one. */
  providerId?: string | null;
  onChange: (s: Session | null) => void;
  /** Tools and MCP live in the agent window's footer, so the wall composer leaves them out. */
  toolsInWindow?: boolean;
  /** Drawn first on the row (the chat-type toggle). */
  leading?: ReactNode;
  /** The Mode button and Privacy Shield each have a switch in Settings > What shows. */
  hideMode?: boolean;
  hidePrivacy?: boolean;
  /** Render just one control, for a host that lays them out itself (the wall composer's bottom bar). */
  only?: 'mode' | 'privacy';
}) {
  useTexts();
  // The chat's own profile's settings on a wall that mixes profiles.
  const settings = useChatSettings((s) => s);
  const syncOn = useSyncOn();
  // A Claude Agent chat runs Claude Code's tools, never code mode (see ModePanel).
  const claudeAgent = isExternalEngine(useChatEngine(providerId ?? session?.providerId));
  const [modeOpen, setModeOpen] = useState<boolean | 'folders' | 'repos'>(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const modeButton = useRef<HTMLButtonElement>(null);
  const modeMenu = useRef<HTMLDivElement>(null);
  const [modePosition, setModePosition] = useState<React.CSSProperties>({});
  // Folding back into the button: the panel is still drawn, and pressing the button opens it again.
  const folding = useRef(false);
  const openMode = (what: true | 'folders' | 'repos') => {
    if (folding.current) { folding.current = false; fold(modeMenu.current, modeButton.current, 'open'); }
    setModeOpen(what);
  };
  const closeMode = (then?: () => void) => {
    if (folding.current) return;
    folding.current = true;
    const panel = modeMenu.current;
    // Keyboard focus that was in the panel goes back to the button it folds into.
    if (panel?.contains(document.activeElement)) modeButton.current?.focus({ preventScroll: true });
    fold(panel, modeButton.current, 'close', () => { if (!folding.current) return; folding.current = false; setModeOpen(false); setModePosition({}); then?.(); });
  };
  // The panel is mounted only while it is open. Route the
  // status-bar shortcut and + > Repository through the matching composer, not a different pane.
  useEffect(() => {
    const open = (event: Event) => {
      if (modeButton.current && session?.id === (event as CustomEvent).detail?.sessionId) openMode(event.type === ADD_REPO_EVENT ? 'repos' : 'folders');
    };
    window.addEventListener(OPEN_FOLDER_EVENT, open);
    window.addEventListener(ADD_REPO_EVENT, open);
    return () => { window.removeEventListener(OPEN_FOLDER_EVENT, open); window.removeEventListener(ADD_REPO_EVENT, open); };
  }, [session?.id]);
  // Escape the Grid composer's scroll clipping, just like the model picker.
  useLayoutEffect(() => {
    if (!modeOpen) return;
    const position = () => {
      const anchor = modeButton.current?.getBoundingClientRect();
      if (!anchor) return;
      const above = Math.max(0, anchor.top - 16);
      const below = Math.max(0, window.innerHeight - anchor.bottom - 16);
      setModePosition({
        // The panel sets its own width and keeps itself on screen.
        left: anchor.left,
        maxHeight: Math.max(above, below),
        ...(above >= below ? { bottom: window.innerHeight - anchor.top + 8 } : { top: anchor.bottom + 8 }),
      });
    };
    position();
    const scrolled = (e: Event) => { if (!(e.target instanceof Node && modeMenu.current?.contains(e.target))) position(); };
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', position);
    return () => { document.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', position); };
  }, [modeOpen]);
  // Drawn once it has its place, so it never slides there: the fold is measured from the panel to its button.
  const placed = !!modeOpen && modePosition.maxHeight !== undefined;
  useLayoutEffect(() => { if (placed) fold(modeMenu.current, modeButton.current, 'open'); }, [placed]);
  const ref = useRef<HTMLDivElement>(null);

  const close = useRef(closeMode);
  close.current = closeMode;
  useEffect(() => {
    if (!modeOpen) return;
    // A menu or dialog opened from the panel is a portal beside it: it counts as inside, and takes Escape first.
    const inside = '[data-mode-panel], .context-menu, [aria-modal="true"]';
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as Element | null)?.closest?.(inside)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.context-menu, [aria-modal="true"]')) { close.current(); modeButton.current?.focus({ preventScroll: true }); }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [modeOpen]);

  if (!session) return null;

  const sandbox = getExecutionMode(session) === 'sandbox';
  const label = modeButtonLabel(session, settings, { claudeAgent });
  const mode: ChatMode = sandbox ? 'ask' : session.mode ?? settings?.defaultChatMode ?? 'guardrails';
  const offline = !!session.offline;
  const incognito = !!session.incognito;
  const synced = !session.syncOff;

  const patch = async (p: Partial<Session>) => onChange(await window.nekko.setSessionOptions(session.id, p as any));

  const showMode = only !== 'privacy' && !hideMode;
  const showPrivacy = only !== 'mode';
  return (
    <div ref={ref} className={only ? 'flex min-w-0 items-center gap-1 text-xs' : 'flex w-full min-w-0 items-center gap-2 overflow-hidden text-xs'}>
      {!only && leading}
      {/* An image or voice chat runs no agent: no tool policy, tools or MCP to set. They carry their own Configurations. */}
      {session.chatType !== 'image' && session.chatType !== 'voice' && showMode && (<>
      {/* Configurations (called Mode until the chat modes Chat, Photo, Video and Voice took that word) */}
      {/* In a composer's footer (`only`) the label shrinks and truncates
          rather than overflowing under the mic beside it on a narrow window. */}
      <div className={only ? 'relative min-w-0' : 'relative shrink-0'}>
        <button
          ref={modeButton}
          data-chat-mode-button
          className="ctl-menu lifted-chip max-w-full overflow-hidden whitespace-nowrap"
          onClick={() => (modeOpen && !folding.current ? closeMode() : openMode(true))}
          aria-haspopup="dialog"
          aria-expanded={!!modeOpen}
          aria-label={`${tx('Configurations')}: ${label.name}${label.summary ? ` · ${label.summary}` : ''}`}
          title={`${tx('Configurations')} · ${label.name}: ${label.summary}. ${MODE_DESC[mode]}`}
        >
          {/* The chip shows the configuration's name; the word Configurations is its label and title. Only the name gives way on a narrow row. */}
          <label.icon className="h-3 w-3 shrink-0 text-ink-faint" />
          <span className="min-w-0 truncate text-ink">{label.name}</span>
          {/* The chosen options as the Mode panel's icons; the words ride in the title and for screen readers. */}
          {label.parts.map((p) => { const Icon = summaryPartIcon(p); return Icon && <span key={p.key} className="grid shrink-0 place-items-center" title={p.label} data-mode-part={p.key}><Icon className="h-3.5 w-3.5" /></span>; })}
          {label.summary && <span className="sr-only">{` · ${label.summary}`}</span>}
          <span className="ctl-caret shrink-0">▾</span>
        </button>
        {placed && createPortal(
          <ModePanel openFolders={modeOpen === 'repos' ? 'repos' : modeOpen === 'folders'} session={session} isCloudModel={isCloudModel} modelId={modelId} providerId={providerId} onChange={onChange} style={modePosition} panelRef={modeMenu}
            onClose={() => closeMode()} onSandboxSetup={() => closeMode(() => setSetupOpen(true))} />,
          document.body,
        )}
      </div>

      {setupOpen && <SandboxSetup session={session} onChange={onChange} onClose={() => setSetupOpen(false)} />}
      {sandbox && <><span className="text-2xs text-ink-faint">{'Scoped files/bash only; host previews, hooks and MCP unavailable.'}</span><button className="ctl-menu" onClick={() => setSetupOpen(true)}>{tx('Sandbox setup')}</button><SandboxReview sessionId={session.id} /></>}
      {/* Tools: the same grouped picker the agent window's footer carries. */}
      {!toolsInWindow && !only && <ToolsMenu session={session} onChange={onChange} />}

      {/* MCP servers, right of Tools: their tools are what the agent can reach. */}
      {!toolsInWindow && !only && (sandbox ? <span title={tx('MCP is unavailable in Sandbox')}>{tx('MCP unavailable')}</span> : <McpMenu />)}
      </>)}

      {/* The privacy switches sit apart from the execution controls: pushed to
          the right edge of the row, behind a hairline. */}
      {showPrivacy && <div className={only ? 'flex shrink-0 items-center gap-1' : 'ml-auto flex shrink-0 items-center gap-1'}>
        {!only && <span className="mr-0.5 h-4 w-px bg-line" aria-hidden="true" />}

        {/* Offline: the agent window's footer carries it as the internet toggle. */}
        {!toolsInWindow && <button
          className="ctl-toggle whitespace-nowrap"
          onClick={() => !isCloudModel && patch({ offline: !offline })}
          aria-disabled={isCloudModel || undefined}
          aria-pressed={offline}
          title={isCloudModel ? INTERNET_LOCKED_HINT : 'No internet: local tools only, no online tools, connectors or MCP'}
        >
          <span className="ctl-dot" />
          <PlaneIcon className="h-3 w-3" /> {tx('Offline')}
        </button>}

        {/* Privacy Shield: what a cloud model may read. */}
        {session.chatType !== 'image' && !hidePrivacy && <PrivacyShieldMenu session={session} draft={draft} onChange={onChange} />}

        {/* Sync: only while this computer syncs, never for an incognito chat (which can't), and never on
            another computer's chat, which only its own computer syncs (#3143). */}
        {syncOn && !incognito && !session.home && <button
          className="ctl-toggle whitespace-nowrap"
          data-sync-toggle
          onClick={() => patch({ syncOff: synced })}
          aria-pressed={synced}
          title={synced ? SYNC_ON_HINT : SYNC_OFF_HINT}
        >
          <span className="ctl-dot" />
          <CloudIcon className="h-3.5 w-3.5" /> <span className="foot-label">{tx('Sync')}</span>
        </button>}

        {/* Incognito: a warning when on, and for this chat only. */}
        <button
          className="ctl-toggle ctl-toggle-warning whitespace-nowrap"
          data-incognito-toggle
          onClick={() => patch({ incognito: !incognito })}
          aria-pressed={incognito}
          title={aboutIncognito(incognito ? INCOGNITO_ON_HINT : INCOGNITO_OFF_HINT, isCloudModel)}
        >
          <span className="ctl-dot" />
          <IncognitoIcon className="h-3.5 w-3.5" /> <span className="foot-label">{tx('Incognito')}</span>
        </button>
      </div>}
    </div>
  );
}
