import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  PLUGIN_LEVELS,
  pluginConnectorsFrom,
  type ClaudeCodePlugin,
  type InstalledPlugin,
  type McpServerConfig,
  type PluginConnectorSummary,
  type PluginContributions,
  type PluginInspection,
  type PluginInstallOutcome,
  type PluginLevel,
  type PluginLogEvent,
  type PluginToolAccess,
  type Customizations,
  type StyleExport,
  type StyleTheme,
  styleThemeOfDocument,
  type PluginSurfaces,
  PLUGIN_TEMPLATES,
  type PluginTemplate,
  type PluginValidation,
} from "@nekko-agent/shared";

export type {
  InstalledPlugin,
  PluginContributions,
  PluginInspection,
  PluginInstallOutcome,
  PluginLogEvent,
  PluginToolAccess,
};

/*
 * `nekko-agent plugins …` (#4324, decision 0157). The engine reads, checks and
 * installs plugins; this only sends the package and shows what came back. The
 * package goes as data, so the same command works against a remote --url.
 */

export interface PluginClient {
  pluginsList(): Promise<InstalledPlugin[]>;
  pluginsInspect(pkg: PackageRef): Promise<PluginInspection>;
  pluginsInstall(
    pkg: PackageRef,
    approve?: string,
  ): Promise<PluginInstallOutcome>;
  pluginsSetEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>;
  pluginsRemove(id: string): Promise<InstalledPlugin>;
  pluginsContributions(): Promise<PluginContributions>;
  pluginsLog(limit?: number): Promise<PluginLogEvent[]>;
  pluginsClaudeCode(): Promise<ClaudeCodePlugin[]>;
  pluginsSurfaces(): Promise<PluginSurfaces>;
  pluginsToolAccess(id: string): Promise<PluginToolAccess>;
  pluginsSetToolAccess(id: string, access: PluginToolAccess): Promise<PluginToolAccess>;
  customizationsGet(): Promise<Customizations>;
  pluginsExportStyle(opts: { name: string; theme?: StyleTheme | null }): Promise<StyleExport>;
  pluginsValidate(pkg: PackageRef): Promise<PluginValidation>;
  pluginsTemplate(
    kind: PluginTemplate,
    opts: { id: string; name: string },
  ): Promise<{ files: Record<string, string> }>;
}

export const PLUGINS_USAGE = `Usage:
  nekko-agent plugins list
  nekko-agent plugins inspect <file.nekko|plugin.zip|folder>
  nekko-agent plugins install <file.nekko|plugin.zip|folder> [--approve <fingerprint>]
  nekko-agent plugins claude-code
  nekko-agent plugins enable|disable|remove <id>
  nekko-agent plugins contributions [<id>]
  nekko-agent plugins surfaces [<slot>]
  nekko-agent plugins log
  nekko-agent plugins tools <id>
  nekko-agent plugins tools <id> ask|guardrails [<folder>...]
  nekko-agent plugins export-style <file.nekko> [<name>]
  nekko-agent plugins create <folder> [--template theme|skills|mcp|panel] [--id <id>] [--name <name>]
  nekko-agent plugins validate <folder|file.nekko>`;

/** Packages are 20 MB at most; the engine checks again. */
const MAX_BYTES = 20 * 1024 * 1024;

/** A package as the engine takes it: bytes as base64, or a path on the engine's computer. */
export type PackageRef =
  { data: string } | { path: string; marketplace?: string };

/**
 * A file goes as data, so it works against a remote --url. A folder (a Claude
 * Code plugin) goes as its path, which only a local engine can read.
 */
export function readPackage(file: string): PackageRef {
  const path = resolve(file);
  if (statSync(path).isDirectory()) return { path };
  if (statSync(path).size > MAX_BYTES)
    throw new Error(`${file} is larger than 20 MB`);
  return { data: readFileSync(path).toString("base64") };
}

const badge = (level: PluginLevel) =>
  `${PLUGIN_LEVELS[level].name} (${PLUGIN_LEVELS[level].badge})`;

/**
 * The connector badges beside the level (decision 0157): `Local connector` when
 * it starts a program, `Remote connector` with the hosts it talks to.
 */
export function connectorBadges(
  connectors: PluginConnectorSummary[] | undefined,
  long = false,
): string[] {
  const list = connectors ?? [];
  const out: string[] = [];
  if (list.some((c) => c.local))
    out.push(
      long
        ? "Local connector (Runs a program on your computer)"
        : "Local connector",
    );
  const hosts = [
    ...new Set(list.filter((c) => !c.local && c.host).map((c) => c.host!)),
  ];
  if (hosts.length)
    out.push(
      long
        ? `Remote connector (Talks to ${hosts.join(", ")})`
        : "Remote connector",
    );
  return out;
}

/** The level word, then any connector badge. A plugin with only connectors shows no level. */
const badges = (p: {
  level: PluginLevel;
  showsLevel?: boolean;
  connectors?: PluginConnectorSummary[];
}) =>
  [
    ...(p.showsLevel === false ? [] : [PLUGIN_LEVELS[p.level].name]),
    ...connectorBadges(p.connectors),
  ].join(", ");

/** The consent sheet, as text: what the plugin is, what it can do, and how to approve it. */
export function describeInspection(i: PluginInspection, file: string): string {
  const m = i.manifest;
  const lines = [`${m.name} ${m.version} (${m.id})`];
  if (i.showsLevel !== false) lines.push(`Level: ${badge(m.level)}`);
  for (const c of connectorBadges(i.connectors, true))
    lines.push(`Connector: ${c}`);
  for (const r of i.levelReasons)
    lines.push(`  ${PLUGIN_LEVELS[r.level].name}: ${r.because}`);
  const section = (title: string, items: string[]) => {
    if (items.length) lines.push(title, ...items.map((x) => `  ${x}`));
  };
  section("Adds:", i.consent.adds);
  section("Asks to:", i.consent.asks);
  section("Runs:", i.consent.runs);
  lines.push(
    i.signature.verified
      ? `Verified by Nekko (${i.signature.keyId})`
      : `Not verified: ${i.signature.reason ?? "unsigned"}`,
  );
  if (i.installed) {
    lines.push(`Installed now: ${i.installed.version}`);
    for (const g of i.accessGrows) lines.push(`  This update: ${g}`);
  }
  if (i.imported?.notes.length) {
    lines.push("Not brought over from Claude Code:");
    for (const n of i.imported.notes) lines.push(`  ${n}`);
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

/** The plugin's name and id from its folder's name: `my-panel` is "My panel", `local.my-panel`. */
export function namesFor(folder: string): { name: string; id: string } {
  const words = basename(resolve(folder))
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toLowerCase();
  const slug = words.replace(/ /g, "-").slice(0, 60) || "plugin";
  const name = words ? words[0].toUpperCase() + words.slice(1) : "My plugin";
  return { name, id: `local.${slug}` };
}

/** `validate`'s report, as text. */
export function describeValidation(v: PluginValidation, target: string): string {
  const lines: string[] = [];
  const m = v.manifest;
  if (m) {
    lines.push(`${m.name} ${m.version} (${m.id})`);
    if (v.showsLevel) lines.push(`Level: ${badge(m.level)}`);
    for (const c of connectorBadges(v.connectors, true))
      lines.push(`Connector: ${c}`);
    for (const r of v.levelReasons)
      lines.push(`  ${PLUGIN_LEVELS[r.level].name}: ${r.because}`);
  }
  lines.push(
    `${v.files} file${v.files === 1 ? "" : "s"}, ${(v.bytes / 1024).toFixed(1)} KB`,
  );
  if (v.errors.length) {
    lines.push("Problems (it won't install until they're fixed):");
    for (const e of v.errors) lines.push(`  ${e}`);
  }
  if (v.warnings.length) {
    lines.push("Worth fixing:");
    for (const w of v.warnings) lines.push(`  ${w}`);
  }
  lines.push(
    v.ok
      ? `It installs: nekko-agent plugins install ${target}`
      : "It does not install yet.",
  );
  return lines.join("\n");
}

export interface PluginFlags {
  template?: string;
  id?: string;
  name?: string;
}

/** The usage error, or the command's result (`exitCode` 4 when approval is still needed, 1 when validate finds problems). */
export async function pluginsCommand(
  client: PluginClient,
  args: string[],
  approve: string | undefined,
  json: boolean,
  flags: PluginFlags = {},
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
            `${p.enabled ? "on " : "off"}  ${p.id} ${p.version}  ${badges(p)}${p.verified ? "  Verified" : ""}`,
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
  if (sub === "surfaces") {
    const reg = await client.pluginsSurfaces();
    const slot = target;
    if (slot && !reg.slots.some((s) => s.id === slot))
      throw new Error(
        `${slot} is not a slot. Slots: ${reg.slots.map((s) => s.id).join(", ")}`,
      );
    const items = slot
      ? reg.items.filter((i) => i.slots.includes(slot as never))
      : reg.items;
    if (json) return { output: { ...reg, items } };
    const lines = items.map(
      (i) =>
        `${i.kind.padEnd(8)} ${i.id.padEnd(28)} ${i.label}  [${i.slots.join(", ")}]${i.from ? `  from ${i.from.name}` : ""}`,
    );
    if (reg.safeMode) lines.unshift("Safe mode: every plugin is off.");
    for (const p of reg.problems) lines.push(`Left out: ${p}`);
    return { output: lines.join("\n") };
  }
  if (sub === "claude-code") {
    const found = await client.pluginsClaudeCode();
    if (json) return { output: found };
    if (!found.length)
      return {
        output: "No Claude Code plugins are installed on this computer.",
      };
    return {
      output: found
        .map((c) => {
          const state = !c.installedVersion
            ? `add: nekko-agent plugins install ${c.path}`
            : c.installedVersion === c.version
              ? "added"
              : `added ${c.installedVersion}, update: nekko-agent plugins install ${c.path}`;
          return `${c.name} ${c.version} (${c.marketplace})  ${state}`;
        })
        .join("\n"),
    };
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
            `${new Date(e.at).toISOString()}  ${e.event.padEnd(9)} ${e.plugin} ${e.version}${e.detail ? `  ${e.detail.answer}: ${e.detail.detail}${e.detail.isError ? " (failed)" : ""}` : ""}`,
        )
        .join("\n"),
    };
  }
  if (!target) return { usage: PLUGINS_USAGE };
  // Your look as a Style plugin (#4335): what shows and the theme, nothing that runs.
  if (sub === "export-style") {
    const name = args.slice(2).join(" ").trim() || "My setup";
    const doc = await client.customizationsGet();
    const out = await client.pluginsExportStyle({
      name,
      theme: styleThemeOfDocument(doc.theme),
    });
    const file = resolve(target);
    writeFileSync(file, Buffer.from(out.data, "base64"));
    return {
      output: json
        ? { id: out.id, file }
        : `Wrote ${file} (${out.id}). Install it elsewhere with: nekko-agent plugins install ${file}`,
    };
  }
  // Writing plugins (#4342): a starting folder from the engine's templates, written here.
  if (sub === "create") {
    const kind = (flags.template ?? "skills") as PluginTemplate;
    if (!PLUGIN_TEMPLATES.includes(kind))
      throw new Error(
        `There is no "${kind}" template. Use ${PLUGIN_TEMPLATES.join(", ")}.`,
      );
    const folder = resolve(target);
    if (existsSync(folder) && readdirSync(folder).length)
      throw new Error(`${folder} is not empty. Pick a new folder.`);
    const names = namesFor(folder);
    const { files } = await client.pluginsTemplate(kind, {
      id: flags.id ?? names.id,
      name: flags.name ?? names.name,
    });
    for (const [path, text] of Object.entries(files)) {
      const at = join(folder, path);
      if (!at.startsWith(folder + "/") && !at.startsWith(folder + "\\"))
        throw new Error(`The template named ${path}, outside the folder.`);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
    const written = Object.keys(files).sort();
    if (json) return { output: { folder, template: kind, files: written } };
    return {
      output: [
        `Made a ${kind} plugin in ${folder}:`,
        ...written.map((f) => `  ${f}`),
        "",
        "Next:",
        `  nekko-agent plugins validate ${target}`,
        `  nekko-agent plugins install ${target}`,
      ].join("\n"),
    };
  }
  if (sub === "validate") {
    const v = await client.pluginsValidate(readPackage(target));
    return {
      output: json ? v : describeValidation(v, target),
      exitCode: v.ok ? undefined : 1,
    };
  }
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
      output: `${verb}: ${p.name} (${p.id}), ${badges(p)}, ${p.enabled ? "on" : "off"}`,
    };
  }
  if (sub === "enable" || sub === "disable") {
    const p = await client.pluginsSetEnabled(target, sub === "enable");
    return { output: json ? p : `${p.id} is ${p.enabled ? "on" : "off"}` };
  }
  // tools:run (#4334): the folders a plugin's tool runs may use, and whether each asks first.
  if (sub === "tools") {
    const [policy, ...folders] = args.slice(2);
    let access: PluginToolAccess;
    if (policy === undefined) access = await client.pluginsToolAccess(target);
    else if (policy === "ask" || policy === "guardrails")
      access = await client.pluginsSetToolAccess(target, {
        policy,
        folders: folders.map((f) => resolve(f)),
      });
    else return { usage: PLUGINS_USAGE };
    if (json) return { output: access };
    const how =
      access.policy === "ask"
        ? "asks before every run"
        : "asks for commands, and for file changes the guardrails flag";
    return {
      output: [
        `${target} ${how}.`,
        access.folders.length
          ? `Folders:\n${access.folders.map((f) => `  ${f}`).join("\n")}`
          : "No folders yet: it can't run anything.",
      ].join("\n"),
    };
  }
  if (sub === "remove") {
    const p = await client.pluginsRemove(target);
    return { output: json ? p : `Removed ${p.id}` };
  }
  return { usage: PLUGINS_USAGE };
}

export interface ConnectorClient {
  getSettings(): Promise<{ mcpServers?: McpServerConfig[] }>;
  pluginsContributions(): Promise<PluginContributions>;
}

export const CONNECTORS_USAGE = `Usage:
  nekko-agent connectors list`;

/**
 * `nekko-agent connectors list` (#4329): the MCP servers the agent can use, the
 * person's own and those a plugin that is on brings. Starts none of them.
 */
export async function connectorsCommand(
  client: ConnectorClient,
  args: string[],
  json: boolean,
): Promise<{ output: unknown } | { usage: string }> {
  const [sub] = args;
  if (sub !== undefined && sub !== "list") return { usage: CONNECTORS_USAGE };
  const [settings, contributions] = await Promise.all([
    client.getSettings(),
    // An engine without plugins brings none.
    client
      .pluginsContributions()
      .catch(() => ({ items: [], problems: [], safeMode: false })),
  ]);
  const own = (settings.mcpServers ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    on: s.enabled,
    local: !s.url,
    where: s.url ? s.url : [s.command, ...s.args].join(" "),
    from: null as null | { id: string; name: string },
  }));
  const fromPlugins = pluginConnectorsFrom(contributions.items).map((c) => ({
    id: c.serverId,
    name: c.name,
    on: true,
    local: c.local,
    where: c.where,
    from: { id: c.pluginId, name: c.pluginName },
  }));
  const all = [...own, ...fromPlugins];
  if (json) return { output: all };
  if (!all.length)
    return {
      output:
        "No connectors. Add one in Settings, or install a plugin that brings one.",
    };
  return {
    output: all
      .map(
        (c) =>
          `${c.on ? "on " : "off"}  ${c.name}  ${c.local ? "local" : "remote"}  ${c.where}${c.from ? `  From ${c.from.name}` : ""}`,
      )
      .join("\n"),
  };
}
