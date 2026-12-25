// Generated from crates/nekko-plugins (decision 0157). Do not edit by hand:
// run `UPDATE_GOLDEN=1 cargo test -p nekko-plugins --test generated` after changing the crate.

/** How much a plugin can do, lowest first. Computed by the engine from the contents. */
export type PluginLevel = 'style' | 'mod' | 'full';
export type PluginPermission = 'chats:read' | 'chats:content' | 'chats:write' | 'hardware:read' | 'usage:read' | 'network' | 'files:read' | 'files:write' | 'tools:run';
export type PluginPlatform = 'desktop' | 'phone';
export type PluginHookEvent = 'PreToolUse' | 'PostToolUse' | 'TurnEnd';

export const PLUGIN_LEVELS: Record<PluginLevel, { name: string; badge: string }> = {
  style: { name: 'Style', badge: 'Safe, styling only' },
  mod: { name: 'Mod', badge: 'Runs in a sandbox, asks for permissions' },
  full: { name: 'Full access', badge: 'Runs code on your computer, can be harmful' },
};

/** The level each kind of contribution puts a plugin at; a connector's level depends on where it runs. */
export const PLUGIN_CONTRIBUTION_LEVELS: Record<keyof PluginContributes, PluginLevel | null> = {
  themes: 'style',
  pieces: 'style',
  savedPrompts: 'style',
  languages: 'style',
  panels: 'mod',
  monitors: 'mod',
  statusItems: 'mod',
  commands: 'mod',
  settings: 'mod',
  layouts: 'mod',
  skills: 'mod',
  hooks: 'full',
  connectors: null,
};

/** A theme preset; every colour is `#rrggbb`. Surface and ink colours are optional. */
export interface PluginTheme { id: string; label: string; mode: 'light' | 'dark'; accent: string; accent2: string; swatch: string[]; paper?: string; surface?: string; surface2?: string; ink?: string; inkSoft?: string; inkFaint?: string; line?: string; font?: 'geist' | 'geist-mono'; corners?: 'round' | 'small' | 'square'; density?: 'comfortable' | 'compact'; panes?: 'floating' | 'flat'; arrangement?: 'editor' }
export interface PluginSurface { id: string; label: string; slots: string[]; entry: string }
export interface PluginCommand { id: string; label: string; shortcut: string | null }
export interface PluginLayout { id: string; label: string; entry?: string; arrangement?: 'editor' }
export interface PluginSavedPrompt { id: string; label: string; text: string }
/** A language of the app: `file` maps the app's English texts to it. */
export interface PluginLanguage { id: string; label: string; file: string }
export interface PluginSkill { path: string }
export interface PluginHook { id: string; event: PluginHookEvent; name?: string; matcher?: string; command: string; timeoutMs?: number; stdin?: 'nekko' | 'claude-code' }
/** A local connector has `command` and runs a program; a remote one has an https `url`. */
export interface PluginConnector { id: string; name: string; command?: string; args?: string[]; url?: string }

export interface PluginContributes {
themes: PluginTheme[];
pieces: Record<string, boolean>;
savedPrompts: PluginSavedPrompt[];
languages: PluginLanguage[];
panels: PluginSurface[];
monitors: PluginSurface[];
statusItems: PluginSurface[];
commands: PluginCommand[];
settings: string | null;
layouts: PluginLayout[];
skills: PluginSkill[];
hooks: PluginHook[];
connectors: PluginConnector[];
}

/** A manifest the engine has checked. `level` is computed, never taken from the author. */
export interface PluginManifest {
format: 2;
kind: 'plugin';
id: string;
name: string;
version: string;
description?: string;
author?: { name: string; url?: string };
license?: string;
engines?: { 'nekko-agent'?: string };
platforms: PluginPlatform[];
level: PluginLevel;
permissions: PluginPermission[];
network: { hosts: string[] };
contributes: PluginContributes;
}

/** The named places a layout fills (the surface registry, #4332). */
export type SurfaceSlot = 'rail' | 'titlebar.start' | 'titlebar.end' | 'statusbar.start' | 'statusbar.end' | 'main' | 'board.pane' | 'board' | 'dock.monitors' | 'chat.header' | 'chat.conversation' | 'chat.composer' | 'chat.footer' | 'settings.section' | 'palette' | 'overlay';
export type SurfaceKind = 'view' | 'pane' | 'monitor' | 'panel' | 'control' | 'statusitem' | 'command' | 'overlay' | 'layout';
export const SURFACE_SLOTS: readonly SurfaceSlot[] = ['rail', 'titlebar.start', 'titlebar.end', 'statusbar.start', 'statusbar.end', 'main', 'board.pane', 'board', 'dock.monitors', 'chat.header', 'chat.conversation', 'chat.composer', 'chat.footer', 'settings.section', 'palette', 'overlay'];
/** Where a plugin's panels, monitors and status bar items may go. */
export const PLUGIN_PANEL_SLOTS: readonly SurfaceSlot[] = ['main', 'board.pane', 'chat.footer', 'settings.section'];
export const PLUGIN_MONITOR_SLOTS: readonly SurfaceSlot[] = ['dock.monitors'];
export const PLUGIN_STATUS_ITEM_SLOTS: readonly SurfaceSlot[] = ['statusbar.start', 'statusbar.end'];

/** One surface: official ids are `<kind>.<name>`, a plugin's are `<plugin id>:<part>`. */
export interface SurfaceEntry {
  id: string;
  kind: SurfaceKind;
  label: string;
  hint?: string;
  /** Where it may sit; the first is where it goes unless moved. */
  slots: SurfaceSlot[];
  platforms: PluginPlatform[];
  /** The plugin it came from; absent for official surfaces. */
  from?: { plugin: string; name: string; version: string; level: PluginLevel; verified: boolean };
  path?: string;
  /** A plugin panel's, monitor's, status bar item's or layout's page inside its package. */
  entry?: string;
  /** A layout that names one of Nekko's built-in arrangements instead of a page. */
  arrangement?: 'editor';
}

export const OFFICIAL_SURFACES: readonly SurfaceEntry[] = [
  { id: 'view.command', kind: 'view', label: 'Agents', hint: 'Chats, terminals and the Agents wall', slots: ['rail', 'main'], platforms: ['desktop', 'phone'] },
  { id: 'view.workflows', kind: 'view', label: 'Automations', hint: 'Workflows, schedules and CI runners', slots: ['rail', 'main'], platforms: ['desktop', 'phone'] },
  { id: 'view.artifacts', kind: 'view', label: 'Library', hint: 'Files, pictures and other artifacts your chats made', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.models', kind: 'view', label: 'Models', hint: 'Local and cloud models, providers and downloads', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.git', kind: 'view', label: 'Git', hint: 'Repositories, branches and pull requests', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.skills', kind: 'view', label: 'Skills', hint: 'Installed skills and the skill catalog', slots: ['main'], platforms: ['desktop'] },
  { id: 'view.connectors', kind: 'view', label: 'Connectors', hint: 'MCP servers and app integrations', slots: ['main'], platforms: ['desktop'] },
  { id: 'view.plugins', kind: 'view', label: 'Plugins', hint: 'Skills, connectors, themes and everything else you can add', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.fleet', kind: 'view', label: 'Fleet', hint: 'Every connected machine and what it is running', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.training', kind: 'view', label: 'Training', hint: 'Fine-tune models on your own data', slots: ['rail', 'main'], platforms: ['desktop', 'phone'] },
  { id: 'view.design', kind: 'view', label: 'Design', hint: 'The design board', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.memory', kind: 'view', label: 'Memory', hint: 'Global and per-project memory', slots: ['rail', 'main'], platforms: ['desktop'] },
  { id: 'view.settings', kind: 'view', label: 'Settings', hint: 'Every preference, in one page', slots: ['rail', 'main'], platforms: ['desktop', 'phone'] },
  { id: 'pane.chat', kind: 'pane', label: 'Chat', hint: 'A chat with an agent', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.terminal', kind: 'pane', label: 'Terminal', hint: 'A shell', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.files', kind: 'pane', label: 'Files', hint: 'A folder', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.file', kind: 'pane', label: 'File', hint: 'One file', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.browser', kind: 'pane', label: 'Browser', hint: 'A web page', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.diff', kind: 'pane', label: 'Changes', hint: 'What a chat changed', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'pane.zone', kind: 'pane', label: 'Zone', hint: 'An empty place for a window', slots: ['board.pane'], platforms: ['desktop'] },
  { id: 'monitor.running', kind: 'monitor', label: 'Running', hint: 'What Nekko is running and which chat started it', slots: ['dock.monitors'], platforms: ['desktop'] },
  { id: 'monitor.hardware', kind: 'monitor', label: 'Hardware', hint: 'Local resource monitors', slots: ['dock.monitors'], platforms: ['desktop'] },
  { id: 'monitor.utilization', kind: 'monitor', label: 'Utilization', hint: 'Tokens and model usage', slots: ['dock.monitors'], platforms: ['desktop'] },
  { id: 'monitor.budget', kind: 'monitor', label: 'Budget', hint: 'Monthly spend against your advisory budget', slots: ['dock.monitors'], platforms: ['desktop'] },
  { id: 'monitor.git', kind: 'monitor', label: 'Git', hint: 'Your open pull requests, their checks, and branches that can go', slots: ['dock.monitors'], platforms: ['desktop'] },
  { id: 'control.worktree', kind: 'control', label: 'Git checkout chip', hint: 'Which branch or worktree the chat works in', slots: ['chat.header'], platforms: ['desktop'] },
  { id: 'control.changes', kind: 'control', label: 'Changes', hint: 'How many files the agent changed', slots: ['chat.header'], platforms: ['desktop', 'phone'] },
  { id: 'control.change-lines', kind: 'control', label: 'Lines added and removed', slots: ['chat.header'], platforms: ['desktop'] },
  { id: 'control.logs', kind: 'control', label: 'Agent logs', slots: ['chat.header'], platforms: ['desktop'] },
  { id: 'control.agent-monitor', kind: 'control', label: 'Agent Monitor', slots: ['chat.header'], platforms: ['desktop'] },
  { id: 'control.hardware', kind: 'control', label: 'Hardware strip', slots: ['chat.header'], platforms: ['phone'] },
  { id: 'control.computers', kind: 'control', label: 'Connected computers', slots: ['board'], platforms: ['desktop'] },
  { id: 'control.ph-subtitle', kind: 'control', label: 'Model and computer under the title', slots: ['chat.header'], platforms: ['phone'] },
  { id: 'control.thinking', kind: 'control', label: 'Reasoning', slots: ['chat.conversation'], platforms: ['desktop', 'phone'] },
  { id: 'control.stats', kind: 'control', label: 'Reply stats', slots: ['chat.conversation'], platforms: ['desktop'] },
  { id: 'control.pr-status', kind: 'control', label: 'Pull request status', slots: ['chat.conversation'], platforms: ['desktop', 'phone'] },
  { id: 'control.privacy', kind: 'control', label: 'Privacy Shield', slots: ['chat.composer'], platforms: ['desktop'] },
  { id: 'control.model', kind: 'control', label: 'Model name and picker', slots: ['chat.composer'], platforms: ['desktop', 'phone'] },
  { id: 'control.effort', kind: 'control', label: 'Effort', slots: ['chat.composer', 'titlebar.end'], platforms: ['desktop', 'phone'] },
  { id: 'control.asks', kind: 'control', label: 'Approvals', slots: ['chat.composer'], platforms: ['phone'] },
  { id: 'control.cost', kind: 'control', label: 'Cost and limits', slots: ['chat.composer'], platforms: ['desktop'] },
  { id: 'control.tools', kind: 'control', label: 'Tools and MCP menus', slots: ['chat.composer'], platforms: ['desktop'] },
  { id: 'control.internet', kind: 'control', label: 'Internet switch', slots: ['chat.composer'], platforms: ['desktop'] },
  { id: 'control.context', kind: 'control', label: 'Usage ring', slots: ['chat.composer'], platforms: ['desktop', 'phone'] },
  { id: 'control.context-count', kind: 'control', label: 'Usage numbers', slots: ['chat.composer'], platforms: ['desktop'] },
  { id: 'control.run-settings', kind: 'control', label: 'Run settings', slots: ['chat.composer'], platforms: ['phone'] },
  { id: 'control.ph-git', kind: 'control', label: 'Git', slots: ['chat.conversation'], platforms: ['phone'] },
  { id: 'control.cardmeta', kind: 'control', label: 'Model and tokens on window cards', slots: ['board'], platforms: ['desktop'] },
  { id: 'control.ci', kind: 'control', label: 'CI runners', slots: ['main'], platforms: ['desktop'] },
  { id: 'control.engine', kind: 'control', label: 'Model server details', slots: ['main'], platforms: ['desktop'] },
  { id: 'control.set-tools', kind: 'control', label: 'Advanced settings', slots: ['settings.section'], platforms: ['desktop'] },
  { id: 'control.ph-monitors', kind: 'control', label: 'Monitors row', slots: ['main'], platforms: ['phone'] },
  { id: 'control.statusbar', kind: 'control', label: 'Status bar', slots: ['main'], platforms: ['desktop'] },
  { id: 'statusitem.branch', kind: 'statusitem', label: 'Branch', hint: 'The Git branch the chat works on', slots: ['statusbar.start', 'statusbar.end'], platforms: ['desktop'] },
  { id: 'statusitem.folder', kind: 'statusitem', label: 'Folder', hint: 'The chat\'s main folder', slots: ['statusbar.start', 'statusbar.end'], platforms: ['desktop'] },
  { id: 'statusitem.model', kind: 'statusitem', label: 'Model', hint: 'The model the chat uses', slots: ['statusbar.end', 'statusbar.start'], platforms: ['desktop'] },
  { id: 'statusitem.context', kind: 'statusitem', label: 'Context used', hint: 'How much of the model\'s context the chat has used', slots: ['statusbar.end', 'statusbar.start'], platforms: ['desktop'] },
  { id: 'statusitem.cpu', kind: 'statusitem', label: 'CPU', hint: 'How busy this computer\'s processor is', slots: ['statusbar.end', 'statusbar.start'], platforms: ['desktop'] },
  { id: 'command.new-chat', kind: 'command', label: 'New agent', hint: 'Start a new chat with an agent', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.new-terminal', kind: 'command', label: 'New terminal', hint: 'Open a shell in a new pane', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-artifacts', kind: 'command', label: 'Go to Library', hint: 'Files, pictures and other artifacts your chats made', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-skills', kind: 'command', label: 'Go to Skills', hint: 'Installed skills and the skill catalog', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-models', kind: 'command', label: 'Go to Models', hint: 'Local and cloud models, providers and downloads', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-modelserver', kind: 'command', label: 'Go to Model Server', hint: 'Run local models for other apps on this machine', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-connectors', kind: 'command', label: 'Go to Connectors', hint: 'MCP servers and app integrations', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-plugins', kind: 'command', label: 'Go to Plugins', hint: 'Installed plugins and their access', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-memory', kind: 'command', label: 'Go to Memory', hint: 'Global and per-project memory', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-fleet', kind: 'command', label: 'Go to Fleet', hint: 'Every connected machine and what it is running', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.go-settings', kind: 'command', label: 'Go to Settings', hint: 'Every preference, in one page', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.refresh-chat', kind: 'command', label: 'Refresh this chat', hint: 'Read the open chat again, as pulling it up does', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.toggle-context', kind: 'command', label: 'Toggle context panel', hint: 'Show or hide the panel beside the chat', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.feedback', kind: 'command', label: 'Send feedback', hint: 'Report a bug or share an idea with the Nekko team', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.whats-new', kind: 'command', label: 'What\'s new', hint: 'The changes in this version, and the full release notes', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.what-shows', kind: 'command', label: 'Choose what shows', hint: 'Show or hide each part of a chat', slots: ['palette'], platforms: ['desktop'] },
  { id: 'command.hypergate', kind: 'command', label: 'Hypergate', hint: 'Open or connect the Hypergate daemon', slots: ['palette'], platforms: ['desktop'] },
  { id: 'overlay.palette', kind: 'overlay', label: 'Command palette', hint: 'Search and run commands', slots: ['overlay'], platforms: ['desktop'] },
  { id: 'overlay.setup', kind: 'overlay', label: 'Setup', hint: 'The first-run setup', slots: ['overlay'], platforms: ['desktop', 'phone'] },
  { id: 'overlay.feedback', kind: 'overlay', label: 'Feedback', hint: 'Send feedback to the Nekko team', slots: ['overlay'], platforms: ['desktop'] },
  { id: 'overlay.whats-new', kind: 'overlay', label: 'What\'s new', hint: 'Release notes for this version', slots: ['overlay'], platforms: ['desktop'] },
  { id: 'overlay.step-up', kind: 'overlay', label: 'Confirm it\'s you', hint: 'Asked before a guarded action on a computer', slots: ['overlay'], platforms: ['desktop', 'phone'] },
];
