import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { basename, dirname, join, resolve } from "node:path";
import {
  PLUGIN_LEVELS,
  pluginConnectorsFrom,
  type CatalogInspection,
  type GitInspection,
  type ClaudeCodePlugin,
  type PluginCatalog,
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
  type CustomizationsPatch,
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
  /** `plugin dev --official` (#4948): the folder installed as `dev.<id>`. */
  pluginsInstallDev(
    pkg: PackageRef,
    approve?: string,
  ): Promise<PluginInstallOutcome>;
  pluginsSetEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>;
  pluginsRemove(id: string): Promise<InstalledPlugin>;
  pluginsContributions(): Promise<PluginContributions>;
  pluginsLog(limit?: number): Promise<PluginLogEvent[]>;
  pluginsClaudeCode(): Promise<ClaudeCodePlugin[]>;
  pluginsCatalog(refresh?: boolean): Promise<PluginCatalog>;
  pluginsCatalogInspect(id: string): Promise<CatalogInspection>;
  pluginsCatalogInstall(id: string, approve?: string): Promise<PluginInstallOutcome>;
  pluginsInspectGit(url: string, ref?: string): Promise<GitInspection>;
  pluginsInstallGit(url: string, ref?: string, approve?: string): Promise<PluginInstallOutcome>;
  pluginsSurfaces(): Promise<PluginSurfaces>;
  pluginsToolAccess(id: string): Promise<PluginToolAccess>;
  pluginsSetToolAccess(id: string, access: PluginToolAccess): Promise<PluginToolAccess>;
  customizationsGet(): Promise<Customizations>;
  customizationsUpdate(patch: CustomizationsPatch): Promise<Customizations>;
  pluginsExportStyle(opts: { name: string; theme?: StyleTheme | null }): Promise<StyleExport>;
  pluginsValidate(pkg: PackageRef): Promise<PluginValidation>;
  pluginsTemplate(
    kind: PluginTemplate,
    opts: { id: string; name: string },
  ): Promise<{ files: Record<string, string> }>;
}

export const PLUGINS_USAGE = `Usage:
  nekko-agent plugins list
  nekko-agent plugins catalog
  nekko-agent plugins inspect <file.nekko|plugin.zip|folder|catalog id>
  nekko-agent plugins inspect --git <https url> [--ref <branch|tag|commit>]
  nekko-agent plugins install <file.nekko|plugin.zip|folder|catalog id> [--approve <fingerprint>]
  nekko-agent plugins install --git <https url> [--ref <branch|tag|commit>] [--approve <fingerprint>]
  nekko-agent plugins claude-code
  nekko-agent plugins enable|disable|remove <id>
  nekko-agent plugins contributions [<id>]
  nekko-agent plugins surfaces [<slot>]
  nekko-agent plugins log
  nekko-agent plugins tools <id>
  nekko-agent plugins tools <id> ask|guardrails [<folder>...]
  nekko-agent plugins export-style <file.nekko> [<name>]
  nekko-agent plugins layout [<layout id>|nekko]
  nekko-agent plugins create <folder> [--template theme|prompt|skills|mcp|remote|panel|status|layout] [--id <id>] [--name <name>]
  nekko-agent plugins validate <folder|file.nekko>
  nekko-agent plugins validate --official <folder>
  nekko-agent plugins dev <folder>
  nekko-agent plugins dev --official <folder>`;

/** Packages are 20 MB at most; the engine checks again. */
const MAX_BYTES = 20 * 1024 * 1024;

/** A package as the engine takes it: bytes as base64, or a path on the engine's computer. */
export type PackageRef =
  { data: string } | { path: string; marketplace?: string; official?: boolean };

/**
 * A file goes as data, so it works against a remote --url. A folder (a Claude
 * Code plugin) goes as its path, which only a local engine can read.
 */
/** A plugin id from Nekko's catalog rather than a file: `nekko.<name>`, when no such file or folder is here. */
export function isCatalogId(target: string): boolean {
  return /^nekko\.[a-z0-9-]+$/.test(target) && !existsSync(resolve(target));
}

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

/** What `install` prints: the consent sheet and exit code 4 while approval is needed, else one line. */
function installResult(
  out: PluginInstallOutcome,
  target: string,
  json: boolean,
): { output: unknown; exitCode?: number } {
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
  const from = p.source ? `, from ${p.source.url}@${p.source.commit.slice(0, 12)}` : "";
  return {
    output: `${verb}: ${p.name} (${p.id}), ${badges(p)}, ${p.enabled ? "on" : "off"}${from}`,
  };
}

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
  if (i.unconfined) section("Not confined:", [`Nothing on this computer keeps it out of your saved logins: ${i.unconfined}.`]);
  for (const p of i.consent.prompts ?? [])
    section(`The prompt "${p.label}" says:`, p.text.split("\n"));
  lines.push(
    i.signature.verified
      ? `Verified by Nekko (${i.signature.keyId})`
      : `Not verified: ${i.signature.reason ?? "unsigned"}`,
  );
  if (i.source) {
    lines.push(
      `From Git: ${i.source.url}${i.source.ref ? ` (${i.source.ref})` : ""}, commit ${i.source.commit.slice(0, 12)}. Not from Nekko's catalog.`,
    );
  }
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

/**
 * `validate --official`'s report (#4948), as text: OK, or every problem at once. Nothing is
 * installed, so it never says "it installs".
 */
export function describeOfficialValidation(v: PluginValidation, target: string): string {
  const m = v.manifest;
  const what = m ? `${m.name} ${m.version} (${m.id})` : target;
  if (!v.ok) {
    const n = v.errors.length;
    return [
      `${what}: ${n} problem${n === 1 ? "" : "s"} to fix before it goes in the catalog:`,
      ...v.errors.map((e) => `  ${e}`),
    ].join("\n");
  }
  const lines = [`OK: ${what} meets the official catalog's checks.`];
  if (v.warnings.length) {
    lines.push("Worth fixing:");
    for (const w of v.warnings) lines.push(`  ${w}`);
  }
  return lines.join("\n");
}

export interface PluginFlags {
  /** `--official` (#4948): the catalog's rules. */
  official?: boolean;
  template?: string;
  id?: string;
  name?: string;
  /** A Git repository to install from instead of a file (#4825), and the branch, tag or commit of it. */
  git?: string;
  ref?: string;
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
  // From a Git URL (#4825): the engine fetches it, so nothing is read here.
  if ((sub === "inspect" || sub === "install") && flags.git !== undefined) {
    if (target !== undefined || !flags.git) return { usage: PLUGINS_USAGE };
    const shown = `--git ${flags.git}${flags.ref ? ` --ref ${flags.ref}` : ""}`;
    if (sub === "inspect") {
      const i = await client.pluginsInspectGit(flags.git, flags.ref);
      return { output: json ? i : describeInspection(i, shown) };
    }
    const out = await client.pluginsInstallGit(flags.git, flags.ref, approve);
    return installResult(out, shown, json);
  }
  if (flags.ref !== undefined && flags.git === undefined && (sub === "inspect" || sub === "install"))
    return { usage: PLUGINS_USAGE };
  if (sub === undefined || sub === "list") {
    const list = await client.pluginsList();
    if (json) return { output: list };
    if (!list.length) return { output: "No plugins installed." };
    return {
      output: list
        .map(
          (p) =>
            `${p.enabled ? "on " : "off"}  ${p.id} ${p.version}  ${badges(p)}${p.verified ? "  Verified" : ""}${p.dev ? "  Dev · unverified" : ""}`,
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
        `${i.kind.padEnd(10)} ${i.id.padEnd(28)} ${i.label}  [${i.slots.join(", ")}]${i.from ? `  from ${i.from.name}` : ""}`,
    );
    if (reg.safeMode) lines.unshift("Safe mode: every plugin is off.");
    for (const p of reg.problems) lines.push(`Left out: ${p}`);
    return { output: lines.join("\n") };
  }
  // Nekko's catalog (#4338, #4339): what it lists, and what this computer has.
  if (sub === "catalog") {
    const c = await client.pluginsCatalog(true);
    if (json) return { output: c };
    const lines = c.catalog.plugins.map((p) => {
      const r = p.available ?? p.releases[0];
      const state = p.blocked
        ? `stopped by Nekko: ${p.blocked.reason}`
        : !p.available
          ? `needs a newer Nekko Agent (${p.releases[p.releases.length - 1]?.minimumNekko ?? "?"})`
          : !p.installed
            ? `install: nekko-agent plugins install ${p.id}`
            : p.installed === p.available.version
              ? "installed"
              : `installed ${p.installed}, update: nekko-agent plugins install ${p.id}`;
      return `${p.id} ${r?.version ?? ""}  ${r ? badge(r.level) : ""}  ${state}`;
    });
    if (!lines.length) lines.push("Nekko's catalog lists no plugins yet.");
    if (c.error) lines.unshift(`Showing the list from ${new Date(c.fetchedAt).toISOString()}: ${c.error}`);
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
  // The Agents page's layout on this computer (#4336): a plugin's, or Nekko's own.
  if (sub === "layout") {
    const layouts = (await client.pluginsSurfaces()).items.filter(
      (i) => i.kind === "layout",
    );
    if (target) {
      const id = target === "nekko" ? null : target;
      if (id && !layouts.some((l) => l.id === id))
        throw new Error(
          `${id} is not a layout from a plugin that is on. ${layouts.length ? `Layouts: ${layouts.map((l) => l.id).join(", ")}` : "No plugin that is on brings a layout."}`,
        );
      await client.customizationsUpdate({ layout: id });
    }
    const current = (await client.customizationsGet()).layout ?? null;
    if (json) return { output: { layout: current, layouts } };
    const lines = [
      `${current ? "  " : "* "}nekko  Nekko's own`,
      ...layouts.map(
        (l) =>
          `${l.id === current ? "* " : "  "}${l.id}  ${l.label}  from ${l.from?.name ?? l.from?.plugin}`,
      ),
    ];
    if (current && !layouts.some((l) => l.id === current))
      lines.push(
        `${current} is chosen, but its plugin is off or removed, so the Agents page shows Nekko's own.`,
      );
    return { output: lines.join("\n") };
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
  if (sub === "validate" && flags.official) {
    if (!target) return { usage: PLUGINS_USAGE };
    const pkg = readPackage(target);
    if (!("path" in pkg))
      throw new Error(`${target} is not a folder. validate --official works on a plugin's folder.`);
    const v = await client.pluginsValidate({ ...pkg, official: true });
    return {
      output: json ? v : describeOfficialValidation(v, target),
      exitCode: v.ok ? undefined : 1,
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
    const i = isCatalogId(target)
      ? await client.pluginsCatalogInspect(target)
      : await client.pluginsInspect(readPackage(target));
    return { output: json ? i : describeInspection(i, target) };
  }
  if (sub === "install") {
    const out = isCatalogId(target)
      ? await client.pluginsCatalogInstall(target, approve)
      : await client.pluginsInstall(readPackage(target), approve);
    return installResult(out, target, json);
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

/** What `plugin dev` needs from its surroundings, so tests can stand in for the terminal and the disk. */
export interface DevIo {
  /** Calls `onChange` on each change in the folder; returns a stop function. */
  watch(folder: string, onChange: () => void): () => void;
  /** Asks a yes or no question. */
  confirm(question: string): Promise<boolean>;
  /** Whether someone is there to answer (a terminal). Without one, it says how to approve instead. */
  interactive: boolean;
  print(line: string): void;
  /** Resolves when the person stops it (Ctrl+C). */
  stopped: Promise<void>;
  /** How long to wait after a change before installing again, and between log checks. */
  debounceMs?: number;
  pollMs?: number;
}

const devTime = (at: number) => new Date(at).toTimeString().slice(0, 8);

/** One log event as `plugin dev` prints it. */
export function devLogLine(e: PluginLogEvent): string {
  const detail = e.detail
    ? `  ${e.detail.tool}: ${e.detail.answer}${e.detail.detail ? ` (${e.detail.detail})` : ""}${e.detail.isError ? ", failed" : ""}`
    : "";
  return `${devTime(e.at)}  log      ${e.event} ${e.version}${detail}`;
}

/**
 * `nekko-agent plugin dev <folder>` (#4342): validates and installs the
 * folder, then again on each save, and prints the plugin's log as it grows.
 * Open windows load the new version (the engine's `plugins:changed`). A first
 * install, or a save that asks for more access, asks before installing; with
 * no one to ask it stops there. The approval is always for the exact files
 * shown, like `install --approve`.
 */
export async function pluginsDev(
  client: PluginClient,
  target: string,
  io: DevIo,
  opts: { official?: boolean } = {},
): Promise<number> {
  const official = opts.official === true;
  const base = readPackage(target);
  if (!("path" in base))
    throw new Error(`${target} is not a folder. plugin dev works on a plugin's folder.`);
  // `--official` (#4948): the catalog's checks, and the folder installed as `dev.<id>`.
  const pkg: PackageRef = official ? { ...base, official: true } : base;
  if (official) {
    const first = await client.pluginsValidate(pkg);
    if (!first.ok) {
      io.print(describeOfficialValidation(first, target));
      io.print("Not started: fix these, then run it again.");
      return 1;
    }
  }
  let id: string | null = null;
  let running = false;
  let again = false;
  let refused = false;
  let lastWarnings = "";
  let since = Date.now();
  const seen = new Set<string>();

  const once = async () => {
    const v = await client.pluginsValidate(pkg);
    // Warnings are said when they change, not again on every save.
    const warnings = v.warnings.join("\n");
    if (warnings !== lastWarnings) for (const w of v.warnings) io.print(`${devTime(Date.now())}  warning  ${w}`);
    lastWarnings = warnings;
    if (!v.ok || !v.manifest) {
      for (const e of v.errors) io.print(`${devTime(Date.now())}  problem  ${e}`);
      io.print(`${devTime(Date.now())}  not installed: fix the problems and save again`);
      return;
    }
    id = official ? `dev.${v.manifest.id}` : v.manifest.id;
    const install = (approve?: string) =>
      official ? client.pluginsInstallDev(base, approve) : client.pluginsInstall(pkg, approve);
    let out = await install();
    if (out.status === "needsApproval") {
      io.print(describeInspection(out.inspection, target).replace(/\n\nTo install it, approve[\s\S]*$/, ""));
      const what = out.inspection.installed ? "This version asks for more. Install it" : "Install it";
      if (!io.interactive) {
        refused = !out.inspection.installed;
        io.print(
          official
            ? `${devTime(Date.now())}  not installed: run nekko-agent plugins dev --official ${target} in a terminal to approve it`
            : `${devTime(Date.now())}  not installed: approve it with nekko-agent plugins install ${target} --approve ${out.inspection.fingerprint}`,
        );
        return;
      }
      if (!(await io.confirm(`${what}? [y/N] `))) {
        refused = true;
        io.print(`${devTime(Date.now())}  not installed: it wasn't approved`);
        return;
      }
      out = await install(out.inspection.fingerprint);
    }
    if (out.status === "needsApproval") return;
    const p = out.plugin;
    const said =
      out.status === "unchanged" ? "unchanged" : out.status === "updated" ? `reinstalled ${p.version}` : `installed ${p.version}`;
    io.print(`${devTime(Date.now())}  ${said}  ${p.name} (${p.id}), ${badges(p)}${official ? ", Dev · unverified" : ""}${p.enabled ? "" : ", off: turn it on with nekko-agent plugins enable " + p.id}`);
  };

  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        try { await once(); } catch (e) { io.print(`${devTime(Date.now())}  error    ${e instanceof Error ? e.message : String(e)}`); }
      } while (again);
    } finally { running = false; }
  };

  const poll = async () => {
    if (!id) return;
    try {
      const events = await client.pluginsLog(50);
      for (const e of [...events].reverse()) {
        const key = `${e.at}:${e.event}:${e.version}:${JSON.stringify(e.detail ?? null)}`;
        if (e.plugin !== id || e.at < since || seen.has(key)) continue;
        seen.add(key);
        // Installs and updates are already said when they happen; the rest comes from the log.
        if (e.event !== "installed" && e.event !== "updated") io.print(devLogLine(e));
      }
    } catch { /* the next check tries again */ }
  };

  io.print(`Watching ${resolve(target)}. Save a file to install it again; Ctrl+C stops.`);
  since = Date.now();
  await run();
  if (refused) return 4;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopWatch = io.watch(resolve(target), () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void run(); }, io.debounceMs ?? 300);
  });
  const ticker = setInterval(() => void poll(), io.pollMs ?? 1000);
  await io.stopped;
  stopWatch();
  clearInterval(ticker);
  if (timer) clearTimeout(timer);
  // The development copy goes with the run; if this is killed, the engine removes it at its next start.
  if (official && id) {
    try {
      await client.pluginsRemove(id);
      io.print(`${devTime(Date.now())}  removed  ${id}`);
    } catch { /* it was never installed, or already gone */ }
  }
  return 0;
}

/** `plugin dev` in a real terminal: fs.watch, a y/N question on a TTY, Ctrl+C to stop. */
export function nodeDevIo(): DevIo {
  return {
    watch(folder, onChange) {
      const w = watch(folder, { recursive: true }, (_event, file) => {
        const name = String(file ?? "");
        if (/(^|[\\/])(\.git|node_modules)([\\/]|$)|\.DS_Store$|~$|\.swp$/.test(name)) return;
        onChange();
      });
      return () => w.close();
    },
    interactive: !!process.stdin.isTTY,
    async confirm(question) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await new Promise<string>((done) => rl.question(question, done));
      rl.close();
      return /^y(es)?$/i.test(answer.trim());
    },
    print: (line) => console.log(line),
    stopped: new Promise<void>((done) => process.once("SIGINT", () => done())),
  };
}
