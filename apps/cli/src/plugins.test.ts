import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { PluginValidation } from "@nekko-agent/shared";
import {
  connectorsCommand,
  describeValidation,
  namesFor,
  pluginsDev,
  pluginsCommand,
  type PluginClient,
  type PluginToolAccess,
  type PluginInspection,
  type InstalledPlugin,
} from "./plugins.js";

const plugin: InstalledPlugin = {
  id: "com.example.calm",
  name: "Calm",
  version: "1.0.0",
  level: "style",
  enabled: true,
  permissions: [],
  showsLevel: true,
  contentHash: "h",
  fingerprint: "f",
  verified: false,
  installedAt: 1,
};

const inspection: PluginInspection = {
  manifest: {
    format: 2,
    kind: "plugin",
    id: "com.example.hooky",
    name: "Hooky",
    version: "1.0.0",
    level: "full",
    platforms: [],
    permissions: ["tools:run"],
    network: { hosts: [] },
    contributes: {
      hooks: [{ id: "h", event: "beforeTool", command: "run.sh" }],
      connectors: [],
    },
  } as unknown as PluginInspection["manifest"],
  consent: {
    adds: [],
    asks: [
      "Use the agent's tools, such as commands and files, asking you first",
    ],
    runs: ["Runs run.sh before the agent uses a tool"],
  },
  levelReasons: [{ level: "full", because: "it has hooks" }],
  connectors: [],
  showsLevel: true,
  signature: { verified: false, reason: "no SIGNATURES file" },
  contentHash: "c",
  fingerprint: "abc123",
  accessGrows: [],
  needsApproval: true,
};

const validation: PluginValidation = {
  ok: true,
  errors: [],
  warnings: ["\"license\" is missing: say how others may use it, like \"MIT\""],
  manifest: { ...inspection.manifest, id: "local.hello", name: "Hello", version: "0.1.0", level: "mod" },
  levelReasons: [{ level: "mod", because: "skills" }],
  showsLevel: true,
  connectors: [],
  files: 3,
  bytes: 2048,
};

function client(over: Partial<PluginClient> = {}): PluginClient {
  return {
    pluginsList: vi.fn(async () => [plugin]),
    pluginsInspect: vi.fn(async () => inspection),
    pluginsInstall: vi.fn(async () => ({
      status: "installed" as const,
      plugin,
    })),
    pluginsSetEnabled: vi.fn(async (_id: string, enabled: boolean) => ({
      ...plugin,
      enabled,
    })),
    pluginsRemove: vi.fn(async () => plugin),
    pluginsCatalog: vi.fn(async () => ({
      catalog: { name: "Nekko plugins", owner: "nekko-labs", official: true, plugins: [
        { id: "nekko.calm", source: { repo: "nekko-labs/nekko-agent", path: "plugins/calm" }, categories: [],
          releases: [{ version: "1.0.0", commit: "c".repeat(40), level: "style" as const, permissions: [] }],
          available: { version: "1.0.0", level: "style" as const, commit: "c".repeat(40) } },
      ] },
      fetchedAt: 0,
    })),
    pluginsCatalogInspect: vi.fn(async () => ({ ...inspection, release: { version: "1.0.0", commit: "c".repeat(40) } })),
    pluginsCatalogInstall: vi.fn(async () => ({ status: "installed" as const, plugin })),
    pluginsInspectGit: vi.fn(async (url: string, ref?: string) => ({
      ...inspection,
      source: { kind: "git" as const, url, ref, commit: "d".repeat(40) },
    })),
    pluginsInstallGit: vi.fn(async () => ({ status: "installed" as const, plugin })),
    pluginsToolAccess: vi.fn(async () => ({ folders: [], policy: "ask" as const })),
    pluginsSetToolAccess: vi.fn(async (_id: string, access: PluginToolAccess) => access),
    customizationsGet: vi.fn(async () => ({
      format: 1 as const, pieces: { model: "hide" as const }, placements: {}, deviceOnly: [],
      theme: { mode: "dark" as const, preset: "dark", accent: null, accent2: null, fontSans: null, fontMono: null, textScale: null },
      nav: { order: null, views: null },
    })),
    customizationsUpdate: vi.fn(async () => { throw new Error("not stubbed"); }),
    pluginsExportStyle: vi.fn(async () => ({ id: "local.desk", fileName: "desk.nekko", data: Buffer.from("PK").toString("base64") })),
    pluginsValidate: vi.fn(async () => validation),
    pluginsInstallDev: vi.fn(async () => ({ status: "installed" as const, plugin })),
    pluginsTemplate: vi.fn(async (_kind: string, opts: { id: string; name: string }) => ({
      files: { "nekko.json": JSON.stringify(opts), "skills/hello/SKILL.md": "---\nname: hello\n---\n" },
    })),
    pluginsSurfaces: vi.fn(async () => ({
      items: [
        { id: "view.command", kind: "view" as const, label: "Agents", slots: ["rail" as const, "main" as const], platforms: ["desktop" as const] },
        { id: "com.example.gpu:wall", kind: "panel" as const, label: "GPU wall", slots: ["board.pane" as const], platforms: ["desktop" as const], from: { plugin: "com.example.gpu", name: "GPU kit", version: "1.0.0", level: "mod" as const, verified: false } },
      ],
      slots: [{ id: "rail" as const, about: "" }, { id: "main" as const, about: "" }, { id: "board.pane" as const, about: "" }],
      problems: [],
      safeMode: false,
    })),
    pluginsContributions: vi.fn(async () => ({
      safeMode: false,
      problems: [],
      items: [
        {
          kind: "skill",
          id: "com.example.kit:review",
          part: "review",
          detail: {},
          from: {
            plugin: "com.example.kit",
            name: "Kit",
            version: "1.0.0",
            level: "mod" as const,
            verified: false,
          },
        },
        {
          kind: "theme",
          id: "com.example.calm:calm",
          part: "calm",
          label: "Calm",
          detail: {},
          from: {
            plugin: "com.example.calm",
            name: "Calm",
            version: "1.0.0",
            level: "style" as const,
            verified: false,
          },
        },
      ],
    })),
    pluginsClaudeCode: vi.fn(async () => [
      {
        name: "dev-kit",
        marketplace: "acme",
        version: "1.2.0",
        path: "/h/.claude/plugins/cache/acme/dev-kit/1.2.0",
        enabled: true,
        id: "claude.acme.dev-kit",
      },
      {
        name: "fmt",
        marketplace: "acme",
        version: "2.0.0",
        path: "/p/fmt",
        enabled: false,
        id: "claude.acme.fmt",
        installedVersion: "1.0.0",
      },
      {
        name: "done",
        marketplace: "acme",
        version: "1.0.0",
        path: "/p/done",
        enabled: false,
        id: "claude.acme.done",
        installedVersion: "1.0.0",
      },
    ]),
    pluginsLog: vi.fn(async () => [
      {
        at: 0,
        event: "installed" as const,
        plugin: "com.example.calm",
        name: "Calm",
        version: "1.0.0",
        level: "style" as const,
      },
    ]),
    ...over,
  };
}

function pkg(): string {
  const file = join(
    mkdtempSync(join(tmpdir(), "nekko-cli-plugins-")),
    "x.nekko",
  );
  writeFileSync(file, "zip bytes");
  return file;
}

describe("nekko-agent plugins", () => {
  it("lists installed plugins", async () => {
    const res = await pluginsCommand(client(), ["list"], undefined, false);
    expect(res).toEqual({ output: "on   com.example.calm 1.0.0  Style" });
  });

  it("sends the package as base64 data with the approval", async () => {
    const c = client();
    const file = pkg();
    await pluginsCommand(c, ["install", file], "abc123", false);
    expect(c.pluginsInstall).toHaveBeenCalledWith(
      { data: Buffer.from("zip bytes").toString("base64") },
      "abc123",
    );
  });

  it("stops with exit code 4 and the approve command when consent is needed", async () => {
    const c = client({
      pluginsInstall: vi.fn(async () => ({
        status: "needsApproval" as const,
        inspection,
      })),
    });
    const file = pkg();
    const res = await pluginsCommand(c, ["install", file], undefined, false);
    expect("exitCode" in res && res.exitCode).toBe(4);
    const text = "output" in res ? String(res.output) : "";
    expect(text).toContain("Full access");
    expect(text).toContain("Runs run.sh before the agent uses a tool");
    expect(text).toContain(`--approve abc123`);
  });

  it("installs from a Git URL, asking first and saying it is not from the catalog", async () => {
    const url = "https://github.com/acme/calm";
    const c = client({
      pluginsInstallGit: vi.fn(async () => ({
        status: "needsApproval" as const,
        inspection: { ...inspection, source: { kind: "git" as const, url, ref: "v1", commit: "d".repeat(40) } },
      })),
    });
    const res = await pluginsCommand(c, ["install"], undefined, false, { git: url, ref: "v1" });
    expect(c.pluginsInstallGit).toHaveBeenCalledWith(url, "v1", undefined);
    expect("exitCode" in res && res.exitCode).toBe(4);
    const text = "output" in res ? String(res.output) : "";
    expect(text).toContain(`From Git: ${url} (v1), commit dddddddddddd. Not from Nekko's catalog.`);
    expect(text).toContain(`nekko-agent plugins install --git ${url} --ref v1 --approve abc123`);

    const ok = await pluginsCommand(client(), ["install"], "abc123", false, { git: url });
    expect(ok).toMatchObject({ output: expect.stringContaining("Installed:") });
    const seen = await pluginsCommand(client(), ["inspect"], undefined, false, { git: url });
    expect(String("output" in seen ? seen.output : "")).toContain("From Git:");
  });

  it("needs a URL for --git, and --ref only with it", async () => {
    expect("usage" in (await pluginsCommand(client(), ["install"], undefined, false, { git: "" }))).toBe(true);
    expect("usage" in (await pluginsCommand(client(), ["install", "x.nekko"], undefined, false, { git: "https://a.b/c/d" }))).toBe(true);
    expect("usage" in (await pluginsCommand(client(), ["install", "x.nekko"], undefined, false, { ref: "v1" }))).toBe(true);
  });

  it("turns plugins on and off, and asks for usage without an id", async () => {
    expect(
      await pluginsCommand(
        client(),
        ["disable", "com.example.calm"],
        undefined,
        false,
      ),
    ).toEqual({ output: "com.example.calm is off" });
    expect(
      "usage" in (await pluginsCommand(client(), ["remove"], undefined, false)),
    ).toBe(true);
  });

  it("lists what each plugin adds, and the plugin log", async () => {
    expect(
      await pluginsCommand(
        client(),
        ["contributions", "com.example.calm"],
        undefined,
        false,
      ),
    ).toEqual({ output: "theme       com.example.calm:calm  Calm" });
    expect(await pluginsCommand(client(), ["log"], undefined, false)).toEqual({
      output: "1970-01-01T00:00:00.000Z  installed com.example.calm 1.0.0",
    });
  });

  it("shows a connector badge, and no level for a plugin with only connectors", async () => {
    const notes: InstalledPlugin = {
      ...plugin,
      id: "com.example.notes",
      showsLevel: false,
      connectors: [
        { id: "notes", name: "Notes", local: true },
        { id: "web", name: "Web", local: false, host: "mcp.example.com" },
      ],
    };
    const res = await pluginsCommand(
      client({ pluginsList: vi.fn(async () => [notes]) }),
      ["list"],
      undefined,
      false,
    );
    expect(res).toEqual({
      output: "on   com.example.notes 1.0.0  Local connector, Remote connector",
    });
    const sheet = await pluginsCommand(
      client({
        pluginsInspect: vi.fn(async () => ({
          ...inspection,
          showsLevel: false,
          connectors: notes.connectors!,
        })),
      }),
      ["inspect", pkg()],
      undefined,
      false,
    );
    const text = "output" in sheet ? String(sheet.output) : "";
    expect(text).not.toContain("Level:");
    expect(text).toContain(
      "Connector: Local connector (Runs a program on your computer)",
    );
    expect(text).toContain(
      "Connector: Remote connector (Talks to mcp.example.com)",
    );
  });
});

describe("nekko-agent plugins and Claude Code", () => {
  it("lists Claude Code plugins with how to add or update them", async () => {
    expect(
      await pluginsCommand(client(), ["claude-code"], undefined, false),
    ).toEqual({
      output: [
        "dev-kit 1.2.0 (acme)  add: nekko-agent plugins install /h/.claude/plugins/cache/acme/dev-kit/1.2.0",
        "fmt 2.0.0 (acme)  added 1.0.0, update: nekko-agent plugins install /p/fmt",
        "done 1.0.0 (acme)  added",
      ].join("\n"),
    });
  });

  it("sends a folder as its path and shows what did not come over", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nekko-cli-claude-"));
    const c = client({
      pluginsInspect: vi.fn(async () => ({
        ...inspection,
        imported: {
          from: "claude-code" as const,
          notes: [
            "Left out its agents: Nekko has no Claude Code subagents yet",
          ],
        },
      })),
    });
    const res = await pluginsCommand(c, ["inspect", dir], undefined, false);
    expect(c.pluginsInspect).toHaveBeenCalledWith({ path: dir });
    const text = "output" in res ? String(res.output) : "";
    expect(text).toContain(
      "Not brought over from Claude Code:\n  Left out its agents",
    );
  });
});

describe("nekko-agent connectors", () => {
  it("lists the person's servers, then the ones plugins bring", async () => {
    const c = {
      getSettings: vi.fn(async () => ({
        mcpServers: [
          {
            id: "m1",
            name: "files",
            command: "npx",
            args: ["-y", "fs"],
            enabled: false,
          },
        ],
      })),
      pluginsContributions: vi.fn(async () => ({
        safeMode: false,
        problems: [],
        items: [
          {
            kind: "connector",
            id: "com.example.notes:notes",
            part: "notes",
            label: "Notes",
            detail: {
              id: "notes",
              name: "Notes",
              url: "https://mcp.example.com/mcp",
            },
            from: {
              plugin: "com.example.notes",
              name: "Notes kit",
              version: "1.0.0",
              level: "style" as const,
              verified: false,
            },
          },
        ],
      })),
    };
    expect(await connectorsCommand(c, ["list"], false)).toEqual({
      output: [
        "off  files  local  npx -y fs",
        "on   Notes  remote  mcp.example.com  From Notes kit",
      ].join("\n"),
    });
    const json = await connectorsCommand(c, [], true);
    expect(
      "output" in json && (json.output as Array<{ id: string }>)[1].id,
    ).toBe("com-example-notes-notes");
    expect("usage" in (await connectorsCommand(c, ["add"], false))).toBe(true);
  });
});

describe("nekko-agent plugins surfaces", () => {
  it("lists the registry, or only what may sit in one slot", async () => {
    const all = await pluginsCommand(client(), ["surfaces"], undefined, false);
    expect("output" in all && String(all.output).split("\n")).toEqual([
      "view       view.command                 Agents  [rail, main]",
      "panel      com.example.gpu:wall         GPU wall  [board.pane]  from GPU kit",
    ]);
    const pane = await pluginsCommand(client(), ["surfaces", "board.pane"], undefined, false);
    expect("output" in pane && String(pane.output)).toContain("com.example.gpu:wall");
    expect("output" in pane && String(pane.output)).not.toContain("view.command");
    await expect(pluginsCommand(client(), ["surfaces", "nowhere"], undefined, false)).rejects.toThrow(/nowhere is not a slot/);
  });
});

describe("nekko-agent plugins layout", () => {
  const grid = { id: "com.example.grid:main", kind: "layout" as const, label: "Grid", slots: ["main" as const], platforms: ["desktop" as const], from: { plugin: "com.example.grid", name: "Grid kit", version: "1.0.0", level: "mod" as const, verified: false } };
  function layoutClient() {
    let layout: string | null = null;
    const base = client();
    const doc = async () => ({ ...(await base.customizationsGet()), layout });
    return client({
      pluginsSurfaces: vi.fn(async () => ({ ...(await base.pluginsSurfaces()), items: [grid] })),
      customizationsGet: vi.fn(doc),
      customizationsUpdate: vi.fn(async (patch) => { layout = patch.layout ?? null; return doc(); }),
    });
  }

  it("lists the layouts with the one in use, and switches between them", async () => {
    const c = layoutClient();
    const shown = await pluginsCommand(c, ["layout"], undefined, false);
    expect("output" in shown && String(shown.output).split("\n")).toEqual([
      "* nekko  Nekko's own",
      "  com.example.grid:main  Grid  from Grid kit",
    ]);
    const set = await pluginsCommand(c, ["layout", "com.example.grid:main"], undefined, false);
    expect(c.customizationsUpdate).toHaveBeenCalledWith({ layout: "com.example.grid:main" });
    expect("output" in set && String(set.output)).toContain("* com.example.grid:main");
    await pluginsCommand(c, ["layout", "nekko"], undefined, false);
    expect(c.customizationsUpdate).toHaveBeenLastCalledWith({ layout: null });
    await expect(pluginsCommand(c, ["layout", "com.example.other:x"], undefined, false)).rejects.toThrow(/not a layout from a plugin that is on/);
  });
});

describe("nekko-agent plugins tools", () => {
  it("shows a plugin's folders, and sets them with a policy", async () => {
    const c = client();
    const shown = await pluginsCommand(c, ["tools", "com.example.runner"], undefined, false);
    expect((shown as { output: string }).output).toContain("asks before every run");
    expect((shown as { output: string }).output).toContain("No folders yet");
    // The CLI resolves each folder to a full path: `C:\tmp\work` on Windows.
    const work = resolve("/tmp/work");
    const set = await pluginsCommand(c, ["tools", "com.example.runner", "guardrails", "/tmp/work"], undefined, false);
    expect(c.pluginsSetToolAccess).toHaveBeenCalledWith("com.example.runner", { policy: "guardrails", folders: [work] });
    expect((set as { output: string }).output).toContain(`  ${work}`);
    expect(await pluginsCommand(c, ["tools", "com.example.runner", "yolo"], undefined, false)).toHaveProperty("usage");
  });
});

describe("nekko-agent plugins export-style", () => {
  it("writes your look as a Style plugin, with the theme resolved from your preset", async () => {
    const c = client();
    const dir = mkdtempSync(join(tmpdir(), "nekko-export-"));
    const file = join(dir, "desk.nekko");
    const out = await pluginsCommand(c, ["export-style", file, "Desk", "setup"], undefined, false);
    expect((out as { output: string }).output).toContain("nekko-agent plugins install");
    const opts = (c.pluginsExportStyle as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(opts.name).toBe("Desk setup");
    expect(opts.theme).toMatchObject({ mode: "dark" });
    expect(readFileSync(file, "utf8")).toBe("PK");
  });
});

describe("nekko-agent plugin create and validate (#4342)", () => {
  it("names the plugin after its folder", () => {
    expect(namesFor("/tmp/My GPU-panel!")).toEqual({ name: "My gpu panel", id: "local.my-gpu-panel" });
    expect(namesFor("/tmp/___")).toEqual({ name: "My plugin", id: "local.plugin" });
  });

  it("writes the engine's template into a new folder, and refuses a folder with files", async () => {
    const c = client();
    const folder = join(mkdtempSync(join(tmpdir(), "nekko-create-")), "hello-kit");
    const res = await pluginsCommand(c, ["create", folder], undefined, false, { template: "skills" });
    expect(c.pluginsTemplate).toHaveBeenCalledWith("skills", { id: "local.hello-kit", name: "Hello kit" });
    expect(readFileSync(join(folder, "skills/hello/SKILL.md"), "utf8")).toContain("name: hello");
    expect("output" in res && String(res.output)).toContain(`nekko-agent plugins validate ${folder}`);
    await expect(pluginsCommand(c, ["create", folder], undefined, false, {})).rejects.toThrow("is not empty");
    await expect(
      pluginsCommand(c, ["create", folder + "-2"], undefined, false, { template: "widget" }),
    ).rejects.toThrow('There is no "widget" template');
  });

  it("validates a folder and says whether it installs, failing the command when it doesn't", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nekko-validate-"));
    const ok = await pluginsCommand(client(), ["validate", folder], undefined, false);
    expect(ok).toMatchObject({ exitCode: undefined });
    const text = "output" in ok ? String(ok.output) : "";
    expect(text).toContain("Hello 0.1.0 (local.hello)");
    expect(text).toContain("Mod: skills");
    expect(text).toContain("Worth fixing:");
    expect(text).toContain(`It installs: nekko-agent plugins install ${folder}`);

    const bad = client({
      pluginsValidate: vi.fn(async () => ({ ...validation, ok: false, errors: ['"version" must be semver, like 1.2.0'] })),
    });
    const res = await pluginsCommand(bad, ["validate", folder], undefined, false);
    expect(res).toMatchObject({ exitCode: 1 });
    expect("output" in res && String(res.output)).toContain("It does not install yet.");
    expect(describeValidation({ ...validation, manifest: undefined, files: 1, bytes: 10 }, "x")).toContain("1 file, 0.0 KB");
  });

  it("validate --official asks the engine for the catalog's rules and prints OK or every problem (#4948)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nekko-official-"));
    const c = client({ pluginsValidate: vi.fn(async () => ({ ...validation, warnings: [] })) });
    const ok = await pluginsCommand(c, ["validate", folder], undefined, false, { official: true });
    expect(c.pluginsValidate).toHaveBeenCalledWith({ path: folder, official: true });
    expect(ok).toMatchObject({ exitCode: undefined });
    expect("output" in ok && String(ok.output)).toBe("OK: Hello 0.1.0 (local.hello) meets the official catalog's checks.");

    const bad = client({
      pluginsValidate: vi.fn(async () => ({
        ...validation, ok: false,
        errors: ["theme \"t\": text is too faint to read", "images/shot.gif is not a png, jpeg or webp"],
      })),
    });
    const res = await pluginsCommand(bad, ["validate", folder], undefined, false, { official: true });
    expect(res).toMatchObject({ exitCode: 1 });
    const text = "output" in res ? String(res.output) : "";
    expect(text).toContain("2 problems to fix before it goes in the catalog:");
    expect(text).toContain("  theme \"t\": text is too faint to read");
    expect(text).toContain("  images/shot.gif is not a png, jpeg or webp");
    expect(text).not.toContain("It installs");
    expect(bad.pluginsInstall).not.toHaveBeenCalled();
    expect(bad.pluginsInstallDev).not.toHaveBeenCalled();
  });
});

describe("nekko-agent plugin dev (#4342)", () => {
  const fakeIo = (answers: boolean[] = []) => {
    let change: () => void = () => {};
    let stop: () => void = () => {};
    const lines: string[] = [];
    const io = {
      watch: vi.fn((_f: string, cb: () => void) => { change = cb; return () => {}; }),
      confirm: vi.fn(async () => answers.shift() ?? false),
      interactive: true,
      print: (l: string) => lines.push(l),
      stopped: new Promise<void>((done) => { stop = done; }),
      debounceMs: 5,
      pollMs: 5,
    };
    return { io, lines, save: () => change(), stop: () => stop() };
  };
  const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

  it("asks before the first install, then reinstalls on each save and prints the log", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nekko-dev-"));
    const installed = { ...plugin, id: "local.hello", name: "Hello", version: "0.1.0", level: "mod" as const };
    const pluginsInstall = vi
      .fn()
      .mockResolvedValueOnce({ status: "needsApproval", inspection: { ...inspection, installed: undefined, fingerprint: "fp1" } })
      .mockResolvedValueOnce({ status: "installed", plugin: installed })
      .mockResolvedValue({ status: "updated", plugin: installed, from: "0.1.0" });
    const later = Date.now() + 60_000;
    const c = client({
      pluginsInstall,
      pluginsLog: vi.fn(async () => [
        { at: later, event: "toolRun" as const, plugin: "local.hello", name: "Hello", version: "0.1.0", level: "mod" as const, detail: { tool: "read_file", detail: "notes.md", answer: "ran" } as never },
        { at: later, event: "toolRun" as const, plugin: "com.other", name: "Other", version: "1.0.0", level: "mod" as const },
      ]),
    });
    const f = fakeIo([true]);
    const done = pluginsDev(c, folder, f.io);
    await tick();
    expect(f.io.confirm).toHaveBeenCalledWith("Install it? [y/N] ");
    expect(pluginsInstall).toHaveBeenNthCalledWith(2, { path: folder }, "fp1");
    f.save(); f.save(); f.save();
    await tick();
    expect(pluginsInstall).toHaveBeenCalledTimes(3); // the burst of saves is one reinstall
    f.stop();
    expect(await done).toBe(0);
    const text = f.lines.join("\n");
    expect(text).toContain("installed 0.1.0  Hello (local.hello)");
    expect(text).toContain("reinstalled 0.1.0");
    expect(text).toContain("log      toolRun 0.1.0  read_file: ran (notes.md)");
    expect(text).not.toContain("com.other");
    expect(text.match(/toolRun/g)).toHaveLength(1);
    expect(text.match(/warning/g)).toHaveLength(1); // said once, not on every save
  });

  it("stops when the first install isn't approved, and reports problems without installing", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nekko-dev-"));
    const c = client({
      pluginsInstall: vi.fn(async () => ({ status: "needsApproval" as const, inspection })),
    });
    const f = fakeIo([false]);
    expect(await pluginsDev(c, folder, f.io)).toBe(4);
    expect(f.lines.join("\n")).toContain("not installed: it wasn't approved");
    expect(f.io.watch).not.toHaveBeenCalled();

    const h = fakeIo();
    h.io.interactive = false;
    expect(await pluginsDev(c, folder, h.io)).toBe(4);
    expect(h.lines.join("\n")).toContain(`approve it with nekko-agent plugins install ${folder} --approve abc123`);
    expect(h.io.confirm).not.toHaveBeenCalled();

    const bad = client({
      pluginsValidate: vi.fn(async () => ({ ...validation, ok: false, manifest: undefined, errors: ["nekko.json is not valid JSON"] })),
    });
    const g = fakeIo();
    const run = pluginsDev(bad, folder, g.io);
    await tick();
    g.stop();
    await run;
    expect(g.lines.join("\n")).toContain("problem  nekko.json is not valid JSON");
    expect(bad.pluginsInstall).not.toHaveBeenCalled();
  });

  it("--official refuses to start on problems, installs as dev.<id>, and removes it when stopped (#4948)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nekko-dev-"));
    const bad = client({
      pluginsValidate: vi.fn(async () => ({ ...validation, ok: false, errors: ["theme \"t\": text is too faint to read"] })),
    });
    const f = fakeIo();
    expect(await pluginsDev(bad, folder, f.io, { official: true })).toBe(1);
    expect(f.lines.join("\n")).toContain("1 problem to fix before it goes in the catalog:");
    expect(f.lines.join("\n")).toContain("Not started");
    expect(bad.pluginsInstallDev).not.toHaveBeenCalled();
    expect(f.io.watch).not.toHaveBeenCalled();

    const installed = { ...plugin, id: "dev.nekko.ide", name: "IDE", version: "1.0.0", dev: true };
    const manifest = { ...validation.manifest!, id: "nekko.ide", name: "IDE" };
    const c = client({
      pluginsValidate: vi.fn(async () => ({ ...validation, manifest })),
      pluginsInstallDev: vi
        .fn()
        .mockResolvedValueOnce({ status: "needsApproval", inspection: { ...inspection, installed: undefined, fingerprint: "fp1" } })
        .mockResolvedValueOnce({ status: "installed", plugin: installed }),
      pluginsRemove: vi.fn(async () => installed),
    });
    const g = fakeIo([true]);
    const done = pluginsDev(c, folder, g.io, { official: true });
    await tick();
    expect(c.pluginsValidate).toHaveBeenCalledWith({ path: folder, official: true });
    expect(c.pluginsInstallDev).toHaveBeenNthCalledWith(2, { path: folder }, "fp1");
    expect(c.pluginsInstall).not.toHaveBeenCalled();
    g.stop();
    expect(await done).toBe(0);
    expect(g.lines.join("\n")).toContain("installed 1.0.0  IDE (dev.nekko.ide)");
    expect(g.lines.join("\n")).toContain("Dev · unverified");
    expect(c.pluginsRemove).toHaveBeenCalledWith("dev.nekko.ide");
    expect(g.lines.join("\n")).toContain("removed  dev.nekko.ide");
  });

  it("works only on a folder", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "nekko-dev-")), "x.nekko");
    writeFileSync(file, "PK");
    await expect(pluginsDev(client(), file, fakeIo().io)).rejects.toThrow("is not a folder");
  });
});

describe("plugins catalog (#4339)", () => {
  it("lists Nekko's catalog and installs from it by id", async () => {
    const c = client();
    const listed = await pluginsCommand(c, ["catalog"], undefined, false);
    expect("output" in listed && String(listed.output)).toContain("nekko.calm 1.0.0");
    expect("output" in listed && String(listed.output)).toContain("install: nekko-agent plugins install nekko.calm");
    await pluginsCommand(c, ["install", "nekko.calm"], "f", false);
    expect(c.pluginsCatalogInstall).toHaveBeenCalledWith("nekko.calm", "f");
    expect(c.pluginsInstall).not.toHaveBeenCalled();
    await pluginsCommand(c, ["inspect", "nekko.calm"], undefined, false);
    expect(c.pluginsCatalogInspect).toHaveBeenCalledWith("nekko.calm");
  });
});

