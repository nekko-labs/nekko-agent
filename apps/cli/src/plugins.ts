import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  PLUGIN_LEVELS,
  type PluginLevel,
  type PluginManifest,
} from "@nekko-agent/shared";

/*
 * `nekko-agent plugins …` (#4324, decision 0157). The engine reads, checks and
 * installs plugins; this only sends the package and shows what came back. The
 * package goes as data, so the same command works against a remote --url.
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

export interface PluginInspection {
  manifest: PluginManifest;
  levelReasons: Array<{ level: PluginLevel; because: string }>;
  signature: { verified: boolean; keyId?: string; reason?: string };
  contentHash: string;
  fingerprint: string;
  installed?: InstalledPlugin;
  accessGrows: string[];
  needsApproval: boolean;
}

export type PluginInstallOutcome =
  | { status: "unchanged" | "installed"; plugin: InstalledPlugin }
  | { status: "updated"; plugin: InstalledPlugin; from: string }
  | { status: "needsApproval"; inspection: PluginInspection };

export interface PluginContribution {
  kind: string;
  id: string;
  part: string;
  label?: string;
  path?: string;
  detail: unknown;
  from: {
    plugin: string;
    name: string;
    version: string;
    level: PluginLevel;
    verified: boolean;
  };
}

export interface PluginContributions {
  items: PluginContribution[];
  problems: string[];
  safeMode: boolean;
}

export interface PluginLogEvent {
  at: number;
  event: "installed" | "updated" | "enabled" | "disabled" | "removed";
  plugin: string;
  name: string;
  version: string;
  level: PluginLevel;
}

export interface PluginClient {
  pluginsList(): Promise<InstalledPlugin[]>;
  pluginsInspect(pkg: { data: string }): Promise<PluginInspection>;
  pluginsInstall(
    pkg: { data: string },
    approve?: string,
  ): Promise<PluginInstallOutcome>;
  pluginsSetEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>;
  pluginsRemove(id: string): Promise<InstalledPlugin>;
  pluginsContributions(): Promise<PluginContributions>;
  pluginsLog(limit?: number): Promise<PluginLogEvent[]>;
}

export const PLUGINS_USAGE = `Usage:
  nekko-agent plugins list
  nekko-agent plugins inspect <file.nekko>
  nekko-agent plugins install <file.nekko> [--approve <fingerprint>]
  nekko-agent plugins enable|disable|remove <id>
  nekko-agent plugins contributions [<id>]
  nekko-agent plugins log`;

/** Packages are 20 MB at most; the engine checks again. */
const MAX_BYTES = 20 * 1024 * 1024;

export function readPackage(file: string): { data: string } {
  const path = resolve(file);
  if (statSync(path).size > MAX_BYTES)
    throw new Error(`${file} is larger than 20 MB`);
  return { data: readFileSync(path).toString("base64") };
}

const badge = (level: PluginLevel) =>
  `${PLUGIN_LEVELS[level].name} (${PLUGIN_LEVELS[level].badge})`;

/** The consent sheet, as text: what the plugin is, what it can do, and how to approve it. */
export function describeInspection(i: PluginInspection, file: string): string {
  const m = i.manifest;
  const lines = [
    `${m.name} ${m.version} (${m.id})`,
    `Level: ${badge(m.level)}`,
  ];
  for (const r of i.levelReasons)
    lines.push(`  ${PLUGIN_LEVELS[r.level].name}: ${r.because}`);
  if (m.permissions.length)
    lines.push(`Permissions: ${m.permissions.join(", ")}`);
  if (m.network.hosts.length)
    lines.push(`Can reach: ${m.network.hosts.join(", ")}`);
  for (const c of m.contributes.connectors) {
    lines.push(
      c.command
        ? `Connector ${c.name}: runs ${[c.command, ...(c.args ?? [])].join(" ")} on this computer`
        : `Connector ${c.name}: talks to ${c.url}`,
    );
  }
  for (const h of m.contributes.hooks)
    lines.push(`Hook ${h.id} (${h.event}): runs ${h.command}`);
  lines.push(
    i.signature.verified
      ? `Verified by Nekko (${i.signature.keyId})`
      : `Not verified: ${i.signature.reason ?? "unsigned"}`,
  );
  if (i.installed) {
    lines.push(`Installed now: ${i.installed.version}`);
    for (const g of i.accessGrows) lines.push(`  This update: ${g}`);
  }
  if (i.needsApproval) {
    lines.push(
      "",
      "To install it, approve exactly this package:",
      `  nekko-agent plugins install ${file} --approve ${i.fingerprint}`,
    );
  }
  return lines.join("\n");
}

/** The usage error, or the command's result (`exitCode` 4 when approval is still needed). */
export async function pluginsCommand(
  client: PluginClient,
  args: string[],
  approve: string | undefined,
  json: boolean,
): Promise<{ output: unknown; exitCode?: number } | { usage: string }> {
  const [sub, target] = args;
  if (sub === undefined || sub === "list") {
    const list = await client.pluginsList();
    if (json) return { output: list };
    if (!list.length) return { output: "No plugins installed." };
    return {
      output: list
        .map(
          (p) =>
            `${p.enabled ? "on " : "off"}  ${p.id} ${p.version}  ${PLUGIN_LEVELS[p.level].name}${p.verified ? "  Verified" : ""}`,
        )
        .join("\n"),
    };
  }
  if (sub === "contributions") {
    const c = await client.pluginsContributions();
    const items = target
      ? c.items.filter((i) => i.from.plugin === target)
      : c.items;
    if (json) return { output: { ...c, items } };
    const lines = items.map(
      (i) => `${i.kind.padEnd(11)} ${i.id}${i.label ? `  ${i.label}` : ""}`,
    );
    if (c.safeMode) lines.unshift("Safe mode: every plugin is off.");
    if (!items.length && !c.safeMode)
      lines.push(
        target
          ? `${target} adds nothing, or is off.`
          : "No plugin adds anything right now.",
      );
    for (const p of c.problems) lines.push(`Left out: ${p}`);
    return { output: lines.join("\n") };
  }
  if (sub === "log") {
    const events = await client.pluginsLog();
    if (json) return { output: events };
    if (!events.length)
      return { output: "Nothing has happened to a plugin yet." };
    return {
      output: events
        .map(
          (e) =>
            `${new Date(e.at).toISOString()}  ${e.event.padEnd(9)} ${e.plugin} ${e.version}`,
        )
        .join("\n"),
    };
  }
  if (!target) return { usage: PLUGINS_USAGE };
  if (sub === "inspect") {
    const i = await client.pluginsInspect(readPackage(target));
    return { output: json ? i : describeInspection(i, target) };
  }
  if (sub === "install") {
    const out = await client.pluginsInstall(readPackage(target), approve);
    if (out.status === "needsApproval")
      return {
        output: json ? out : describeInspection(out.inspection, target),
        exitCode: 4,
      };
    if (json) return { output: out };
    const p = out.plugin;
    const verb =
      out.status === "updated"
        ? `Updated from ${out.from} to ${p.version}`
        : out.status === "unchanged"
          ? "Already installed"
          : "Installed";
    return {
      output: `${verb}: ${p.name} (${p.id}), ${PLUGIN_LEVELS[p.level].name}, ${p.enabled ? "on" : "off"}`,
    };
  }
  if (sub === "enable" || sub === "disable") {
    const p = await client.pluginsSetEnabled(target, sub === "enable");
    return { output: json ? p : `${p.id} is ${p.enabled ? "on" : "off"}` };
  }
  if (sub === "remove") {
    const p = await client.pluginsRemove(target);
    return { output: json ? p : `Removed ${p.id}` };
  }
  return { usage: PLUGINS_USAGE };
}
