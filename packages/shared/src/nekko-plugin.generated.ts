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

/** The level each kind of contribution puts a plugin at; connectors are their own type. */
export const PLUGIN_CONTRIBUTION_LEVELS: Record<keyof PluginContributes, PluginLevel | null> = {
  themes: 'style',
  pieces: 'style',
  savedPrompts: 'style',
  panels: 'mod',
  monitors: 'mod',
  commands: 'mod',
  settings: 'mod',
  layouts: 'mod',
  skills: 'mod',
  hooks: 'full',
  connectors: null,
};

/** A theme preset; every colour is `#rrggbb`. Surface and ink colours are optional. */
export interface PluginTheme { id: string; label: string; mode: 'light' | 'dark'; accent: string; accent2: string; swatch: string[]; paper?: string; surface?: string; surface2?: string; ink?: string; inkSoft?: string; inkFaint?: string; line?: string }
export interface PluginSurface { id: string; label: string; slots: string[]; entry: string }
export interface PluginCommand { id: string; label: string; shortcut: string | null }
export interface PluginLayout { id: string; label: string; entry: string }
export interface PluginSavedPrompt { id: string; label: string; text: string }
export interface PluginSkill { path: string }
export interface PluginHook { id: string; event: PluginHookEvent; name?: string; matcher?: string; command: string; timeoutMs?: number; stdin?: 'nekko' | 'claude-code' }
/** A local connector has `command` and runs a program; a remote one has an https `url`. */
export interface PluginConnector { id: string; name: string; command?: string; args?: string[]; url?: string }

export interface PluginContributes {
themes: PluginTheme[];
pieces: Record<string, boolean>;
savedPrompts: PluginSavedPrompt[];
panels: PluginSurface[];
monitors: PluginSurface[];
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
