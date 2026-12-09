import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  pluginsCommand,
  type PluginClient,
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
  signature: { verified: false, reason: "no SIGNATURES file" },
  contentHash: "c",
  fingerprint: "abc123",
  accessGrows: [],
  needsApproval: true,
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
});
