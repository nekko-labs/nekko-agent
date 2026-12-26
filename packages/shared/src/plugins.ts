import type { PluginLevel, PluginManifest, SurfaceEntry, SurfaceSlot } from './nekko-plugin.generated.js';

/*
 * What nekkod's `plugins:*` channels answer (#4324 to #4326, decision 0157).
 * The engine reads, checks and installs plugins; clients only show this.
 */

/** A connector a plugin brings, as its badge shows it (decision 0157). */
export interface PluginConnectorSummary {
  id: string;
  name: string;
  /** Runs a program on this computer. */
  local: boolean;
  /** The host a remote connector talks to. */
  host?: string;
}

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  level: PluginLevel;
  enabled: boolean;
  permissions: string[];
  /** The connectors it brings, for the Local connector and Remote connector badges. */
  connectors?: PluginConnectorSummary[];
  /** False for a plugin that brings only connectors: it shows no level badge. */
  showsLevel: boolean;
  contentHash: string;
  fingerprint: string;
  verified: boolean;
  keyId?: string;
  installedAt: number;
  /** On Nekko's plugin safety list (#4338): it stays installed but does nothing. */
  blocked?: PluginBlocked;
  /** A development copy of an official plugin (#4948), `dev.<id>`: unverified, removed when `plugin dev --official` stops. */
  dev?: boolean;
  /** Set for a plugin installed from a Git URL (#4825); a catalog plugin has none. */
  source?: PluginGitSource;
}

/** The Git repository a plugin was read from: the https URL, the branch, tag or commit asked for, and the full commit read. */
export interface PluginGitSource {
  kind: 'git';
  url: string;
  ref?: string;
  commit: string;
}

/** Why Nekko stopped a plugin everywhere (the safety list, #4338). */
export interface PluginBlocked {
  id: string;
  reason: string;
  advisoryUrl?: string;
}

/** One plugin in Nekko's catalog, as `plugins:catalog` lists it (#4338, #4339). */
export interface CatalogPlugin {
  id: string;
  /** From the community catalog (#4704), listed by the GitHub account `author`. Nekko Labs didn't make it. */
  community?: boolean;
  author?: string;
  source: { repo: string; path?: string };
  description?: string;
  categories: string[];
  /** Nekko's pick for the Featured row; only the official catalog can say so. */
  featured?: boolean;
  /** The date it was first listed, ISO 8601, for Newly added. */
  added?: string;
  /** A picture for lists and a few for the plugin's page: paths inside the plugin's folder, read with `plugins:catalogImage`. */
  preview?: string;
  screenshots?: string[];
  license?: string;
  homepage?: string;
  /** Newest first. */
  releases: { version: string; commit: string; level: PluginLevel; name?: string; minimumNekko?: string; permissions: string[]; files?: { path: string; sha256: string; size: number }[] }[];
  /** The release this Nekko Agent installs; absent when every release needs a newer one. */
  available?: { version: string; level: PluginLevel; commit: string };
  /** The version installed here, if any. */
  installed?: string;
  /** How often it was installed from the catalog, as Nekko Cloud counts it (#4931); absent when that isn't known. */
  installs?: number;
  blocked?: PluginBlocked;
}

/** The categories the browse page shows as tabs; a catalog may list others, which are not shown as a tab. */
export const PLUGIN_CATEGORIES = ['themes', 'languages', 'panels', 'skills', 'connectors', 'layouts'] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** `plugins:catalogImage`: a listed picture, ready for an `<img src>`. */
export interface CatalogImage {
  mime: string;
  dataUrl: string;
}

/** `plugins:catalog`: Nekko's catalog, and when it was fetched. `error` says why a kept copy is shown. */
export interface PluginCatalog {
  catalog: { name: string; owner: string; official: boolean; plugins: CatalogPlugin[]; skipped?: string[] };
  fetchedAt: number;
  error?: string;
}

/** `plugins:catalogInspect`: as `plugins:inspect`, with the catalog release it would install. */
export type CatalogInspection = PluginInspection & { release: { version: string; commit: string; community?: { author: string; repo: string } } };

/** The consent sheet's words, made by the engine so every client says the same. */
export interface PluginConsent {
  /** What it adds to Nekko. */
  adds: string[];
  /** The permissions it asks for. */
  asks: string[];
  /** Programs it runs on this computer, and servers it talks to. */
  runs: string[];
  /** Its saved prompts in full, to read before installing (#5463). Absent when it has none. */
  prompts?: Array<{ id: string; label: string; text: string }>;
}

export interface PluginInspection {
  manifest: PluginManifest;
  consent: PluginConsent;
  levelReasons: Array<{ level: PluginLevel; because: string }>;
  connectors: PluginConnectorSummary[];
  showsLevel: boolean;
  signature: { verified: boolean; keyId?: string; reason?: string };
  contentHash: string;
  /** What to approve with: bound to these bytes, the level and the access asked for. */
  fingerprint: string;
  installed?: InstalledPlugin;
  /** What an update asks for that the installed version did not. */
  accessGrows: string[];
  needsApproval: boolean;
  /** Set when a Claude Code plugin was turned into this package (#4331): what did not come over. */
  imported?: { from: 'claude-code'; notes: string[] };
  /** Set when it was fetched from a Git URL (#4825). */
  source?: PluginGitSource;
  /** Set when it starts programs and this computer has no sandbox to keep them out of files and logins (#4665): why. */
  unconfined?: string;
}

/** What `inspectGitPlugin` returns: an inspection that always names the repository and commit read. */
export type GitInspection = PluginInspection & { source: PluginGitSource };

/** `plugins:validate` (#4342): what installing would refuse, warnings, and the level and why. Installs nothing. */
export interface PluginValidation {
  /** No errors: it installs. */
  ok: boolean;
  errors: string[];
  warnings: string[];
  manifest?: PluginManifest;
  levelReasons: Array<{ level: PluginLevel; because: string }>;
  showsLevel: boolean;
  connectors: PluginConnectorSummary[];
  files: number;
  bytes: number;
}

/** The starting folders `plugins:template` writes. */
export const PLUGIN_TEMPLATES = ['theme', 'prompt', 'skills', 'mcp', 'remote', 'panel', 'status', 'layout'] as const;
export type PluginTemplate = (typeof PLUGIN_TEMPLATES)[number];

/** A Claude Code plugin installed on the engine's computer (`~/.claude/plugins/cache`). */
export interface ClaudeCodePlugin {
  name: string;
  marketplace: string;
  version: string;
  /** Its folder, to inspect and install from: `{ path, marketplace }`. */
  path: string;
  /** Turned on in Claude Code. */
  enabled: boolean;
  /** The id it gets as a Nekko plugin. */
  id: string;
  /** The version installed as a Nekko plugin, if it is. */
  installedVersion?: string;
}

export type PluginInstallOutcome =
  | { status: 'unchanged' | 'installed'; plugin: InstalledPlugin }
  | { status: 'updated'; plugin: InstalledPlugin; from: string }
  | { status: 'needsApproval'; inspection: PluginInspection };

/**
 * A package for `plugins:inspect` and `plugins:install`: a path on the engine's
 * computer (a `.nekko` file, a zip, or a Claude Code plugin's folder), or a zip
 * as base64. A Claude Code plugin is turned into a package by the engine.
 */
export type PluginPackageRef = ({ path: string } | { data: string }) & {
  /** The Claude Code marketplace a Claude Code plugin came from, for its id. */
  marketplace?: string;
};

export interface PluginContribution {
  kind: string;
  /** `<plugin id>:<part id>`. */
  id: string;
  part: string;
  label?: string;
  path?: string;
  detail: unknown;
  from: { plugin: string; name: string; version: string; level: PluginLevel; verified: boolean };
}

export interface PluginContributions {
  items: PluginContribution[];
  problems: string[];
  safeMode: boolean;
}

/** A saved prompt a plugin that is on brings: the person puts it in a message themselves (#5463). */
export interface PluginPrompt {
  /** `<plugin id>:<part id>`. */
  id: string;
  name: string;
  body: string;
  /** The plugin's name. */
  from: string;
}

/** The saved prompts among what the plugins add; anything misshapen is left out. */
export function promptsFromPlugins(items: PluginContribution[]): PluginPrompt[] {
  return items.flatMap((c) => {
    const text = c.kind === 'savedPrompt' ? (c.detail as { text?: unknown } | null)?.text : undefined;
    return typeof text === 'string' && text && c.label ? [{ id: c.id, name: c.label, body: text, from: c.from.name }] : [];
  });
}

export interface PluginLogEvent {
  at: number;
  event: 'installed' | 'updated' | 'enabled' | 'disabled' | 'removed' | 'toolRun';
  plugin: string;
  name: string;
  version: string;
  level: PluginLevel;
  /** For `toolRun`: the tool, what it touched (never file contents), the answer and whether it failed. */
  detail?: PluginToolRunDetail;
}

/** One tool run a plugin asked for, as the plugin log keeps it (#4334). */
export interface PluginToolRunDetail {
  tool: string;
  detail: string;
  /** `approved` (the person said yes), `ran` (Guardrails let it through), `denied` or `refused` (it named a credential). */
  answer: string;
  isError: boolean;
}

/** The agent tools a plugin with `tools:run` may run (decision 0033). */
export const PLUGIN_RUNNABLE_TOOLS = ['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'bash'] as const;
export type PluginRunnableTool = (typeof PLUGIN_RUNNABLE_TOOLS)[number];

/**
 * What a plugin's tool runs may reach, as the person set it (#4334): only these
 * folders, and `ask` (every run asks, where each plugin starts) or `guardrails`
 * (only risky runs ask). A plugin never sets this itself.
 */
export interface PluginToolAccess {
  folders: string[];
  policy: 'ask' | 'guardrails';
}

/** A plugin's tool run waiting for the person's yes or no. */
export interface PluginToolAsk {
  id: string;
  plugin: string;
  name: string;
  tool: string;
  input: Record<string, unknown>;
  reason: string;
  severity: 'low' | 'medium' | 'high';
}

export interface PluginToolResult {
  isError: boolean;
  output: string;
}

/** A connector a plugin that is on brings, as the MCP lists show it (#4329). */
export interface PluginMcpConnector {
  /** The id it runs under in nekkod, and in its tools' names (`mcp__<serverId>__<tool>`). */
  serverId: string;
  /** `<plugin id>:<connector id>`. */
  id: string;
  name: string;
  pluginId: string;
  pluginName: string;
  /** Runs a program on this computer. */
  local: boolean;
  /** The program line for a local one, the host for a remote one. */
  where: string;
}

/** The id nekkod runs a plugin connector under: `acme.notes:notes` → `acme-notes-notes` (plugins.rs `connector_server_id`). */
export function connectorServerId(qualified: string): string {
  return qualified.replace(/[^A-Za-z0-9-]/g, '-');
}

/** One language a plugin brings (`plugins:languages`): `texts` maps the app's English texts to it. */
export interface PluginLanguagePack { plugin: string; name: string; id: string; label: string; texts: Record<string, string> }

/** The connectors in `plugins:contributions`, for the MCP lists. Never copied into settings. */
export function pluginConnectorsFrom(items: PluginContribution[]): PluginMcpConnector[] {
  return items.filter((c) => c.kind === 'connector').map((c) => {
    const d = (c.detail ?? {}) as { command?: string; args?: string[]; url?: string };
    const local = typeof d.command === 'string';
    const host = d.url ? d.url.replace(/^https:\/\//, '').split(/[/?#]/)[0] : '';
    return {
      serverId: connectorServerId(c.id),
      id: c.id,
      name: c.label ?? c.part,
      pluginId: c.from.plugin,
      pluginName: c.from.name,
      local,
      where: local ? [d.command, ...(d.args ?? [])].join(' ') : host,
    };
  });
}

/** A hook a plugin that is on brings, as Settings › Hooks lists it (#4330). */
export interface PluginHookRow {
  /** `<plugin id>:<hook id>`. */
  id: string;
  name?: string;
  event: 'PreToolUse' | 'PostToolUse' | 'TurnEnd';
  matcher?: string;
  command: string;
  pluginId: string;
  pluginName: string;
}

/** The hooks in `plugins:contributions`. nekkod runs them from the plugin's folder; they are never copied into settings. */
export function pluginHooksFrom(items: PluginContribution[]): PluginHookRow[] {
  return items.filter((c) => c.kind === 'hook').map((c) => {
    const d = (c.detail ?? {}) as { event?: PluginHookRow["event"]; matcher?: string; command?: string; name?: string };
    return {
      id: c.id,
      name: d.name ?? c.label,
      event: d.event ?? 'PreToolUse',
      matcher: d.matcher,
      command: d.command ?? '',
      pluginId: c.from.plugin,
      pluginName: c.from.name,
    };
  });
}

/** The surface registry as the engine sends it (`plugins:surfaces`, #4332). */
export interface PluginSurfaces {
  /** Official surfaces first, then what the plugins that are on add. */
  items: SurfaceEntry[];
  slots: Array<{ id: SurfaceSlot; about: string }>;
  problems: string[];
  safeMode: boolean;
}
