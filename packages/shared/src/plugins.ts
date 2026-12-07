import type { PluginLevel, PluginManifest } from './nekko-plugin.generated.js';

/*
 * What nekkod's `plugins:*` channels answer (#4324 to #4326, decision 0157).
 * The engine reads, checks and installs plugins; clients only show this.
 */

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  level: PluginLevel;
  enabled: boolean;
  permissions: string[];
  contentHash: string;
  fingerprint: string;
  verified: boolean;
  keyId?: string;
  installedAt: number;
}

/** The consent sheet's words, made by the engine so every client says the same. */
export interface PluginConsent {
  /** What it adds to Nekko. */
  adds: string[];
  /** The permissions it asks for. */
  asks: string[];
  /** Programs it runs on this computer, and servers it talks to. */
  runs: string[];
}

export interface PluginInspection {
  manifest: PluginManifest;
  consent: PluginConsent;
  levelReasons: Array<{ level: PluginLevel; because: string }>;
  signature: { verified: boolean; keyId?: string; reason?: string };
  contentHash: string;
  /** What to approve with: bound to these bytes, the level and the access asked for. */
  fingerprint: string;
  installed?: InstalledPlugin;
  /** What an update asks for that the installed version did not. */
  accessGrows: string[];
  needsApproval: boolean;
}

export type PluginInstallOutcome =
  | { status: 'unchanged' | 'installed'; plugin: InstalledPlugin }
  | { status: 'updated'; plugin: InstalledPlugin; from: string }
  | { status: 'needsApproval'; inspection: PluginInspection };

/** A package for `plugins:inspect` and `plugins:install`: a path on the engine's computer, or the bytes as base64. */
export type PluginPackageRef = { path: string } | { data: string };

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

export interface PluginLogEvent {
  at: number;
  event: 'installed' | 'updated' | 'enabled' | 'disabled' | 'removed';
  plugin: string;
  name: string;
  version: string;
  level: PluginLevel;
}
